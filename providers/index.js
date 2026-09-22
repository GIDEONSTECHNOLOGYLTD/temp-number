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
async function getBestProvider(allowTwilio = true) {
  const fivesim = new FiveSimProvider();
  if (fivesim.configured) {
    try {
      const { balance } = await fivesim.getBalance();
      if (balance > 0) return fivesim;
    } catch (err) {
      // 5SIM balance check failed — treat as unusable and fall through
    }
  }
  if (!allowTwilio) return null;
  const twilio = new TwilioProvider();
  if (twilio.configured) return twilio;
  return null;
}

module.exports = { getProvider, getBestProvider, TwilioProvider, FiveSimProvider };
