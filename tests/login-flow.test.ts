import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';

vi.mock('@/lib/notifications/router', () => ({
  sendLoginOtpNotification: vi.fn(async () => {}),
  sendAdminAlertNotification: vi.fn(async () => {}),
}));

import { requestLoginCode, verifyLoginCode } from '@/lib/auth/login-flow';
import { createOtpChallenge } from '@/lib/auth/otp';
import { resetConfigCache } from '@/lib/config';
import { setRepositoryForTests } from '@/lib/sheets/repository';
import { MemoryRateLimitStore, setRateLimitStoreForTests } from '@/lib/security/rate-limit';
import { sendAdminAlertNotification, sendLoginOtpNotification } from '@/lib/notifications/router';
import { InMemoryRepo } from './helpers/in-memory-repo';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Production-like (non-demo) behaviour so responses are enumeration-safe. */
const ENV_OVERRIDES: Record<string, string> = {
  DEMO_MODE: 'false',
  OTP_DAILY_GLOBAL_LIMIT: '1000',
};
const saved: Record<string, string | undefined> = {};

function definedKeys(body: Record<string, unknown>): string[] {
  return Object.keys(body)
    .filter((k) => body[k] !== undefined)
    .sort();
}

describe('Login flow abuse protection (SEC-03/05/06/15)', () => {
  let clock: number;
  let store: MemoryRateLimitStore;
  let repo: InMemoryRepo;

  beforeAll(() => {
    for (const [k, v] of Object.entries(ENV_OVERRIDES)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    resetConfigCache();
  });

  afterAll(() => {
    for (const k of Object.keys(ENV_OVERRIDES)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetConfigCache();
    setRateLimitStoreForTests(null);
  });

  beforeEach(() => {
    clock = Date.now();
    store = new MemoryRateLimitStore(() => clock);
    setRateLimitStoreForTests(store);
    repo = new InMemoryRepo();
    setRepositoryForTests(repo);
    vi.mocked(sendLoginOtpNotification).mockClear();
    vi.mocked(sendAdminAlertNotification).mockClear();
  });

  const request = (identifier: string, ip = '203.0.113.7') =>
    requestLoginCode({ identifier, ip, now: clock }, { store, repo });

  it('answers registered and unknown identifiers identically (no enumeration) and only emails residents', async () => {
    const known = await request('dana@test.house');
    const unknown = await request('stranger@example.com');
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(definedKeys(known.body)).toEqual(definedKeys(unknown.body));
    expect(known.body).not.toHaveProperty('maskedDestination');

    await known.deliver?.();
    await unknown.deliver?.();
    expect(sendLoginOtpNotification).toHaveBeenCalledTimes(1);
  });

  it('sends at most one code per identifier per minute — for unknown identifiers too', async () => {
    for (const id of ['dana@test.house', '+972509999999']) {
      expect((await request(id)).status).toBe(200);
      const second = await request(id);
      expect(second.status).toBe(429);
      expect(second.body.retryAfterSeconds).toBeGreaterThan(0);
    }
    clock += 61_000;
    expect((await request('dana@test.house')).status).toBe(200);
  });

  it('caps codes per identifier at 5 per hour and 10 per day', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await request('dana@test.house', `198.51.100.${i}`)).status).toBe(200);
      clock += 61_000;
    }
    expect((await request('dana@test.house', '198.51.100.99')).status).toBe(429);

    clock += HOUR;
    for (let i = 0; i < 5; i++) {
      expect((await request('dana@test.house', `198.51.101.${i}`)).status).toBe(200);
      clock += 61_000;
    }
    clock += HOUR;
    // 11th code of the day is refused even though the hourly window reset
    expect((await request('dana@test.house', '198.51.102.1')).status).toBe(429);
  });

  it('limits one IP from sweeping many phone numbers', async () => {
    let lastStatus = 0;
    for (let i = 0; i < 21; i++) {
      lastStatus = (await request(`+97250000${String(i).padStart(4, '0')}`, '192.0.2.50')).status;
    }
    expect(lastStatus).toBe(429);
  });

  it('global daily circuit breaker stops emailing (but keeps the generic response) and alerts admins once', async () => {
    process.env.OTP_DAILY_GLOBAL_LIMIT = '2';
    resetConfigCache();
    try {
      const results = [];
      for (let i = 0; i < 4; i++) {
        const r = await request(i % 2 === 0 ? 'dana@test.house' : 'admin@test.house', `192.0.2.${i}`);
        expect(r.status).toBe(200);
        await r.deliver?.();
        results.push(r);
        clock += 61_000;
      }
      expect(sendLoginOtpNotification).toHaveBeenCalledTimes(2);
      expect(sendAdminAlertNotification).toHaveBeenCalledTimes(1);
    } finally {
      process.env.OTP_DAILY_GLOBAL_LIMIT = '1000';
      resetConfigCache();
    }
  });

  describe('verification', () => {
    async function issue(identifier = 'dana@test.house') {
      const r = await request(identifier);
      expect(r.status).toBe(200);
      const deliverCalls = vi.mocked(sendLoginOtpNotification).mock.calls.length;
      await r.deliver?.();
      const call = vi.mocked(sendLoginOtpNotification).mock.calls[deliverCalls];
      return { token: String(r.body.challengeToken), code: String(call?.[1] ?? '') };
    }
    const verify = (challengeToken: string, code: string, ip = '203.0.113.7') =>
      verifyLoginCode({ challengeToken, code, ip, now: clock }, { store, repo });

    it('a code works exactly once (no replay)', async () => {
      const { token, code } = await issue();
      expect((await verify(token, code)).ok).toBe(true);
      const replay = await verify(token, code);
      expect(replay.ok).toBe(false);
      if (!replay.ok) expect(replay.status).toBe(401);
    });

    it('allows only 5 guesses per code — the 6th is refused even if correct', async () => {
      const { token, code } = await issue();
      for (let i = 0; i < 5; i++) {
        const wrong = String((Number(code) + 1 + i) % 900000 + 100000);
        expect((await verify(token, wrong)).ok).toBe(false);
      }
      const sixth = await verify(token, code);
      expect(sixth.ok).toBe(false);
      if (!sixth.ok) expect(sixth.status).toBe(429);
    });

    it('a newer code invalidates the older one', async () => {
      const first = await issue();
      clock += 61_000;
      const second = await issue();
      const old = await verify(first.token, first.code);
      expect(old.ok).toBe(false);
      if (!old.ok) expect(old.reason).toBe('superseded');
      expect((await verify(second.token, second.code)).ok).toBe(true);
    });

    it('locks verification for 15 minutes after 10 wrong codes', async () => {
      for (let round = 0; round < 2; round++) {
        const { token } = await issue();
        for (let i = 0; i < 5; i++) await verify(token, '000000', `10.0.${round}.${i}`);
        clock += 61_000;
      }
      const { token, code } = await issue();
      const locked = await verify(token, code, '10.9.9.9');
      expect(locked.ok).toBe(false);
      if (!locked.ok) expect(locked.reason).toBe('locked');

      clock += 16 * MIN;
      const fresh = await issue();
      expect((await verify(fresh.token, fresh.code, '10.9.9.9')).ok).toBe(true);
    });

    it('decoy challenges for unknown identifiers can never log in', async () => {
      const r = await request('stranger@example.com');
      const res = await verify(String(r.body.challengeToken), '123456');
      expect(res.ok).toBe(false);
    });

    it('forged tokens are rejected without creating per-token state (memory DoS)', async () => {
      const before = store.size;
      for (let i = 0; i < 200; i++) {
        const forged = createOtpChallenge('RES-001', `attacker-secret-${i}-padding-padding-padding`);
        await verify(forged.challengeToken, '123456', '172.16.0.1');
      }
      // Only the single per-IP failure counter is added
      expect(store.size - before).toBeLessThanOrEqual(1);
      const blocked = await verify('a.b', '123456', '172.16.0.1');
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.status).toBe(429);
    });
  });
});
