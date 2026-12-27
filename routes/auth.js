const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { body, validationResult } = require('express-validator');
const { v4: uuidv4 } = require('uuid');
const User = require('../models/User');
const RefreshToken = require('../models/RefreshToken');
const LoginHistory = require('../models/LoginHistory');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../config/email');

const router = express.Router();
// Never fall back to a public constant — a guessable JWT secret lets anyone
// forge admin tokens. env.js validation also enforces this in production.
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}
const authLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 20,
  message: { error: 'Too many attempts. Please try again in 5 minutes.' },
  standardHeaders: true,
  legacyHeaders: false
});

const SALT_ROUNDS = 10;
const ACCESS_TOKEN_EXPIRY = '15m';
const REFRESH_TOKEN_DAYS = 30;

function signAccessToken(user) {
  return jwt.sign(
    { userId: user._id || user.id, email: user.email, isAdmin: user.isAdmin || false },
    JWT_SECRET,
    { expiresIn: ACCESS_TOKEN_EXPIRY }
  );
}

async function issueRefreshToken(userId) {
  const token = uuidv4();
  const expires_at = new Date(Date.now() + REFRESH_TOKEN_DAYS * 24 * 60 * 60 * 1000);
  await RefreshToken.create({ user_id: userId, token, expires_at });
  return token;
}

// Record a successful sign-in for the user's activity log. Best-effort —
// never let history tracking break authentication.
function parseUserAgent(ua = '') {
  const os = /iPhone|iPad/.test(ua) ? 'iOS'
    : /Android/.test(ua) ? 'Android'
    : /Mac OS/.test(ua) ? 'macOS'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux' : 'Unknown';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : 'Unknown';
  return { browser, os };
}

async function recordLogin(userId, req, method) {
  try {
    const ua = String(req.headers['user-agent'] || '');
    const { browser, os } = parseUserAgent(ua);
    await LoginHistory.create({
      user_id: userId,
      ip: req.ip || req.headers['x-forwarded-for'] || null,
      user_agent: ua.slice(0, 300),
      browser, os, method,
    });
  } catch (_) { /* non-fatal */ }
}

// Apply rate limit to all /api/auth routes (register, login, refresh, reset, telegram)
router.use(authLimiter);

// ── Register ─────────────────────────────────────────────────────────────────
router.post('/register', [
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters'),
  body('name').trim().notEmpty().withMessage('Name is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { email, password, name } = req.body;
    if (await User.findOne({ email })) return res.status(409).json({ error: 'Email already registered' });

    const password_hash = await bcrypt.hash(password, SALT_ROUNDS);
    const verificationToken = crypto.randomBytes(32).toString('hex');
    const userId = uuidv4();

    await User.create({ _id: userId, email, password_hash, name, balance: 0, verificationToken });

    try { await sendVerificationEmail(email, name, verificationToken); } catch (_) { /* non-fatal */ }

    const accessToken = signAccessToken({ _id: userId, email, isAdmin: false });
    const refreshToken = await issueRefreshToken(userId);
    await recordLogin(userId, req, 'register');

    res.status(201).json({
      accessToken,
      refreshToken,
      user: { id: userId, email, name, balance: 0, isVerified: false }
    });
  } catch (error) {
    req.logger.error('Registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// ── Login ─────────────────────────────────────────────────────────────────────
router.post('/login', [
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').notEmpty().withMessage('Password is required')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { email, password } = req.body;
    const user = await User.findOne({ email }).lean();
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    if (user.isBanned) return res.status(403).json({ error: 'Account suspended. Contact support.' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const accessToken = signAccessToken(user);
    const refreshToken = await issueRefreshToken(user._id);
    await recordLogin(user._id, req, 'password');

    res.json({
      accessToken,
      refreshToken,
      user: { id: user._id, email: user.email, name: user.name, balance: user.balance, isAdmin: user.isAdmin, isVerified: user.isVerified }
    });
  } catch (error) {
    req.logger.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// ── Telegram Mini App auto-login ──────────────────────────────────────────────
// Validates Telegram WebApp initData (HMAC-SHA256 with bot token), then
// finds or creates the account keyed by Telegram user ID.
router.post('/telegram', async (req, res) => {
  try {
    const { initData } = req.body;
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    if (!botToken) return res.status(503).json({ error: 'Telegram login not enabled' });
    if (!initData) return res.status(400).json({ error: 'initData required' });

    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    params.delete('hash');
    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');

    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const computed = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (computed !== hash) return res.status(401).json({ error: 'Invalid Telegram signature' });

    const tgUser = JSON.parse(params.get('user') || '{}');
    if (!tgUser.id) return res.status(400).json({ error: 'No Telegram user in initData' });

    let user = await User.findOne({ telegramId: String(tgUser.id) });
    if (!user) {
      const name = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || tgUser.username || `tg_${tgUser.id}`;
      const password_hash = await bcrypt.hash(uuidv4(), SALT_ROUNDS); // random password; TG identity is the auth
      user = await User.create({
        _id: uuidv4(),
        email: `tg_${tgUser.id}@telegram.tempsms.local`,
        password_hash,
        name,
        balance: 0,
        isVerified: true,
        telegramId: String(tgUser.id)
      });
    }
    if (user.isBanned) return res.status(403).json({ error: 'Account suspended' });

    const accessToken = signAccessToken(user);
    const refreshToken = await issueRefreshToken(user._id);
    await recordLogin(user._id, req, 'telegram');
    res.json({ accessToken, refreshToken, user: { id: user._id, name: user.name, balance: user.balance, isAdmin: user.isAdmin } });
  } catch (error) {
    req.logger.error('Telegram login error:', error);
    res.status(500).json({ error: 'Telegram login failed' });
  }
});

// ── Refresh Access Token ──────────────────────────────────────────────────────
router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(400).json({ error: 'Refresh token required' });

    const stored = await RefreshToken.findOne({ token: refreshToken }).lean();
    if (!stored || new Date() > stored.expires_at) {
      return res.status(401).json({ error: 'Refresh token invalid or expired' });
    }

    const user = await User.findById(stored.user_id).lean();
    if (!user || user.isBanned) return res.status(403).json({ error: 'Account not accessible' });

    // Rotate the refresh token: issue a new one and shrink the old token's
    // remaining life to a 120s grace window. The grace window prevents users
    // being logged out when two API calls refresh concurrently, while still
    // bounding the theft window for a stolen refresh token.
    const newRefreshToken = await issueRefreshToken(user._id);
    const graceExpiry = new Date(Date.now() + 120 * 1000);
    await RefreshToken.updateOne(
      { _id: stored._id },
      { $set: { expires_at: graceExpiry < stored.expires_at ? graceExpiry : stored.expires_at } }
    );

    const accessToken = signAccessToken(user);
    res.json({ accessToken, refreshToken: newRefreshToken });
  } catch (error) {
    req.logger.error('Refresh error:', error);
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// ── Logout (revoke refresh token) ─────────────────────────────────────────────
router.post('/logout', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (refreshToken) await RefreshToken.deleteOne({ token: refreshToken });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Logout failed' });
  }
});

// ── Verify Email ──────────────────────────────────────────────────────────────
router.get('/verify-email', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) return res.status(400).json({ error: 'Token required' });

    const user = await User.findOne({ verificationToken: token });
    if (!user) return res.status(400).json({ error: 'Invalid or expired verification link' });

    user.isVerified = true;
    user.verificationToken = null;
    await user.save();

    res.redirect('/?verified=1');
  } catch (error) {
    res.status(500).json({ error: 'Email verification failed' });
  }
});

// ── Forgot Password ───────────────────────────────────────────────────────────
router.post('/forgot-password', [
  body('email').isEmail().normalizeEmail().withMessage('Valid email required')
], async (req, res) => {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.json({ success: true }); // don't reveal existence

    const resetToken = crypto.randomBytes(32).toString('hex');
    user.resetPasswordToken = resetToken;
    user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await user.save();

    try { await sendPasswordResetEmail(email, user.name, resetToken); } catch (_) { /* non-fatal */ }
    res.json({ success: true, message: 'If that email exists, a reset link has been sent.' });
  } catch (error) {
    res.status(500).json({ error: 'Request failed' });
  }
});

// ── Reset Password ────────────────────────────────────────────────────────────
router.post('/reset-password', [
  body('token').notEmpty().withMessage('Token required'),
  body('password').isLength({ min: 6 }).withMessage('Password must be at least 6 characters')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

    const { token, password } = req.body;
    const user = await User.findOne({ resetPasswordToken: token, resetPasswordExpires: { $gt: new Date() } });
    if (!user) return res.status(400).json({ error: 'Reset link is invalid or has expired' });

    user.password_hash = await bcrypt.hash(password, SALT_ROUNDS);
    user.resetPasswordToken = null;
    user.resetPasswordExpires = null;
    await user.save();

    await RefreshToken.deleteMany({ user_id: user._id });
    res.json({ success: true, message: 'Password updated. Please log in.' });
  } catch (error) {
    res.status(500).json({ error: 'Password reset failed' });
  }
});

// ── Get current user ──────────────────────────────────────────────────────────
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await User.findById(req.userId).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ id: user._id, email: user.email, name: user.name, balance: user.balance, isAdmin: user.isAdmin, isVerified: user.isVerified, created_at: user.created_at });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get user' });
  }
});

// ── Middleware ─────────────────────────────────────────────────────────────────
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Access token required' });

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    // 401 (not 403) so clients know to attempt a token refresh —
    // 403 is reserved for authenticated-but-forbidden requests.
    if (err) return res.status(401).json({ error: 'Invalid or expired token' });
    req.userId = decoded.userId;
    req.userEmail = decoded.email;
    req.isAdmin = decoded.isAdmin || false;
    next();
  });
}

module.exports = { router, authenticateToken };
