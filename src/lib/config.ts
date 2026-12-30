import { z } from 'zod';

/**
 * Development-only fallback secrets. They are public (committed to the repo), so they are
 * ONLY used outside production. In production the app refuses to start without real values
 * (see `assertProductionSafety`). Security review: SEC-01.
 */
export const DEV_AUTH_SECRET = 'dev-only-secret-replace-with-32-plus-char-random-string';
export const DEV_CRON_SECRET = 'dev-cron-secret-replace-in-production';

const KNOWN_WEAK_SECRET_MARKERS = ['dev-only', 'replace', 'changeme', 'change-me', 'example', 'secret123'];

const envSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  AUTH_SECRET: z.string().optional().default(''),
  CRON_SECRET: z.string().optional().default(''),
  /** Raw DEMO_MODE value ('true' | 'false' | unset). Resolved into `DEMO_MODE` below. */
  DEMO_MODE: z.string().optional(),
  /** Must be 'true' to intentionally run a public demo (DEMO_MODE=true) in production. */
  ALLOW_PUBLIC_DEMO: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  GOOGLE_SERVICE_ACCOUNT_EMAIL: z.string().optional().default(''),
  GOOGLE_PRIVATE_KEY: z.string().optional().default(''),
  GOOGLE_SPREADSHEET_ID: z.string().optional().default(''),
  GOOGLE_DRIVE_PHOTOS_FOLDER_ID: z.string().optional().default(''),
  NUKI_API_TOKEN: z.string().optional().default(''),
  NUKI_SMARTLOCK_ID: z.string().optional().default(''),
  // Optional PalGate Linked-Device App API credentials (server-only; never required)
  PALGATE_PHONE: z.string().optional().default(''),
  PALGATE_SESSION_TOKEN: z.string().optional().default(''),
  PALGATE_TOKEN_TYPE: z.string().optional().default('2'),
  PALGATE_API_BASE_URL: z.string().optional().default(''),
  EMAIL_PROVIDER: z.enum(['console', 'resend', 'smtp']).default('console'),
  EMAIL_FROM: z.string().default('Club Room <clubroom@localhost>'),
  RESEND_API_KEY: z.string().optional().default(''),
  SMTP_HOST: z.string().optional().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().default(465),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  WHATSAPP_PROVIDER: z.enum(['disabled', 'meta_cloud', 'webhook']).default('disabled'),
  WHATSAPP_WEBHOOK_URL: z.string().optional().default(''),
  WHATSAPP_WEBHOOK_TOKEN: z.string().optional().default(''),
  META_WHATSAPP_TOKEN: z.string().optional().default(''),
  META_WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),

  // --- Abuse protection / rate limiting (security review SEC-03/05/06/10/11/12) ---
  /** Upstash Redis REST endpoint (also accepts the Vercel KV / Upstash Marketplace names). */
  UPSTASH_REDIS_REST_URL: z.string().optional().default(''),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional().default(''),
  KV_REST_API_URL: z.string().optional().default(''),
  KV_REST_API_TOKEN: z.string().optional().default(''),
  /**
   * 'auto' (default): Upstash when configured, otherwise in-memory.
   * 'memory': explicitly accept per-instance in-memory counters (single server / self-hosted).
   */
  RATE_LIMIT_STORE: z.enum(['auto', 'memory', 'upstash']).default('auto'),
  /** Development/E2E only: disable all rate limits. Refused in production. */
  RATE_LIMITS_DISABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  /** Global circuit breaker for login-code emails per UTC day (keep below the email provider's free tier). */
  OTP_DAILY_GLOBAL_LIMIT: z.coerce.number().int().min(1).default(80),
});

type ParsedEnv = z.infer<typeof envSchema>;

export interface AppConfig extends Omit<ParsedEnv, 'DEMO_MODE'> {
  DEMO_MODE: boolean;
  /** Resolved Upstash credentials ('' when not configured). */
  UPSTASH_URL: string;
  UPSTASH_TOKEN: string;
  /** True when running as a deployed production server (not `next build`, not GitHub Pages export). */
  IS_PRODUCTION_RUNTIME: boolean;
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `Refusing to start: insecure production configuration.\n - ${problems.join('\n - ')}\n` +
        'See docs/DEPLOYMENT.md (Environment variables) and docs/SECURITY_REVIEW.md.'
    );
    this.name = 'ConfigError';
  }
}

function isProductionRuntime(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === 'production' &&
    env.GITHUB_PAGES !== 'true' &&
    env.NEXT_PHASE !== 'phase-production-build'
  );
}

function looksWeak(secret: string): boolean {
  const lower = secret.toLowerCase();
  return (
    secret === DEV_AUTH_SECRET ||
    secret === DEV_CRON_SECRET ||
    KNOWN_WEAK_SECRET_MARKERS.some((m) => lower.includes(m))
  );
}

/**
 * Collects every production misconfiguration that would silently weaken security.
 * Exported for unit tests.
 */
export function findProductionConfigProblems(cfg: AppConfig, rawDemoMode: string | undefined): string[] {
  const problems: string[] = [];

  if (!cfg.AUTH_SECRET) {
    problems.push('AUTH_SECRET is missing. Generate one with: openssl rand -base64 32');
  } else if (cfg.AUTH_SECRET.length < 32 || looksWeak(cfg.AUTH_SECRET)) {
    problems.push('AUTH_SECRET is too short or a known placeholder. Use 32+ random characters.');
  }

  if (!cfg.CRON_SECRET) {
    problems.push('CRON_SECRET is missing. Generate one with: openssl rand -hex 24');
  } else if (cfg.CRON_SECRET.length < 24 || looksWeak(cfg.CRON_SECRET)) {
    problems.push('CRON_SECRET is too short or a known placeholder. Use 24+ random characters.');
  }

  if (rawDemoMode !== 'true' && rawDemoMode !== 'false') {
    problems.push('DEMO_MODE must be set explicitly to "false" (real data) or "true" (public demo).');
  }

  if (cfg.DEMO_MODE && !cfg.ALLOW_PUBLIC_DEMO) {
    problems.push(
      'DEMO_MODE=true in production exposes sign-in codes in API responses. Set ALLOW_PUBLIC_DEMO=true only for an intentional public demo with fictional data.'
    );
  }

  if (!cfg.DEMO_MODE) {
    if (!cfg.GOOGLE_SPREADSHEET_ID) problems.push('GOOGLE_SPREADSHEET_ID is required when DEMO_MODE=false.');
    if (cfg.EMAIL_PROVIDER === 'console') {
      problems.push('EMAIL_PROVIDER=console would only log sign-in codes and door PINs. Use "resend" or "smtp".');
    }
    if (cfg.RATE_LIMIT_STORE !== 'memory' && !(cfg.UPSTASH_URL && cfg.UPSTASH_TOKEN)) {
      problems.push(
        'No shared rate-limit store: set UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN (free Upstash / Vercel KV), or set RATE_LIMIT_STORE=memory to accept per-instance limits.'
      );
    }
  }

  if (cfg.RATE_LIMIT_STORE === 'upstash' && !(cfg.UPSTASH_URL && cfg.UPSTASH_TOKEN)) {
    problems.push('RATE_LIMIT_STORE=upstash but UPSTASH_REDIS_REST_URL/TOKEN are not set.');
  }

  if (cfg.RATE_LIMITS_DISABLED) {
    problems.push('RATE_LIMITS_DISABLED=true is only allowed in development/E2E.');
  }

  const hasPgPhone = Boolean(cfg.PALGATE_PHONE.trim());
  const hasPgToken = Boolean(cfg.PALGATE_SESSION_TOKEN.trim());
  if (hasPgPhone !== hasPgToken) {
    problems.push(
      'Partial PalGate config: set both PALGATE_PHONE and PALGATE_SESSION_TOKEN, or leave both empty.'
    );
  }
  if (hasPgPhone && !/^\+?\d{8,15}$/.test(cfg.PALGATE_PHONE.trim())) {
    problems.push('PALGATE_PHONE must contain 8-15 digits (e.g. 972501234567).');
  }
  if (hasPgToken && !/^[0-9a-fA-F]{32}$/.test(cfg.PALGATE_SESSION_TOKEN.trim())) {
    problems.push('PALGATE_SESSION_TOKEN must be a 32-character hexadecimal string.');
  }
  if (hasPgToken && !['0', '1', '2', ''].includes(cfg.PALGATE_TOKEN_TYPE.trim())) {
    problems.push('PALGATE_TOKEN_TYPE must be 0, 1, or 2.');
  }
  if (cfg.PALGATE_API_BASE_URL.trim()) {
    problems.push('PALGATE_API_BASE_URL override is not allowed in production.');
  }

  return problems;
}

export function parseConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const production = isProductionRuntime(env);
  const rawDemo = parsed.DEMO_MODE;

  const demoMode =
    rawDemo === 'true'
      ? true
      : rawDemo === 'false'
        ? false
        : // Convenience for local development only: no spreadsheet -> sandbox demo.
          // Production never auto-enables demo mode (it fails the safety check instead).
          !production && !parsed.GOOGLE_SPREADSHEET_ID;

  const cfg: AppConfig = {
    ...parsed,
    DEMO_MODE: demoMode,
    AUTH_SECRET: parsed.AUTH_SECRET || (production ? '' : DEV_AUTH_SECRET),
    CRON_SECRET: parsed.CRON_SECRET || (production ? '' : DEV_CRON_SECRET),
    UPSTASH_URL: parsed.UPSTASH_REDIS_REST_URL || parsed.KV_REST_API_URL,
    UPSTASH_TOKEN: parsed.UPSTASH_REDIS_REST_TOKEN || parsed.KV_REST_API_TOKEN,
    IS_PRODUCTION_RUNTIME: production,
  };

  if (production) {
    const problems = findProductionConfigProblems(cfg, rawDemo);
    if (problems.length > 0) throw new ConfigError(problems);
  }

  return cfg;
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;
  cachedConfig = parseConfig(process.env);
  return cachedConfig;
}

export function resetConfigCache(): void {
  cachedConfig = null;
}
