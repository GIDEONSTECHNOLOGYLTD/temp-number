#!/usr/bin/env node
/**
 * Generate crypto wallet addresses from a 12-word mnemonic (BIP39/BIP44).
 *
 * ⚠️  SECURITY: Run this ONCE, OFFLINE. The mnemonic is NEVER stored or sent anywhere.
 *     Only the generated ADDRESSES go into your .env / Hostless env vars.
 *     Keep the mnemonic safe — it controls all funds.
 *
 * Usage:
 *   node scripts/generate-wallet-addresses.js
 *   (prompts for mnemonic securely, outputs addresses to stdout)
 *
 * Or non-interactively (for testing only — avoid in production):
 *   MNEMONIC="word1 word2 ... word12" node scripts/generate-wallet-addresses.js
 */

const readline = require('readline');

// ── Derivation libraries ──────────────────────────────────────────────────────
// We use @scure/* (audited, modern) for BIP32/BIP39 and ethers for ETH addresses.
const { mnemonicToSeedSync } = require('@scure/bip39');
const { wordlist } = require('@scure/bip39/wordlists/english');
const { HDKey } = require('@scure/bip32');
const { sha256 } = require('@noble/hashes/sha256');
const { ripemd160 } = require('@noble/hashes/ripemd160');
const bs58check = require('bs58check');
const { ethers } = require('ethers');

// ── Helpers ───────────────────────────────────────────────────────────────────
function base58check(payload) {
  const check = sha256(sha256(payload));
  return bs58check.encode(Buffer.concat([payload, check.slice(0, 4)]));
}

function pubKeyToAddress(compressedPubKey, versionByte) {
  const hash = ripemd160(sha256(compressedPubKey));
  return base58check(Buffer.concat([Buffer.from([versionByte]), hash]));
}

// ── Derivation paths (BIP44) ─────────────────────────────────────────────────
// coin type: BTC=0, LTC=2, ETH=60, BNB=714, USDT-TRC20=195
const COINS = {
  BTC: { coinType: 0, account: 0, change: 0, index: 0, version: 0x00, script: 'p2pkh' },
  ETH: { coinType: 60, account: 0, change: 0, index: 0 },
  BNB: { coinType: 714, account: 0, change: 0, index: 0 },
  LTC: { coinType: 2, account: 0, change: 0, index: 0, version: 0x30, script: 'p2pkh' },
  // USDT on TRC20 uses the same address format as TRON (base58check, prefix 0x41)
  USDT_TRC20: { coinType: 195, account: 0, change: 0, index: 0, version: 0x41, script: 'tron' },
};

function deriveKey(mnemonic, coinType) {
  const seed = mnemonicToSeedSync(mnemonic, wordlist);
  const master = HDKey.fromMasterSeed(seed);
  return master
    .derive(`m/44'/${coinType}'/0'`)   // account level
    .derive('0')                        // change (external)
    .derive('0');                       // first receiving address
}

function addressForCoin(key, coin) {
  const pub = key.publicKey; // compressed 33 bytes
  if (coin.script === 'tron') {
    // TRON address: base58check(0x41 || keccak256(pubkey)[12:])
    const { keccak256 } = require('@noble/hashes/sha3');
    const hash = keccak256(pub.slice(1)); // uncompressed pubkey without prefix
    const addrBytes = Buffer.concat([Buffer.from([0x41]), Buffer.from(hash.slice(12))]);
    return base58check(addrBytes);
  }
  if (coin.version) {
    // BTC/LTC P2PKH
    return pubKeyToAddress(pub, coin.version);
  }
  // ETH/BNB: 0x + last 20 bytes of keccak256(uncompressed pubkey)
  const { keccak256 } = require('@noble/hashes/sha3');
  const uncompressed = Buffer.concat([Buffer.from([0x04]), key.publicKey]);
  const hash = keccak256(uncompressed);
  return '0x' + Buffer.from(hash.slice(12)).toString('hex');
}

// ── Interactive prompt ───────────────────────────────────────────────────────
function askMnemonic() {
  return new Promise((resolve) => {
    if (process.env.MNEMONIC) {
      resolve(process.env.MNEMONIC.trim());
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('Enter your 12-word recovery phrase (input hidden): ', () => {});
    // Simple hidden input
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    let input = '';
    process.stdin.on('data', (char) => {
      char = char.toString();
      if (char === '\n' || char === '\r' || char === '\u0004') {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        rl.close();
        console.log('');
        resolve(input.trim());
      } else if (char === '\u0003') {
        process.exit(0);
      } else if (char === '\u007f') {
        input = input.slice(0, -1);
      } else {
        input += char;
      }
    });
  });
}

async function main() {
  console.log('=== TempSMS Pro — Crypto Wallet Address Generator ===\n');
  console.log('This generates receiving addresses from your recovery phrase.');
  console.log('The phrase is NEVER stored. Only the addresses below are used.\n');

  const mnemonic = await askMnemonic();
  if (!mnemonic || mnemonic.split(' ').length < 12) {
    console.error('Invalid mnemonic. Need at least 12 words.');
    process.exit(1);
  }

  console.log('\nDeriving addresses...\n');

  const result = {};
  for (const [name, cfg] of Object.entries(COINS)) {
    try {
      const key = deriveKey(mnemonic, cfg.coinType);
      const address = addressForCoin(key, cfg);
      result[name] = address;
      console.log(`${name.padEnd(12)} ${address}`);
    } catch (e) {
      console.error(`${name}: FAILED — ${e.message}`);
    }
  }

  console.log('\n=== Copy these into your .env / Hostless env vars ===\n');
  for (const [name, addr] of Object.entries(result)) {
    console.log(`CRYPTO_${name}_ADDRESS=${addr}`);
  }
  console.log('\n=== IMPORTANT ===');
  console.log('1. Add these addresses to Hostless env vars (CRYPTO_*_ADDRESS)');
  console.log('2. NEVER put the recovery phrase in env vars or code');
  console.log('3. Keep the recovery phrase offline (hardware wallet / paper)');
  console.log('4. To withdraw funds, use your wallet app with the recovery phrase');
}

main().catch(e => { console.error(e); process.exit(1); });
