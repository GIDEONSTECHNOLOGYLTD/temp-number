#!/usr/bin/env node
// Promote a user to admin manually:
//   MONGODB_URI=... node scripts/make-admin.js admin@example.com
// Or: ADMIN_EMAIL=admin@example.com is picked up automatically on server boot.

require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');

const email = (process.argv[2] || '').toLowerCase();
if (!email) {
  console.error('Usage: node scripts/make-admin.js <email>');
  process.exit(1);
}

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/tempsms');
  const res = await User.updateOne({ email }, { $set: { isAdmin: true } });
  if (res.matchedCount) {
    console.log(`✔ ${email} is now an admin`);
  } else {
    console.error(`✘ No user found with email ${email} — register first, then re-run`);
    process.exitCode = 1;
  }
  await mongoose.disconnect();
})().catch(err => {
  console.error(err.message);
  process.exit(1);
});
