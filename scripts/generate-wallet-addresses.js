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

const { mnemonicToSeedSync, validateMnemonic } = require('@scure/bip39');
const { HDKey } = require('@scure/bip32');
const { sha256 } = require('@noble/hashes/sha2.js');
const { ripemd160 } = require('@noble/hashes/legacy.js');
const { keccak_256 } = require('@noble/hashes/sha3.js');
const bitcoin = require('bitcoinjs-lib');
const ecc = require('tiny-secp256k1');

bitcoin.initEccLib(ecc);

// ── Trust Wallet derivation paths ────────────────────────────────────────────
// Trust Wallet uses BIP84 (bech32) for BTC/LTC and BIP44 for ETH/BNB/TRON.
const COINS = {
  BTC: {
    path: "m/84'/0'/0'/0/0",       // BIP84 native segwit (bc1...)
    type: 'bitcoin-segwit',
    network: bitcoin.networks.bitcoin,
  },
  LTC: {
    path: "m/84'/2'/0'/0/0",       // BIP84 native segwit (ltc1...)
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
    path: "m/44'/60'/0'/0/0",      // BIP44 Ethereum
    type: 'evm',
  },
  BNB: {
    path: "m/44'/714'/0'/0/0",     // BIP44 BNB Smart Chain
    type: 'evm',
  },
  USDT_TRC20: {
    path: "m/44'/195'/0'/0/0",     // BIP44 TRON (USDT-TRC20 uses TRON address)
    type: 'tron',
  },
};

function base58check(payload) {
  const { default: bs58check } = require('bs58check');
  const check = sha256(sha256(payload));
  return bs58check.encode(Buffer.concat([payload, Buffer.from(check.slice(0, 4))]));
}

// ── Address derivation per chain type ────────────────────────────────────────
function deriveAddress(mnemonic, coin) {
  const seed = mnemonicToSeedSync(mnemonic);
  const master = HDKey.fromMasterSeed(seed);
  const key = master.derive(coin.path);
  const pub = key.publicKey; // compressed 33 bytes

  if (coin.type === 'bitcoin-segwit' || coin.type === 'litecoin-segwit') {
    // P2WPKH (native segwit) using bitcoinjs-lib — handles bech32 encoding
    const network = coin.network;
    const { address } = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(pub),
      network,
    });
    return address;
  }

  if (coin.type === 'tron') {
    // TRON address: base58check(0x41 || keccak256(uncompressed_pubkey)[12:])
    const uncompressed = Buffer.concat([Buffer.from([0x04]), key.publicKey]);
    const hash = keccak_256(uncompressed);
    const addrBytes = Buffer.concat([Buffer.from([0x41]), Buffer.from(hash.slice(12))]);
    return base58check(addrBytes);
  }

  // EVM (ETH, BNB): 0x + last 20 bytes of keccak256(uncompressed pubkey)
  const uncompressed = Buffer.concat([Buffer.from([0x04]), key.publicKey]);
  const hash = keccak_256(uncompressed);
  return '0x' + Buffer.from(hash.slice(12)).toString('hex');
}

async function main() {
  console.log('=== TempSMS Pro — Trust Wallet Address Generator ===\n');
  console.log('Deriving addresses using Trust Wallet paths (BIP84/BIP44).\n');

  // Read mnemonic from file
  const filePath = process.env.MNEMONIC_FILE || `${process.env.HOME}/.tempsms-mnemonic`;
  if (!fs.existsSync(filePath)) {
    console.error(`Mnemonic file not found: ${filePath}`);
    console.error('Run: echo "word1 ... word12" > ~/.tempsms-mnemonic && chmod 600 ~/.tempsms-mnemonic');
    process.exit(1);
  }

  const mnemonic = fs.readFileSync(filePath, 'utf8').trim();

  // Validate mnemonic (warn but don't block — checksum may fail on typos)
  if (!validateMnemonic(mnemonic)) {
    console.warn('⚠️  Mnemonic checksum invalid — possible typo.');
    console.warn('   Derived addresses may NOT match your wallet. Verify carefully.\n');
  }

  // Delete file immediately after reading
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
  console.log('2. They should match what you see in your Trust Wallet app');
  console.log('3. NEVER put the recovery phrase in env vars or code');
  console.log('4. Keep the recovery phrase offline');
}

main().catch(e => { console.error(e); process.exit(1); });
