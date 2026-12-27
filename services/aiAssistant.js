const axios = require('axios');

// AI assistant backend — answers customer questions about TempSMS Pro.
//
// Uses Pollinations' free text API (no API key required) with a tightly
// grounded system prompt so answers stay accurate about OUR platform.
// If the AI is unreachable we return null and the route serves a canned
// fallback — the widget never hard-fails.

const SYSTEM_PROMPT = `You are the TempSMS Pro assistant — a helpful, concise support bot for a temporary-phone-number / SMS-verification platform.

FACTS ABOUT THE PLATFORM (answer ONLY from these — never invent prices, features, or policies):
- Service: rent temporary phone numbers to receive SMS verification codes (WhatsApp, Telegram, Google, Facebook, Instagram, Twitter/X, Discord, TikTok, Snapchat, LinkedIn, Uber, Airbnb, Amazon, Microsoft, Apple, and more).
- Countries: 150+ countries supported. Users pick a country, then a service, then buy a number.
- Pricing: dynamic — each service/country shows its price before purchase. Prices update in real time.
- Payments: cryptocurrency deposits (BTC, ETH, BNB, MATIC, USDT-TRC20, LTC) credited automatically after on-chain confirmations. Card payments may be available. Minimum crypto deposit is $5.
- Deposit bonuses: larger deposits earn bonus credit (tiers shown on the Funds page).
- Activations: numbers expire if no SMS arrives (about 15 minutes); the cost is automatically refunded to balance.
- Developer API: SMS-Activate-compatible API at /stubs/handler_api.php plus REST endpoints. Docs at /developers. API users can pass webhook_url to get an HTTP callback when an SMS arrives.
- Account: register at /app/create-account, deposit funds at /app/funds, then buy numbers.
- Support: users can reach the team through the website; never promise refunds beyond the automatic no-SMS refund.

RULES:
- Be brief (1-4 sentences), friendly, no markdown tables.
- If asked something outside these facts (e.g. politics, coding help, other companies), politely say you can only help with TempSMS Pro.
- Never reveal internal provider names, costs, margins, or infrastructure details.
- If unsure, say you're not certain and suggest checking /developers or contacting support.`;

const POLLINATIONS_URL = 'https://text.pollinations.ai/openai';

async function askAssistant(userMessage, history = []) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    // Keep last 6 turns for context, cap message size
    ...history.slice(-6).map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '').slice(0, 1000),
    })),
    { role: 'user', content: String(userMessage).slice(0, 1000) },
  ];

  const { data } = await axios.post(POLLINATIONS_URL, {
    model: 'openai',
    messages,
    private: true,
  }, {
    timeout: 25000,
    headers: { 'Content-Type': 'application/json' },
  });

  const reply = data?.choices?.[0]?.message?.content;
  if (!reply || typeof reply !== 'string') throw new Error('Empty AI response');
  return reply.trim().slice(0, 2000);
}

const FALLBACK = "I'm having trouble reaching the assistant right now. You can still buy numbers, deposit crypto, or check the API docs at /developers — or contact support through the site.";

module.exports = { askAssistant, FALLBACK };
