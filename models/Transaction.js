const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const transactionSchema = new mongoose.Schema({
  _id: { type: String, default: uuidv4 },
  user_id: { type: String, ref: 'User', required: true },
  type: { type: String, required: true },
  amount: { type: Number, required: true },
  description: { type: String },
  status: { type: String, default: 'completed' },
  currency: { type: String, default: 'USD' },
  // Crypto deposit matching data (chain, address, expectedCryptoAmount,
  // userSubmittedTxid). Without this field Mongoose strict mode silently
  // strips it and deposits can never be matched/credited.
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  completed_at: { type: Date, default: null },
  created_at: { type: Date, default: Date.now }
}, { _id: false, versionKey: false });

transactionSchema.index({ user_id: 1, created_at: -1 });
transactionSchema.index({ type: 1, status: 1 });
transactionSchema.index({ 'metadata.chain': 1, status: 1 });
// HD deposit addresses must never be reused — unique per (group, index).
// Sparse so legacy deposits without hdIndex/hdGroup are excluded.
transactionSchema.index(
  { 'metadata.hdGroup': 1, 'metadata.hdIndex': 1 },
  { unique: true, sparse: true }
);

module.exports = mongoose.model('Transaction', transactionSchema);
