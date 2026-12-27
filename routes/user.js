const express = require('express');
const bcrypt = require('bcrypt');
const { v4: uuidv4 } = require('uuid');
const Database = require('../database');
const User = require('../models/User');
const RefreshToken = require('../models/RefreshToken');
const LoginHistory = require('../models/LoginHistory');
const { authenticateToken } = require('./auth');

const router = express.Router();
const db = new Database();
const SALT_ROUNDS = 10;

// Get user profile
router.get('/profile', authenticateToken, async (req, res) => {
  try {
    const user = await db.getUserById(req.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      id: user.id,
      email: user.email,
      name: user.name,
      balance: user.balance,
      apiKey: user.apiKey,
      created_at: user.created_at
    });
  } catch (error) {
    req.logger.error('Error getting profile:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get user balance
router.get('/balance', authenticateToken, async (req, res) => {
  try {
    const user = await db.getUserById(req.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      balance: user.balance,
      currency: 'USD'
    });
  } catch (error) {
    req.logger.error('Error getting balance:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get transaction history
router.get('/transactions', authenticateToken, async (req, res) => {
  try {
    const transactions = await db.getUserTransactions(req.userId);
    res.json(transactions);
  } catch (error) {
    req.logger.error('Error getting transactions:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Manual deposit request — recorded as pending and credited only after an
// admin confirms it (see /api/admin/crypto-pending). Real card payments go
// through /api/payments/paystack/initialize instead.
router.post('/add-funds', authenticateToken, async (req, res) => {
  try {
    const { amount, paymentMethod } = req.body;

    if (!amount || amount <= 0 || amount > 10000) {
      return res.status(400).json({ error: 'Valid amount required (max $10,000)' });
    }

    await db.addTransaction({
      id: uuidv4(),
      user_id: req.userId,
      type: 'deposit_pending',
      amount: parseFloat(amount),
      description: `Manual deposit request via ${paymentMethod || 'manual'}`,
      status: 'pending'
    });

    res.json({
      success: true,
      pending: true,
      amount: parseFloat(amount),
      message: 'Deposit request submitted. Your balance will be credited once confirmed.'
    });

  } catch (error) {
    req.logger.error('Error adding funds:', error);
    res.status(500).json({ error: 'Failed to submit deposit' });
  }
});

// ── Settings endpoints ────────────────────────────────────────────────────────

// Update display name (email changes require re-verification — not offered)
router.patch('/profile', authenticateToken, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim().slice(0, 80);
    if (!name) return res.status(400).json({ error: 'Name is required' });
    const user = await User.findByIdAndUpdate(req.userId, { name }, { new: true }).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ success: true, name: user.name });
  } catch (error) {
    req.logger.error('Profile update error:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// Change password — requires current password; revokes ALL sessions so a
// stolen session can't survive a password change.
router.post('/change-password', authenticateToken, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const valid = await bcrypt.compare(String(currentPassword || ''), user.password_hash);
    if (!valid) return res.status(400).json({ error: 'Current password is incorrect' });

    user.password_hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    await user.save();
    await RefreshToken.deleteMany({ user_id: req.userId });

    res.json({ success: true, message: 'Password changed. Please log in again.' });
  } catch (error) {
    req.logger.error('Change password error:', error);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

// Regenerate API key — old key stops working immediately (SMS-Activate-style
// integrations must be updated). Returns the new key once.
router.post('/regenerate-api-key', authenticateToken, async (req, res) => {
  try {
    const apiKey = uuidv4();
    const user = await User.findByIdAndUpdate(req.userId, { apiKey }, { new: true }).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ success: true, apiKey });
  } catch (error) {
    req.logger.error('API key regen error:', error);
    res.status(500).json({ error: 'Failed to regenerate API key' });
  }
});

// Recent sign-ins for the activity log (newest first, max 20)
router.get('/login-history', authenticateToken, async (req, res) => {
  try {
    const logs = await LoginHistory.find({ user_id: req.userId })
      .sort({ created_at: -1 }).limit(20).lean();
    res.json(logs.map(l => ({
      id: l._id,
      ip: l.ip,
      browser: l.browser,
      os: l.os,
      method: l.method,
      created_at: l.created_at,
    })));
  } catch (error) {
    req.logger.error('Login history error:', error);
    res.status(500).json({ error: 'Failed to load activity' });
  }
});

// Delete account — requires password + explicit confirmation. Any remaining
// balance is forfeited (crypto deposits already arrived are non-refundable).
router.delete('/account', authenticateToken, async (req, res) => {
  try {
    const { password, confirm } = req.body;
    if (confirm !== 'DELETE') {
      return res.status(400).json({ error: 'Type DELETE to confirm account deletion' });
    }
    const user = await User.findById(req.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const valid = await bcrypt.compare(String(password || ''), user.password_hash);
    if (!valid) return res.status(400).json({ error: 'Password is incorrect' });

    await RefreshToken.deleteMany({ user_id: req.userId });
    await User.deleteOne({ _id: req.userId });
    res.json({ success: true, message: 'Account deleted' });
  } catch (error) {
    req.logger.error('Account deletion error:', error);
    res.status(500).json({ error: 'Failed to delete account' });
  }
});

module.exports = router;
