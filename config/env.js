// Environment validation — fail fast on dangerous misconfiguration instead of
// silently running with insecure defaults.

const REQUIRED_IN_PRODUCTION = ['JWT_SECRET', 'MONGODB_URI'];

// Values that are obviously placeholders — never acceptable in production
const PLACEHOLDER_PATTERNS = [/your[-_]/i, /change[-_]?me/i, /^<.*>$/];

function isPlaceholder(value) {
  return PLACEHOLDER_PATTERNS.some(p => p.test(value));
}

function validateEnv(env = process.env) {
  const problems = [];
  const warnings = [];
  const isProd = env.NODE_ENV === 'production';

  for (const key of REQUIRED_IN_PRODUCTION) {
    const value = env[key];
    if (!value) {
      // Required in production; a warning in development where localhost
      // defaults are acceptable.
      (isProd ? problems : warnings).push(`${key} is not set`);
    } else if (isProd && isPlaceholder(value)) {
      problems.push(`${key} still has a placeholder value`);
    }
  }

  // JWT fallback in routes/auth.js is a public constant — refuse to boot
  // in production without an explicit secret.
  if (isProd && env.JWT_SECRET && isPlaceholder(env.JWT_SECRET)) {
    problems.push('JWT_SECRET must be a real random secret in production');
  }

  if (problems.length) {
    throw new Error(`Environment validation failed:\n  - ${problems.join('\n  - ')}`);
  }

  // Non-fatal warnings for optional integrations
  if (!env.FIVESIM_API_KEY || isPlaceholder(env.FIVESIM_API_KEY)) {
    warnings.push('FIVESIM_API_KEY not set — activations will run in simulation mode');
  }
  if (!env.PAYSTACK_SECRET_KEY || isPlaceholder(env.PAYSTACK_SECRET_KEY)) {
    warnings.push('PAYSTACK_SECRET_KEY not set — card deposits disabled');
  }
  if (!env.APP_URL || env.APP_URL.includes('localhost')) {
    warnings.push('APP_URL missing or localhost — payment callbacks, emails and Telegram links will break');
  }

  return { warnings };
}

module.exports = { validateEnv };
