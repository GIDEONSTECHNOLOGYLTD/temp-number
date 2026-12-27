const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticateToken } = require('./auth');
const { askAssistant, FALLBACK } = require('../services/aiAssistant');

const router = express.Router();

// Tight per-user limit — AI calls cost us upstream quota.
const aiLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.userId || req.ip,
  message: { error: 'Too many assistant messages. Please slow down.' },
});

router.post('/chat', authenticateToken, aiLimiter, async (req, res) => {
  try {
    const { message, history } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'message is required' });
    }
    const safeHistory = Array.isArray(history)
      ? history.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-6)
      : [];

    const reply = await askAssistant(message.trim(), safeHistory);
    res.json({ reply });
  } catch (err) {
    req.logger?.warn?.('AI assistant error:', err.message);
    // Never hard-fail the chat — serve a graceful fallback.
    res.json({ reply: FALLBACK, degraded: true });
  }
});

module.exports = router;
