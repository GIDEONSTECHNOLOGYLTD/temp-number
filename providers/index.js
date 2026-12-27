const TwilioProvider = require('./twilio');
const FiveSimProvider = require('./fivesim');
const SmsActivateProvider = require('./smsactivate');

// Provider priority for user activations:
//   1. 5sim     — cheapest SIM-backed numbers, best acceptance rate
//   2. SMS-Activate — fallback: covers Russia/China + redundancy when 5sim
//      is out of stock or down
//   3. Twilio   — only when explicitly allowed (VoIP numbers often rejected)
//
// Each provider's balance is cached for 60s so we don't hammer provider
// APIs on every activation request.

const balanceCache = new Map(); // providerName -> { usable, ts }
const BALANCE_CACHE_TTL = 60 * 1000;

async function isUsable(provider) {
  const name = provider.name;
  const cached = balanceCache.get(name);
  if (cached && Date.now() - cached.ts < BALANCE_CACHE_TTL) return cached.usable;

  let usable = false;
  try {
    const { balance } = await provider.getBalance();
    usable = balance > 0;
  } catch (err) {
    usable = false;
  }
  balanceCache.set(name, { usable, ts: Date.now() });
  return usable;
}

function getProvider() {
  const fivesim = new FiveSimProvider();
  if (fivesim.configured) return fivesim;
  const smsactivate = new SmsActivateProvider();
  if (smsactivate.configured) return smsactivate;
  const twilio = new TwilioProvider();
  if (twilio.configured) return twilio;
  return null;
}

// Ordered list of funded, usable providers for activation purchases.
// Callers should try each in order until acquireNumber succeeds.
async function getProviders(allowTwilio = false) {
  const candidates = [];

  const fivesim = new FiveSimProvider();
  if (fivesim.configured && await isUsable(fivesim)) candidates.push(fivesim);

  const smsactivate = new SmsActivateProvider();
  if (smsactivate.configured && await isUsable(smsactivate)) candidates.push(smsactivate);

  if (allowTwilio) {
    const twilio = new TwilioProvider();
    if (twilio.configured) candidates.push(twilio);
  }

  return candidates;
}

// Returns the configured SMS number provider, or null to fall back to simulation mode.
// 5sim is preferred: SIM-backed (non-VoIP) numbers that WhatsApp/Telegram actually accept,
// at ~$0.02/activation vs Twilio's $1.15/mo per number.
function getProviderSync() {
  return getProvider();
}

// Back-compat: single best provider (first usable in priority order).
async function getBestProvider(allowTwilio = true) {
  const providers = await getProviders(allowTwilio);
  return providers[0] || null;
}

// Instantiate a provider by the name stored on an Activation doc.
function providerByName(name) {
  switch (name) {
    case 'fivesim':
    case '5sim': // legacy docs stored the display name before the fix
      return new FiveSimProvider();
    case 'smsactivate': return new SmsActivateProvider();
    case 'twilio': return new TwilioProvider();
    default: return null;
  }
}

module.exports = {
  getProvider: getProviderSync,
  getBestProvider,
  getProviders,
  providerByName,
  TwilioProvider,
  FiveSimProvider,
  SmsActivateProvider,
};
