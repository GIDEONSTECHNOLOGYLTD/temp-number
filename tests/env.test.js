const { validateEnv } = require('../config/env');

describe('validateEnv', () => {
  test('production fails without JWT_SECRET', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
  });

  test('production fails without MONGODB_URI', () => {
    expect(() => validateEnv({ NODE_ENV: 'production', JWT_SECRET: 'real-secret-32chars-minimum!!' }))
      .toThrow(/MONGODB_URI/);
  });

  test('production fails on placeholder JWT_SECRET', () => {
    expect(() => validateEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'your-secret-key-change-in-production',
      MONGODB_URI: 'mongodb+srv://real.cluster.mongodb.net/db'
    })).toThrow(/JWT_SECRET/);
  });

  test('production passes with real values and returns warnings', () => {
    const { warnings } = validateEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-real-random-secret-key-0123456789abcdef',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/db',
      APP_URL: 'https://app.example.com'
    });
    expect(warnings.length).toBeGreaterThan(0); // missing optional integrations warn, not throw
  });

  test('development is lenient', () => {
    const { warnings } = validateEnv({ NODE_ENV: 'development' });
    expect(Array.isArray(warnings)).toBe(true);
  });
});
