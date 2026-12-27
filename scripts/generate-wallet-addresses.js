#!/usr/bin/env node
/**
 * Generate crypto wallet addresses from a 12-word mnemonic (BIP39/BIP44/BIP84).
 * Optimized for Trust Wallet derivation paths.
 *
 * ⚠️  SECURITY: Run this ONCE, OFFLINE. The mnemonic is NEVER stored or sent anywhere.
 *     Only the generated ADDRESSES go into your .env / Hostless env vars.
 *     Keep the mnemonic safe — it controls all funds.
 *
 * Usage:
 *   1. echo "word1 word2 ... word12" > ~/.tempsms-mnemonic && chmod 600 ~/.tempsms-mnemonic
 *   2. node scripts/generate-wallet-addresses.js
 *   3. File is auto-deleted after reading
 */

const fs = require('fs');
const { ethers } = require('ethers');
const bitcoin = require('bitcoinjs-lib');
const ecc = require('tiny-secp256k1');
const { sha256 } = require('@noble/hashes/sha2.js');
const { keccak_256 } = require('@noble/hashes/sha3.js');
const { HDKey } = require('@scure/bip32');
const { mnemonicToSeedSync, validateMnemonic } = require('@scure/bip39');
const { wordlist } = require('@scure/bip39/wordlists/english.js');

bitcoin.initEccLib(ecc);

// ── Trust Wallet derivation paths ────────────────────────────────────────────
// BTC/LTC: BIP84 (bech32) via bitcoinjs-lib
// ETH/BNB: BIP44 via ethers.js HDNodeWallet (verified to match Trust Wallet)
// TRON: BIP44 m/44'/195'/0'/0/0, TRON address from private key
const COINS = {
  BTC: {
    path: "m/84'/0'/0'/0/0",
    type: 'bitcoin-segwit',
    network: bitcoin.networks.bitcoin,
  },
  LTC: {
    path: "m/84'/2'/0'/0/0",
    type: 'litecoin-segwit',
    network: {
      messagePrefix: '\x19Litecoin Signed Message:\n',
      bech32: 'ltc',
      bip32: { public: 0x0488b21e, private: 0x0488ade4 },
      pubKeyHash: 0x30,
      scriptHash: 0x32,
      wif: 0xb0,
    },
  },
  ETH: {
    path: "m/44'/60'/0'/0/0",
    type: 'evm',
  },
  BNB: {
    path: "m/44'/714'/0'/0/0",
    type: 'evm',
  },
  USDT_TRC20: {
    path: "m/44'/195'/0'/0/0",
    type: 'tron',
  },
};

function base58check(payload) {
  // bs58check.encode automatically adds the 4-byte checksum
  const { default: bs58check } = require('bs58check');
  return bs58check.encode(Buffer.from(payload));
}

// Derive private key at path using @scure/bip32 (for BTC/LTC/TRON)
function derivePrivateKey(mnemonic, path) {
  const seed = mnemonicToSeedSync(mnemonic);
  const master = HDKey.fromMasterSeed(seed);
  const key = master.derive(path);
  return key.privateKey;
}

// ── Address derivation per chain type ────────────────────────────────────────
function deriveAddress(mnemonic, coin) {
  if (coin.type === 'evm') {
    // Use ethers.js HDNodeWallet — verified to match Trust Wallet exactly
    // fromPhrase with path derives directly to that path
    const wallet = ethers.HDNodeWallet.fromPhrase(mnemonic, '', coin.path);
    return wallet.address;
  }

  // For BTC/LTC/TRON, use @scure/bip32 to get private key
  const privKey = derivePrivateKey(mnemonic, coin.path);

  if (coin.type === 'bitcoin-segwit' || coin.type === 'litecoin-segwit') {
    // P2WPKH (native segwit) using bitcoinjs-lib
    const pubkey = ecc.pointFromScalar(privKey, true); // compressed
    const { address } = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(pubkey),
      network: coin.network,
    });
    return address;
  }

  if (coin.type === 'tron') {
    // TRON: uncompressed pubkey WITHOUT 0x04 prefix (64 bytes) -> keccak256 -> last 20 bytes -> 0x41 prefix -> base58check
    const uncompressed = ecc.pointFromScalar(privKey, false); // 65 bytes, starts with 0x04
    const pubkeyNoPrefix = uncompressed.slice(1); // remove 0x04 prefix -> 64 bytes
    const hash = keccak_256(pubkeyNoPrefix);
    const addrBytes = Buffer.concat([Buffer.from([0x41]), Buffer.from(hash.slice(12))]);
    return base58check(addrBytes);
  }

  throw new Error(`Unknown coin type: ${coin.type}`);
}

async function main() {
  console.log('=== TempSMS Pro — Trust Wallet Address Generator ===\n');
  console.log('Deriving addresses using Trust Wallet paths (BIP84/BIP44).\n');

  const filePath = process.env.MNEMONIC_FILE || `${process.env.HOME}/.tempsms-mnemonic`;
  if (!fs.existsSync(filePath)) {
    console.error(`Mnemonic file not found: ${filePath}`);
    console.error('Run: echo "word1 ... word12" > ~/.tempsms-mnemonic && chmod 600 ~/.tempsms-mnemonic');
    process.exit(1);
  }

  const mnemonic = fs.readFileSync(filePath, 'utf8').trim();

  if (!validateMnemonic(mnemonic, wordlist)) {
    console.warn('⚠️  Mnemonic checksum invalid — possible typo.');
    console.warn('   Derived addresses may NOT match your wallet. Verify carefully.\n');
  }

  fs.unlinkSync(filePath);
  console.log('Mnemonic read and file deleted. Deriving addresses...\n');

  const result = {};
  for (const [name, cfg] of Object.entries(COINS)) {
    try {
      const address = deriveAddress(mnemonic, cfg);
      result[name] = address;
      console.log(`${name.padEnd(12)} ${address}`);
    } catch (e) {
      console.error(`${name}: FAILED — ${e.message}`);
    }
  }

  console.log('\n=== Copy these into Hostless env vars ===\n');
  for (const [name, addr] of Object.entries(result)) {
    console.log(`CRYPTO_${name}_ADDRESS=${addr}`);
  }

  console.log('\n=== IMPORTANT ===');
  console.log('1. These are Trust Wallet-compatible addresses (BIP84/BIP44)');
  console.log('2. ETH/BNB verified against ethers.js — should match Trust Wallet');
  console.log('3. NEVER put the recovery phrase in env vars or code');
  console.log('4. Keep the recovery phrase offline');
}

main().catch(e => { console.error(e); process.exit(1); });
