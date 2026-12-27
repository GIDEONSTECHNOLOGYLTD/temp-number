/**
 * Real-time crypto price feed using CoinGecko free API.
 * Caches prices for 60 seconds to avoid rate limits.
 */

const axios = require('axios');

// CoinGecko IDs for our supported chains
const COINGECKO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  LTC: 'litecoin',
  BNB: 'binancecoin',
  MATIC: 'matic-network',
  USDT_TRC20: 'tether', // USDT ≈ $1, but we use CoinGecko for accuracy
};

let cache = { prices: {}, timestamp: 0 };
const CACHE_TTL = 60 * 1000; // 60 seconds
// Prices older than this are too stale to price a deposit against —
// a wrong rate means users over/underpay vs market value.
const MAX_STALE_MS = 10 * 60 * 1000;

async function getPrices() {
  if (Date.now() - cache.timestamp < CACHE_TTL && Object.keys(cache.prices).length > 0) {
    return cache.prices;
  }

  try {
    const ids = Object.values(COINGECKO_IDS).join(',');
    const { data } = await axios.get(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd`,
      { timeout: 10000 }
    );

    const prices = {};
    for (const [chain, cgId] of Object.entries(COINGECKO_IDS)) {
      prices[chain] = data[cgId]?.usd || null;
    }

    cache = { prices, timestamp: Date.now() };
    return prices;
  } catch (err) {
    console.error('CoinGecko price fetch failed:', err.message);
    // Return cached prices even if stale, or fallback
    return cache.prices;
  }
}

// Fallback rates if CoinGecko is down (updated periodically)
const FALLBACK_RATES = {
  BTC: 95000,
  ETH: 3500,
  LTC: 100,
  USDT_TRC20: 1,
  BNB: 600,
  MATIC: 0.5,
};

async function getRate(chain) {
  const prices = await getPrices();
  const live = prices[chain];
  if (live) return live;

  // Stale-cache window: usable for display, NOT for pricing deposits.
  // Beyond MAX_STALE_MS we return null so /api/crypto/create fails loudly
  // instead of locking in a hardcoded rate that may be far from market.
  if (Date.now() - cache.timestamp > MAX_STALE_MS) {
    if (chain === 'USDT_TRC20') return FALLBACK_RATES[chain]; // USDT ≈ $1 always
    return null;
  }
  return FALLBACK_RATES[chain] || null;
}

module.exports = { getPrices, getRate, FALLBACK_RATES };
