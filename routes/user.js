const express = require('express');
const { v4: uuidv4 } = require('uuid');
const Database = require('../database');
const { authenticateToken } = require('./auth');

const router = express.Router();
const db = new Database();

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

module.exports = router;
