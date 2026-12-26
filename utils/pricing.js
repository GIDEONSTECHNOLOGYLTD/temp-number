// Deposit promo bonus — must match the tiers advertised on /app/funds
// (bonusRates in funds.html). Computed server-side only; never trust
// client-supplied bonus values.
const BONUS_TIERS = { 5: 0.5, 10: 1, 25: 3, 50: 7.5, 100: 20 };

function depositBonus(amountUSD) {
  const amount = parseFloat(amountUSD);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (BONUS_TIERS[amount] != null) return BONUS_TIERS[amount];
  return parseFloat((amount * 0.10).toFixed(2)); // custom amounts: 10%
}

module.exports = { depositBonus, BONUS_TIERS };
