import { describe, it, expect } from 'vitest';
import { ConfigError, DEV_AUTH_SECRET, DEV_CRON_SECRET, parseConfig } from '@/lib/config';

const STRONG_AUTH = 'q7N2vXk9LmP4sT8wZ1bC6dF3gH5jK0rY2uE4iO7aS9';
const STRONG_CRON = 'b1f4c8e2a9d7f6e3c5b0a8d2';

function prodEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'production',
    AUTH_SECRET: STRONG_AUTH,
    CRON_SECRET: STRONG_CRON,
    DEMO_MODE: 'false',
    GOOGLE_SPREADSHEET_ID: 'sheet-123',
    EMAIL_PROVIDER: 'resend',
    UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
    UPSTASH_REDIS_REST_TOKEN: 'token',
    ...overrides,
  };
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;
}

function problemsFor(env: NodeJS.ProcessEnv): string[] {
  try {
    parseConfig(env);
    return [];
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
}

describe('Fail-closed production configuration (SEC-01/SEC-07)', () => {
  it('accepts a complete, strong production configuration', () => {
    const cfg = parseConfig(prodEnv());
    expect(cfg.DEMO_MODE).toBe(false);
    expect(cfg.IS_PRODUCTION_RUNTIME).toBe(true);
    expect(cfg.UPSTASH_URL).toBe('https://example.upstash.io');
  });

  it('refuses missing or publicly known secrets', () => {
    expect(problemsFor(prodEnv({ AUTH_SECRET: undefined })).join()).toMatch(/AUTH_SECRET is missing/);
    expect(problemsFor(prodEnv({ AUTH_SECRET: DEV_AUTH_SECRET })).join()).toMatch(/AUTH_SECRET/);
    expect(problemsFor(prodEnv({ AUTH_SECRET: 'short-secret' })).join()).toMatch(/AUTH_SECRET/);
    expect(problemsFor(prodEnv({ CRON_SECRET: DEV_CRON_SECRET })).join()).toMatch(/CRON_SECRET/);
    expect(problemsFor(prodEnv({ CRON_SECRET: undefined })).join()).toMatch(/CRON_SECRET is missing/);
  });

  it('never auto-enables demo mode in production', () => {
    const problems = problemsFor(prodEnv({ DEMO_MODE: undefined, GOOGLE_SPREADSHEET_ID: undefined }));
    expect(problems.join()).toMatch(/DEMO_MODE must be set explicitly/);
  });

  it('requires ALLOW_PUBLIC_DEMO for an intentional public demo', () => {
    expect(problemsFor(prodEnv({ DEMO_MODE: 'true' })).join()).toMatch(/ALLOW_PUBLIC_DEMO/);
    expect(problemsFor(prodEnv({ DEMO_MODE: 'true', ALLOW_PUBLIC_DEMO: 'true' }))).toEqual([]);
  });

  it('refuses console email and missing rate-limit store for real data', () => {
    expect(problemsFor(prodEnv({ EMAIL_PROVIDER: 'console' })).join()).toMatch(/EMAIL_PROVIDER=console/);
    const noStore = problemsFor(prodEnv({ UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined }));
    expect(noStore.join()).toMatch(/rate-limit store/);
    expect(
      problemsFor(
        prodEnv({ UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined, RATE_LIMIT_STORE: 'memory' })
      )
    ).toEqual([]);
    // Vercel KV / Upstash Marketplace variable names also work
    expect(
      problemsFor(
        prodEnv({
          UPSTASH_REDIS_REST_URL: undefined,
          UPSTASH_REDIS_REST_TOKEN: undefined,
          KV_REST_API_URL: 'https://kv.example',
          KV_REST_API_TOKEN: 't',
        })
      )
    ).toEqual([]);
  });

  it('refuses RATE_LIMITS_DISABLED in production', () => {
    expect(problemsFor(prodEnv({ RATE_LIMITS_DISABLED: 'true' })).join()).toMatch(/RATE_LIMITS_DISABLED/);
  });

  it('validates optional PalGate Linked-Device env vars strictly in production', () => {
    // Unset / empty strings are valid (PalGate sync simply stays disabled)
    expect(
      problemsFor(
        prodEnv({
          PALGATE_PHONE: '',
          PALGATE_SESSION_TOKEN: '',
          PALGATE_API_BASE_URL: '',
        })
      )
    ).toEqual([]);

    // Complete valid pair is accepted
    expect(
      problemsFor(
        prodEnv({
          PALGATE_PHONE: '972501111111',
          PALGATE_SESSION_TOKEN: '000102030405060708090a0b0c0d0e0f',
          PALGATE_TOKEN_TYPE: '2',
        })
      )
    ).toEqual([]);

    // Partial configuration or malformed hex is rejected
    expect(problemsFor(prodEnv({ PALGATE_PHONE: '972501111111' })).join()).toMatch(
      /PALGATE_PHONE and PALGATE_SESSION_TOKEN/
    );
    expect(
      problemsFor(
        prodEnv({
          PALGATE_PHONE: '972501111111',
          PALGATE_SESSION_TOKEN: 'not-32-hex',
        })
      ).join()
    ).toMatch(/32-character hexadecimal/);

    // Production SSRF guard: PALGATE_API_BASE_URL override forbidden in production
    expect(
      problemsFor(
        prodEnv({
          PALGATE_API_BASE_URL: 'http://127.0.0.1:9999/v1/bt',
        })
      ).join()
    ).toMatch(/PALGATE_API_BASE_URL/);
  });

  it('keeps local development frictionless (dev fallbacks, auto demo) and skips checks during build/export', () => {
    const dev = parseConfig({ NODE_ENV: 'development' } as NodeJS.ProcessEnv);
    expect(dev.DEMO_MODE).toBe(true);
    expect(dev.AUTH_SECRET).toBe(DEV_AUTH_SECRET);
    expect(() =>
      parseConfig({ NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' } as NodeJS.ProcessEnv)
    ).not.toThrow();
    expect(() => parseConfig({ NODE_ENV: 'production', GITHUB_PAGES: 'true' } as NodeJS.ProcessEnv)).not.toThrow();
  });
});
