const { HDNodeWallet } = require('ethers');
const bitcoin = require('bitcoinjs-lib');
const ecc = require('tiny-secp256k1');
const { keccak_256 } = require('@noble/hashes/sha3.js');
const { default: bs58check } = require('bs58check');

bitcoin.initEccLib(ecc);

// HD per-deposit address derivation — PUBLIC keys only.
//
// Each chain group has an account-level xpub in env (exported offline via
// scripts/export-xpubs.js). We derive receive addresses at  <xpub>/0/<index>
// — index 0 matches the existing platform address; deposits use 1,2,3...
//
// Env vars (all optional — a chain without an xpub falls back to the
// static CRYPTO_*_ADDRESS shared-address flow):
//   HD_XPUB_BTC    — m/84'/0'/0'  (Bitcoin)
//   HD_XPUB_LTC    — m/84'/2'/0'  (Litecoin)
//   HD_XPUB_EVM    — m/44'/60'/0' (Ethereum path — also used for BNB + MATIC,
//                    matching Trust Wallet which derives all EVM chains
//                    from the Ethereum account)
//   HD_XPUB_TRON   — m/44'/195'/0' (TRON / USDT-TRC20)
//
// Deposit index counters are per xpub GROUP so ETH/BNB/MATIC share one
// address space (they'd derive identical addresses anyway).

const LTC_NETWORK = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x0488b21e, private: 0x0488ade4 },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

// chain → { xpubEnv, kind }
const CHAIN_CONFIG = {
  BTC:        { xpubEnv: 'HD_XPUB_BTC',  kind: 'bitcoin' },
  LTC:        { xpubEnv: 'HD_XPUB_LTC',  kind: 'litecoin' },
  ETH:        { xpubEnv: 'HD_XPUB_EVM',  kind: 'evm', group: 'evm' },
  BNB:        { xpubEnv: 'HD_XPUB_EVM',  kind: 'evm', group: 'evm' },
  MATIC:      { xpubEnv: 'HD_XPUB_EVM',  kind: 'evm', group: 'evm' },
  USDT_TRC20: { xpubEnv: 'HD_XPUB_TRON', kind: 'tron' },
};

const _walletCache = new Map(); // xpub -> HDNodeWallet

function getXpub(chain) {
  const cfg = CHAIN_CONFIG[chain];
  if (!cfg) return null;
  const xpub = process.env[cfg.xpubEnv];
  return xpub && xpub.startsWith('xpub') ? xpub : null;
}

function isHDEnabled(chain) {
  return !!getXpub(chain);
}

// xpub group for index allocation — EVM chains share one counter.
function groupFor(chain) {
  return CHAIN_CONFIG[chain]?.group || chain;
}

function getWallet(chain) {
  const xpub = getXpub(chain);
  if (!xpub) return null;
  if (!_walletCache.has(xpub)) {
    _walletCache.set(xpub, HDNodeWallet.fromExtendedKey(xpub));
  }
  return _walletCache.get(xpub);
}

// ── secp256k1 point decompression ────────────────────────────────────────────
// Compressed pubkey (33B: 0x02|0x03 || x) → uncompressed (64B: x || y).
// Needed for TRON addresses which hash the uncompressed pubkey.
const SECP_P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
const SECP_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const SECP_GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n;
const SECP_GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n;

function mod(a, m) { const r = a % m; return r >= 0n ? r : r + m; }
function modPow(base, exp, m) {
  let result = 1n, b = mod(base, m), e = exp;
  while (e > 0n) { if (e & 1n) result = (result * b) % m; b = (b * b) % m; e >>= 1n; }
  return result;
}

// Decompress a 33-byte compressed pubkey to 64-byte uncompressed (x||y).
function decompressPubkey(compressed) {
  if (compressed.length !== 33) throw new Error('Expected 33-byte compressed pubkey');
  const prefix = compressed[0];
  if (prefix !== 0x02 && prefix !== 0x03) throw new Error('Bad pubkey prefix');
  const x = BigInt('0x' + compressed.subarray(1).toString('hex'));
  // y² = x³ + 7 (mod p)
  const y2 = mod(modPow(x, 3n, SECP_P) + 7n, SECP_P);
  // p ≡ 3 (mod 4) for secp256k1 → y = y2^((p+1)/4)
  let y = modPow(y2, (SECP_P + 1n) / 4n, SECP_P);
  // Verify and fix parity
  if (modPow(y, 2n, SECP_P) !== y2) throw new Error('Invalid curve point');
  const odd = (y & 1n) === 1n;
  if ((prefix === 0x03) !== odd) y = mod(-y, SECP_P);
  const xBuf = Buffer.from(x.toString(16).padStart(64, '0'), 'hex');
  const yBuf = Buffer.from(y.toString(16).padStart(64, '0'), 'hex');
  return Buffer.concat([xBuf, yBuf]);
}

// Derive the receive address at <account>/0/<index>.
// Public derivation only — no private key material exists here.
function deriveAddress(chain, index) {
  const cfg = CHAIN_CONFIG[chain];
  const wallet = getWallet(chain);
  if (!cfg || !wallet) throw new Error(`HD not configured for ${chain}`);

  const child = wallet.deriveChild(0).deriveChild(index);
  const compressedPub = Buffer.from(child.publicKey.slice(2), 'hex'); // 33 bytes

  if (cfg.kind === 'evm') {
    return child.address; // 0x… checksummed
  }

  if (cfg.kind === 'bitcoin' || cfg.kind === 'litecoin') {
    const network = cfg.kind === 'litecoin' ? LTC_NETWORK : bitcoin.networks.bitcoin;
    const { address } = bitcoin.payments.p2wpkh({ pubkey: compressedPub, network });
    return address;
  }

  if (cfg.kind === 'tron') {
    // TRON: keccak(uncompressed pubkey) → last 20 bytes → 0x41 prefix → base58check
    const uncompressed = decompressPubkey(compressedPub);
    const hash = keccak_256(uncompressed);
    const addrBytes = Buffer.concat([Buffer.from([0x41]), Buffer.from(hash.slice(12))]);
    return bs58check.encode(addrBytes);
  }

  throw new Error(`Unknown HD kind: ${cfg.kind}`);
}

module.exports = { isHDEnabled, deriveAddress, groupFor, CHAIN_CONFIG };
