// Payment URI builders — turn a deposit into a one-tap "Open in wallet"
// deep link. Standard URI schemes per chain (BIP-21 for BTC/LTC,
// EIP-681 for EVM, TRON for USDT-TRC20).

function buildPaymentUri(chain, address, cryptoAmountStr) {
  const amount = encodeURIComponent(cryptoAmountStr);
  switch (chain) {
    case 'BTC':
      return `bitcoin:${address}?amount=${amount}`;
    case 'LTC':
      return `litecoin:${address}?amount=${amount}`;
    case 'ETH':
      return `ethereum:${address}?value=${amount}`;
    case 'BNB':
      return `bnb:${address}?value=${amount}`;
    case 'MATIC':
      return `polygon:${address}?value=${amount}`;
    case 'USDT_TRC20':
      // USDT on TRON — value is the USDT amount (6 decimals already applied)
      return `tron:${address}?amount=${amount}`;
    default:
      return null;
  }
}

module.exports = { buildPaymentUri };
