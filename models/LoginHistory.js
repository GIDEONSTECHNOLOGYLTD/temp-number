const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

// One doc per successful authentication — powers the user's
// "Recent activity" view in Settings.
const loginHistorySchema = new mongoose.Schema({
  _id: { type: String, default: uuidv4 },
  user_id: { type: String, ref: 'User', required: true },
  ip: { type: String, default: null },
  user_agent: { type: String, default: null },
  browser: { type: String, default: null },
  os: { type: String, default: null },
  method: { type: String, default: 'password' }, // password | telegram | register
  created_at: { type: Date, default: Date.now }
}, { _id: false, versionKey: false });

loginHistorySchema.index({ user_id: 1, created_at: -1 });
// Auto-expire records after 90 days
loginHistorySchema.index({ created_at: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

module.exports = mongoose.model('LoginHistory', loginHistorySchema);
