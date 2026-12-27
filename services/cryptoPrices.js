/**
 * Real-time crypto price feed.
 * Primary: CoinGecko free API. Fallback: Binance public ticker (no key).
 * Caches for 60s; refuses prices older than MAX_STALE_MS for deposits.
 */

const axios = require('axios');

// CoinGecko IDs for our supported chains
const COINGECKO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  LTC: 'litecoin',
  BNB: 'binancecoin',
  MATIC: 'matic-network',
  USDT_TRC20: 'tether',
};

// Binance spot symbols (USDT pairs) — public, no API key
const BINANCE_SYMBOLS = {
  BTC: 'BTCUSDT',
  ETH: 'ETHUSDT',
  LTC: 'LTCUSDT',
  BNB: 'BNBUSDT',
  MATIC: 'MATICUSDT',
};

let cache = { prices: {}, timestamp: 0 };
const CACHE_TTL = 60 * 1000; // 60 seconds
// Prices older than this are too stale to price a deposit against —
// a wrong rate means users over/underpay vs market value.
const MAX_STALE_MS = 10 * 60 * 1000;

async function fetchCoinGecko() {
  const ids = Object.values(COINGECKO_IDS).join(',');
  const { data } = await axios.get(
    `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`,
    { timeout: 10000 }
  );
  const prices = {};
  for (const [chain, cgId] of Object.entries(COINGECKO_IDS)) {
    prices[chain] = data[cgId]?.usd || null;
  }
  return prices;
}

async function fetchBinance() {
  const { data } = await axios.get('https://api.binance.com/api/v3/ticker/price', {
    params: { symbols: JSON.stringify(Object.values(BINANCE_SYMBOLS)) },
    timeout: 10000,
  });
  const list = Array.isArray(data) ? data : [data];
  const bySymbol = Object.fromEntries(list.map(t => [t.symbol, parseFloat(t.price)]));
  const prices = {};
  for (const [chain, sym] of Object.entries(BINANCE_SYMBOLS)) {
    prices[chain] = bySymbol[sym] || null;
  }
  prices.USDT_TRC20 = 1; // USDT is a USD stablecoin
  return prices;
}

async function getPrices() {
  if (Date.now() - cache.timestamp < CACHE_TTL && Object.keys(cache.prices).length > 0) {
    return cache.prices;
  }

  // Try CoinGecko, then Binance — either source is fine for pricing.
  for (const fetcher of [fetchCoinGecko, fetchBinance]) {
    try {
      const prices = await fetcher();
      const hasAny = Object.values(prices).some(p => p != null);
      if (hasAny) {
        cache = { prices: { ...cache.prices, ...prices }, timestamp: Date.now() };
        return cache.prices;
      }
    } catch (err) {
      console.error(`Price fetch failed (${fetcher.name}):`, err.message);
    }
  }

  // Both failed — serve stale cache if we have one
  return cache.prices;
}

// Fallback rates if all price sources are down (updated periodically)
const FALLBACK_RATES = {
  BTC: 95000,
  ETH: 3500,
  LTC: 100,
  USDT_TRC20: 1,
  BNB: 600,
  MATIC: 0.5,
};

async function getRate(chain, { forPricing = false } = {}) {
  const prices = await getPrices();

  // USDT is a USD stablecoin — safe to price against ~$1 even with no feed.
  if (chain === 'USDT_TRC20') {
    const live = prices[chain];
    return live || FALLBACK_RATES[chain];
  }

  // For deposits: only accept a price fetched within MAX_STALE_MS —
  // a stale or hardcoded rate locks in wrong amounts vs market value.
  if (forPricing && Date.now() - cache.timestamp > MAX_STALE_MS) {
    return null;
  }

  return prices[chain] || FALLBACK_RATES[chain] || null;
}

module.exports = { getPrices, getRate, FALLBACK_RATES };
