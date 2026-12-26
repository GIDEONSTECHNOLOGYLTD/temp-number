const { depositBonus, BONUS_TIERS } = require('../utils/pricing');

describe('depositBonus', () => {
  test('matches advertised preset tiers', () => {
    expect(depositBonus(5)).toBe(0.5);
    expect(depositBonus(10)).toBe(1);
    expect(depositBonus(25)).toBe(3);
    expect(depositBonus(50)).toBe(7.5);
    expect(depositBonus(100)).toBe(20);
  });

  test('custom amounts get 10%', () => {
    expect(depositBonus(30)).toBe(3);
    expect(depositBonus(7)).toBe(0.7);
    expect(depositBonus(200)).toBe(20);
  });

  test('invalid amounts get no bonus', () => {
    expect(depositBonus(0)).toBe(0);
    expect(depositBonus(-5)).toBe(0);
    expect(depositBonus(NaN)).toBe(0);
    expect(depositBonus('abc')).toBe(0);
  });

  test('tier table stays in sync with funds page expectations', () => {
    expect(BONUS_TIERS[5]).toBe(0.5);
    expect(BONUS_TIERS[100]).toBe(20);
  });
});
