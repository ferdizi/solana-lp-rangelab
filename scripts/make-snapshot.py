#!/usr/bin/env python3
"""Build data/snapshot.json from REAL CoinGecko onchain data.

Uses the local cg.py helper (which holds the API key in the secure credential
store; this script never sees or prints it):

    python3 scripts/make-snapshot.py

Fetches, for each preset pair, pools across Raydium / Orca / Meteora plus
30 days of daily OHLCV (with USD volume) per selected pool, and writes a
trimmed, labelled snapshot the static site can fall back to when no proxy /
own key is configured. Nothing here is fabricated: every number comes from
the API response, and `fetched_at` + source endpoints are embedded.
"""
import json
import os
import subprocess
import sys
from datetime import datetime, timezone

CG = os.path.expanduser(
    "~/workspace/custom-connectors/custom.coingecko/bin/cg.py")
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "snapshot.json")

SOL = "So11111111111111111111111111111111111111112"
USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"

FAMILIES = {"raydium", "raydium-clmm", "orca", "meteora", "meteora-damm-v2"}

PAIRS = [
    {"id": "SOL-USDC", "label": "SOL / USDC", "mint_a": SOL, "mint_b": USDC,
     "symbol_a": "SOL", "symbol_b": "USDC", "max_pools": 8},
    {"id": "SOL-BONK", "label": "SOL / BONK", "mint_a": SOL, "mint_b": BONK,
     "symbol_a": "SOL", "symbol_b": "BONK", "max_pools": 6},
]


def cg(path):
    print(f"  GET {path}", flush=True)
    out = subprocess.run([sys.executable, CG, path],
                         capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(f"cg.py failed for {path}: {out.stderr[:300]}")
    data = json.loads(out.stdout)
    if isinstance(data, dict) and data.get("error"):
        raise RuntimeError(f"API error for {path}: {str(data)[:300]}")
    return data


def mint_of(rel):
    return rel["data"]["id"].replace("solana_", "")


def trim_pool(p):
    a = p["attributes"]
    r = p["relationships"]
    return {
        "address": a["address"],
        "name": a["name"],
        "dex": r["dex"]["data"]["id"],
        "base_mint": mint_of(r["base_token"]),
        "quote_mint": mint_of(r["quote_token"]),
        "reserve_in_usd": a.get("reserve_in_usd"),
        "volume_usd": a.get("volume_usd"),
        "base_token_price_usd": a.get("base_token_price_usd"),
        "quote_token_price_usd": a.get("quote_token_price_usd"),
        "price_change_percentage": a.get("price_change_percentage"),
        "transactions": {"h24": (a.get("transactions") or {}).get("h24")},
        "pool_created_at": a.get("pool_created_at"),
        "pool_fee_percentage": a.get("pool_fee_percentage"),
    }


def fetch_pair_pools(pair):
    """Pools for the pair from token pool lists (+ search for SOL/USDC)."""
    found = {}
    sources = []
    # Page through the less-common token's pools where possible: BONK pools
    # surface SOL pairs on page 1; SOL pools need a few pages for USDC.
    anchor = pair["mint_b"] if pair["id"] == "SOL-BONK" else pair["mint_a"]
    pages = 1 if pair["id"] == "SOL-BONK" else 3
    for page in range(1, pages + 1):
        path = f"onchain/networks/solana/tokens/{anchor}/pools?page={page}"
        sources.append(path)
        for p in cg(path).get("data", []):
            r = p["relationships"]
            mints = {mint_of(r["base_token"]), mint_of(r["quote_token"])}
            if mints == {pair["mint_a"], pair["mint_b"]} and \
                    r["dex"]["data"]["id"] in FAMILIES:
                found[p["attributes"]["address"]] = trim_pool(p)
    if pair["id"] == "SOL-USDC":
        # Search surfaces extra pools (incl. fee-tier-in-name ones).
        path = "onchain/search/pools?query=SOL%20USDC&network=solana&page=1"
        sources.append(path)
        for p in cg(path).get("data", []):
            r = p["relationships"]
            mints = {mint_of(r["base_token"]), mint_of(r["quote_token"])}
            if mints == {pair["mint_a"], pair["mint_b"]} and \
                    r["dex"]["data"]["id"] in FAMILIES:
                found.setdefault(p["attributes"]["address"], trim_pool(p))
    pools = sorted(found.values(),
                   key=lambda x: float(x["reserve_in_usd"] or 0), reverse=True)
    selected = pools[:pair["max_pools"]]
    # Guarantee at least one pool whose name carries a fee tier, if one exists,
    # so the fee-parsing path is exercised by real data.
    if selected and not any("%" in p["name"] for p in selected):
        named = [p for p in pools if "%" in p["name"]]
        if named:
            selected[-1] = named[0]
    return selected, sources


def fetch_ohlcv(pool_address):
    path = (f"onchain/networks/solana/pools/{pool_address}"
            f"/ohlcv/day?aggregate=1&limit=31")
    data = cg(path)
    attrs = data["data"]["attributes"]
    candles = sorted(attrs["ohlcv_list"], key=lambda c: c[0])  # oldest first
    return {
        "source": path,
        "meta": data.get("meta"),
        "candles": [
            {"ts": c[0] * 1000, "open": c[1], "high": c[2], "low": c[3],
             "close": c[4], "volume_usd": c[5]}
            for c in candles
        ],
    }


def main():
    snapshot = {
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "source": "CoinGecko API (onchain / GeckoTerminal data) via cg.py helper",
        "note": ("Real market data captured at fetched_at. Pool fields are "
                 "trimmed to what the UI uses; values are unmodified API "
                 "strings/numbers. This is a labelled fallback, not live data."),
        "pairs": {},
    }
    for pair in PAIRS:
        print(f"Pair {pair['label']}")
        pools, sources = fetch_pair_pools(pair)
        print(f"  selected {len(pools)} pools")
        for pool in pools:
            print(f"    {pool['dex']:14s} {pool['name']:22s} "
                  f"liq=${float(pool['reserve_in_usd'] or 0):,.0f}")
            pool["ohlcv_day"] = fetch_ohlcv(pool["address"])
        snapshot["pairs"][pair["id"]] = {
            "label": pair["label"],
            "mint_a": pair["mint_a"], "mint_b": pair["mint_b"],
            "symbol_a": pair["symbol_a"], "symbol_b": pair["symbol_b"],
            "pool_sources": sources,
            "pools": pools,
        }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(snapshot, f, indent=1)
    print(f"Wrote {OUT} ({os.path.getsize(OUT)} bytes)")


if __name__ == "__main__":
    main()
