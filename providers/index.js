const TwilioProvider = require('./twilio');
const FiveSimProvider = require('./fivesim');

// Returns the configured SMS number provider, or null to fall back to simulation mode.
// 5sim is preferred: SIM-backed (non-VoIP) numbers that WhatsApp/Telegram actually accept,
// at ~$0.02/activation vs Twilio's $1.15/mo per number.
function getProvider() {
  const fivesim = new FiveSimProvider();
  if (fivesim.configured) return fivesim;
  const twilio = new TwilioProvider();
  if (twilio.configured) return twilio;
  return null;
}

// Same as getProvider but balance-aware. Pass allowTwilio=false to prevent
// falling back to Twilio for user activations (Twilio numbers are often VoIP
// and get rejected by WhatsApp/Telegram, causing losses).
// Cache the 5sim balance check — it's called on every activation request and
// would otherwise hammer the 5sim API (rate limits + latency). 60s is fresh
// enough to notice a depleted balance quickly.
let balanceCache = { usable: null, ts: 0 };
const BALANCE_CACHE_TTL = 60 * 1000;

async function getBestProvider(allowTwilio = true) {
  const fivesim = new FiveSimProvider();
  if (fivesim.configured) {
    let usable = balanceCache.usable;
    if (usable === null || Date.now() - balanceCache.ts > BALANCE_CACHE_TTL) {
      try {
        const { balance } = await fivesim.getBalance();
        usable = balance > 0;
      } catch (err) {
        usable = false;
      }
      balanceCache = { usable, ts: Date.now() };
    }
    if (usable) return fivesim;
  }
  if (!allowTwilio) return null;
  const twilio = new TwilioProvider();
  if (twilio.configured) return twilio;
  return null;
}

module.exports = { getProvider, getBestProvider, TwilioProvider, FiveSimProvider };
