const axios = require('axios');

// Telegram bot via long-polling — works without HTTPS (no webhook needed).
// Responds to /start with a direct link to the app. When the domain + HTTPS
// land, the same bot gets a Mini App button (web_app) and auto-login.
const APP_URL = process.env.APP_URL || 'http://144.172.119.113:3001';

function startBot(logger) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || token.includes('your-')) return;

  const api = `https://api.telegram.org/bot${token}`;
  let offset = 0;

  async function reply(chatId, text, keyboard) {
    await axios.post(`${api}/sendMessage`, {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {})
    }).catch(err => logger?.error('TG reply failed:', err.response?.data || err.message));
  }

  const mainKeyboard = [
    [{ text: '📱 Open TempSMS Pro', web_app: { url: `${APP_URL}/app` } }],
    [{ text: '➕ Create Account / Sign In', web_app: { url: `${APP_URL}/app/create-account` } }]
  ];

  async function handle(update) {
    const msg = update.message;
    if (!msg || !msg.text) return;
    const chatId = msg.chat.id;
    const cmd = msg.text.split(' ')[0].split('@')[0];

    switch (cmd) {
      case '/start':
        await reply(chatId,
          `👋 <b>Welcome to TempSMS Pro!</b>\n\n` +
          `Get temporary phone numbers and receive SMS verification codes instantly.\n\n` +
          `✅ WhatsApp, Telegram, Google & more\n` +
          `✅ Pay only when your code arrives\n` +
          `✅ Instant automatic refunds\n\n` +
          `Tap below to open the app:`,
          mainKeyboard);
        break;

      case '/app':
        await reply(chatId, '📱 Open the app:', mainKeyboard);
        break;

      case '/help':
        await reply(chatId,
          `<b>How it works</b>\n\n` +
          `1️⃣ Create an account\n` +
          `2️⃣ Add funds (card or crypto)\n` +
          `3️⃣ Pick a service & country\n` +
          `4️⃣ Use the number — your code appears in seconds\n\n` +
          `No code? You are auto-refunded. Always.\n` +
          `Support: open the app and check My Numbers for your history.`);
        break;

      default:
        await reply(chatId, 'Use /start to begin or /app to open the app.', mainKeyboard);
    }
  }

  async function poll() {
    try {
      const { data } = await axios.get(`${api}/getUpdates`, {
        params: { offset, timeout: 30 },
        timeout: 35000
      });
      for (const update of data.result || []) {
        offset = update.update_id + 1;
        await handle(update);
      }
    } catch (err) {
      logger?.error('TG poll error:', err.response?.data || err.message);
      await new Promise(r => setTimeout(r, 5000));
    }
    setImmediate(poll);
  }

  poll();

  // Set the default Mini App button for every chat
  axios.post(`${api}/setChatMenuButton`, {
    menu_button: { type: 'web_app', text: 'Open App', web_app: { url: `${APP_URL}/app` } }
  }).catch(err => logger?.error('TG setChatMenuButton failed:', err.response?.data || err.message));

  logger?.info('Telegram bot started (long-polling)');
}

module.exports = { startBot };
