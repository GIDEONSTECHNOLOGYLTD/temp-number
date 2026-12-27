#!/usr/bin/env node
/**
 * Export extended PUBLIC keys (xpubs) for per-deposit HD addresses.
 *
 * ⚠️  Run ONCE, OFFLINE, on YOUR machine — never on the server.
 *     Reads the 12-word mnemonic from ~/.tempsms-mnemonic (or $MNEMONIC_FILE),
 *     derives account-level xpubs, prints them, and DELETES the mnemonic file.
 *
 * xpubs are PUBLIC — safe to paste into Hostless env vars or share with Devin.
 * They can generate/watch deposit addresses but CANNOT spend funds.
 *
 * Usage:
 *   echo "word1 word2 ... word12" > ~/.tempsms-mnemonic && chmod 600 ~/.tempsms-mnemonic
 *   node scripts/export-xpubs.js
 *   → copy the HD_XPUB_* lines into Hostless secrets
 */

const fs = require('fs');
const { mnemonicToSeedSync, validateMnemonic } = require('@scure/bip39');
const { wordlist } = require('@scure/bip39/wordlists/english.js');
const { HDKey } = require('@scure/bip32');

// Account-level derivation paths — MUST match the paths used for the
// existing index-0 addresses (generate-wallet-addresses.js) so deposit
// addresses sit in the same wallet family Trust Wallet already shows.
//
// NOTE: ETH/BNB/MATIC share ONE EVM xpub (m/44'/60'/0') — Trust Wallet
// derives all EVM chains from the Ethereum path, which is also why the
// current env has the same 0x address for all three.
const XPUBS = {
  HD_XPUB_BTC:  "m/84'/0'/0'",    // Bitcoin native segwit (bech32)
  HD_XPUB_LTC:  "m/84'/2'/0'",    // Litecoin segwit
  HD_XPUB_EVM:  "m/44'/60'/0'",   // Ethereum path — also covers BNB + Polygon
  HD_XPUB_TRON: "m/44'/195'/0'",  // TRON (USDT-TRC20)
};

function main() {
  const filePath = process.env.MNEMONIC_FILE || `${process.env.HOME}/.tempsms-mnemonic`;
  if (!fs.existsSync(filePath)) {
    console.error(`Mnemonic file not found: ${filePath}`);
    console.error('Run: echo "word1 ... word12" > ~/.tempsms-mnemonic && chmod 600 ~/.tempsms-mnemonic');
    process.exit(1);
  }

  const mnemonic = fs.readFileSync(filePath, 'utf8').trim();
  fs.unlinkSync(filePath); // delete immediately — phrase lives only in memory now

  if (!validateMnemonic(mnemonic, wordlist)) {
    console.error('ERROR: mnemonic checksum invalid — possible typo. File already deleted; start over.');
    process.exit(1);
  }

  const seed = mnemonicToSeedSync(mnemonic);
  const master = HDKey.fromMasterSeed(seed);

  console.log('=== TempSMS Pro — HD xpub export ===\n');
  console.log('Paste these into Hostless env vars (public keys — safe):\n');
  for (const [envName, path] of Object.entries(XPUBS)) {
    const account = master.derive(path);
    console.log(`${envName}=${account.publicExtendedKey}`);
  }

  console.log('\n=== Next steps ===');
  console.log('1. hostless secrets set HD_XPUB_BTC=... (etc. for all 4)');
  console.log('2. Keep your 12-word phrase OFFLINE forever — it controls everything.');
  console.log('3. xpubs can watch/generate addresses but CANNOT move funds.');
}

main();
