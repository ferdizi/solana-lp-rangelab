/*
 * RangeLab deployment config.
 *
 * PROXY_BASE: base URL of the shared CoinGecko proxy (see ../proxy in the
 * hackathon workspace). The app calls {PROXY_BASE}/cg/<coingecko-path> so the
 * CoinGecko API key never ships in this page. Leave empty to default to the
 * labelled snapshot; users can also paste a proxy URL in the UI, pass
 * ?proxy=https://… , or use their own CoinGecko key (localStorage only).
 */
window.RANGELAB_CONFIG = {
  PROXY_BASE: 'https://long-tail-coingecko-proxy.vercel.app'
};
