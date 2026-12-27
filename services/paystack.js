const axios = require('axios');

// Paystack key verification — never assume a key is production.
//
// Three layers of certainty before we show card payments to users:
//   1. Prefix check: live keys start with `sk_live_`, test keys `sk_test_`.
//   2. API check: Paystack must accept the key on a lightweight endpoint.
//   3. Kill switch: CARD_PAYMENTS_ENABLED=false disables card even with a
//      valid live key (useful while Paystack settlement/dashboard is untested).
//
// Result is cached for 10 minutes so /api/payments/methods stays fast.

const VERIFY_URL = 'https://api.paystack.co/bank?country=nigeria&perPage=1';
const CACHE_TTL = 10 * 60 * 1000;
let cache = { status: null, ts: 0 };

function classifyKey(key) {
  if (!key || typeof key !== 'string') return 'missing';
  if (key.startsWith('sk_live_')) return 'live';
  if (key.startsWith('sk_test_')) return 'test';
  if (key.includes('your-')) return 'placeholder';
  return 'unknown';
}

async function verifyPaystackKey() {
  const key = process.env.PAYSTACK_SECRET_KEY;
  const mode = classifyKey(key);

  if (mode !== 'live' && mode !== 'test') {
    return { enabled: false, mode, verified: false, reason: `key_${mode}` };
  }

  // Test keys are never production-ready — report but don't enable.
  if (mode === 'test') {
    return { enabled: false, mode, verified: true, reason: 'test_key' };
  }

  // Kill switch
  if (process.env.CARD_PAYMENTS_ENABLED === 'false') {
    return { enabled: false, mode, verified: true, reason: 'disabled_by_env' };
  }

  if (cache.status && Date.now() - cache.ts < CACHE_TTL) return cache.status;

  try {
    await axios.get(VERIFY_URL, {
      headers: { Authorization: `Bearer ${key}` },
      timeout: 8000,
    });
    const status = { enabled: true, mode: 'live', verified: true, reason: 'ok' };
    cache = { status, ts: Date.now() };
    return status;
  } catch (err) {
    const status = {
      enabled: false,
      mode: 'live',
      verified: false,
      reason: `api_error_${err.response?.status || 'unreachable'}`,
    };
    cache = { status, ts: Date.now() };
    return status;
  }
}

// Synchronous best-known status for hot paths — uses cache only.
function getCachedStatus() {
  return cache.status;
}

module.exports = { verifyPaystackKey, getCachedStatus, classifyKey };
