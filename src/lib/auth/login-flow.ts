import { getConfig } from '@/lib/config';
import {
  DECOY_RESIDENT_ID,
  OTP_TTL_MS,
  createOtpChallenge,
  decodeOtpChallenge,
  normalizeIdentifier,
  otpCodeMatches,
  type OtpFailureReason,
} from '@/lib/auth/otp';
import { getRepository } from '@/lib/sheets/repository';
import type { DataRepository } from '@/lib/sheets/types';
import { formatText, mergeTexts } from '@/lib/i18n/texts';
import { sendAdminAlertNotification, sendLoginOtpNotification } from '@/lib/notifications/router';
import {
  LIMITS,
  consume,
  getRateLimitStore,
  hashKey,
  rateLimitsDisabled,
  type RateLimitStore,
} from '@/lib/security/rate-limit';
import type { Resident } from '@/lib/types';

/**
 * Stateful login flow on top of the stateless OTP challenge:
 *  - request: per-IP, per-identifier, per-resident and global limits; identical responses for
 *    registered and unknown identifiers; the email is sent after the response (no timing oracle).
 *  - verify: per-challenge attempt limit, single-use challenges, only the newest challenge per
 *    resident is valid, lockout after repeated failures, per-IP failure budget.
 *
 * Security review: SEC-03, SEC-05, SEC-06, SEC-15.
 */

export interface FlowDeps {
  store?: RateLimitStore;
  repo?: DataRepository;
}

export interface RequestCodeResult {
  status: number;
  body: Record<string, unknown>;
  /** Work to run after the HTTP response has been sent (route wraps it in `after()`). */
  deliver?: () => Promise<void>;
}

const RESEND_AFTER_SECONDS = Math.round(LIMITS.otpIdentifierCooldown.windowMs / 1000);

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function genericSuccess(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    challengeToken: createOtpChallenge(DECOY_RESIDENT_ID).challengeToken,
    channel: 'email',
    resendAfterSeconds: RESEND_AFTER_SECONDS,
    ...extra,
  };
}

export async function requestLoginCode(
  input: { identifier: string; ip: string; now?: number },
  deps: FlowDeps = {}
): Promise<RequestCodeResult> {
  const store = deps.store ?? getRateLimitStore();
  const repo = deps.repo ?? getRepository();
  const now = input.now ?? Date.now();
  const cfg = getConfig();
  const texts = mergeTexts(await repo.getTexts().catch(() => ({})));

  const normalized = normalizeIdentifier(input.identifier);
  const ipKey = hashKey(input.ip || 'unknown');
  const idKey = hashKey(`${normalized.kind}:${normalized.value}`);

  // 1. Per-IP budget (stops one client from sweeping many numbers or bombing many residents)
  for (const [suffix, rule] of [
    ['h', LIMITS.otpIpHour],
    ['d', LIMITS.otpIpDay],
  ] as const) {
    const r = await consume(`otp:ip:${suffix}:${ipKey}`, rule, store);
    if (!r.allowed) {
      return {
        status: 429,
        body: { error: formatText(texts, 'login.tooManyCodes'), retryAfterSeconds: r.retryAfterSeconds },
      };
    }
  }

  // 2. Per typed identifier — applied to registered AND unknown identifiers alike so the
  //    response never reveals whether a phone/email belongs to a resident.
  const cooldown = await consume(`otp:id:cd:${idKey}`, LIMITS.otpIdentifierCooldown, store);
  if (!cooldown.allowed) {
    return {
      status: 429,
      body: {
        error: formatText(texts, 'login.cooldown', { seconds: cooldown.retryAfterSeconds }),
        retryAfterSeconds: cooldown.retryAfterSeconds,
      },
    };
  }
  for (const [suffix, rule] of [
    ['h', LIMITS.otpIdentifierHour],
    ['d', LIMITS.otpIdentifierDay],
  ] as const) {
    const r = await consume(`otp:id:${suffix}:${idKey}`, rule, store);
    if (!r.allowed) {
      return {
        status: 429,
        body: { error: formatText(texts, 'login.tooManyCodes'), retryAfterSeconds: r.retryAfterSeconds },
      };
    }
  }

  const [resident, settings] = await Promise.all([
    repo.findResidentByIdentifier(input.identifier),
    repo.getSettings(),
  ]);

  if (!resident || resident.status !== 'active') {
    if (cfg.DEMO_MODE && !cfg.IS_PRODUCTION_RUNTIME) {
      // Local sandbox convenience only (fictional directory) — never in production.
      return {
        status: 404,
        body: {
          error:
            'Resident not found in demo directory. Try admin@oakwood.house, dana@oakwood.house, or +972502222222.',
        },
      };
    }
    return { status: 200, body: genericSuccess() };
  }

  // 3. Per resident (email + phone combined)
  const perResident = await consume(`otp:res:d:${resident.resident_id}`, LIMITS.otpResidentDay, store);
  if (!perResident.allowed) {
    return {
      status: 429,
      body: { error: formatText(texts, 'login.tooManyCodes'), retryAfterSeconds: perResident.retryAfterSeconds },
    };
  }

  // 4. Global circuit breaker: protects the email quota so booking confirmations (with PINs)
  //    keep working even during an OTP flood. Response stays generic.
  const day = utcDay(now);
  const global = await consume(
    `otp:global:${day}`,
    { limit: cfg.OTP_DAILY_GLOBAL_LIMIT, windowMs: 24 * 60 * 60 * 1000 },
    store
  );
  if (!global.allowed) {
    return {
      status: 200,
      body: genericSuccess(),
      deliver: async () => {
        if (await store.setIfAbsent(`otp:global-alert:${day}`, '1', 24 * 60 * 60 * 1000)) {
          const admins = (await repo.listResidents()).filter((r) => r.role === 'admin');
          await sendAdminAlertNotification(
            admins,
            'Daily sign-in code limit reached',
            `More than ${cfg.OTP_DAILY_GLOBAL_LIMIT} sign-in codes were requested today (${day}). Further codes are paused until tomorrow (UTC) to protect the email quota. This may indicate abuse.`,
            settings
          );
        }
      },
    };
  }

  const challenge = createOtpChallenge(resident.resident_id, undefined, now);
  // Only the newest challenge per resident is valid (older emailed codes stop working).
  await store.set(`otp:latest:${resident.resident_id}`, challenge.jti, OTP_TTL_MS);

  return {
    status: 200,
    body: {
      ok: true,
      challengeToken: challenge.challengeToken,
      channel: 'email',
      resendAfterSeconds: RESEND_AFTER_SECONDS,
      // Exposed ONLY for the sandbox demo with the console email provider.
      demoCode: cfg.DEMO_MODE && cfg.EMAIL_PROVIDER === 'console' ? challenge.code : undefined,
    },
    deliver: async () => {
      await sendLoginOtpNotification(resident, challenge.code, settings);
    },
  };
}

export type VerifyCodeResult =
  | { ok: true; residentId: string }
  | { ok: false; status: number; reason: OtpFailureReason; error: string };

export async function verifyLoginCode(
  input: { challengeToken: string; code: string; ip: string; now?: number },
  deps: FlowDeps = {}
): Promise<VerifyCodeResult> {
  const store = deps.store ?? getRateLimitStore();
  const repo = deps.repo ?? getRepository();
  const now = input.now ?? Date.now();
  const texts = mergeTexts(await repo.getTexts().catch(() => ({})));
  const ipKey = hashKey(input.ip || 'unknown');
  const limitsOn = !rateLimitsDisabled();

  const fail = (reason: OtpFailureReason): VerifyCodeResult => {
    const throttled = reason === 'rate_limited' || reason === 'locked';
    return {
      ok: false,
      status: throttled ? 429 : 401,
      reason,
      error: formatText(texts, throttled ? 'login.tooManyAttempts' : 'login.invalidCode'),
    };
  };

  const recordIpFailure = () => consume(`otp:vfail:ip:${ipKey}`, LIMITS.verifyFailIpHour, store);

  if (limitsOn) {
    const ipFails = await store.peek(`otp:vfail:ip:${ipKey}`);
    if (ipFails.count >= LIMITS.verifyFailIpHour.limit) return fail('rate_limited');
  }

  const decoded = decodeOtpChallenge(input.challengeToken, undefined, now);
  if (!decoded.ok) {
    if (decoded.reason !== 'expired') await recordIpFailure();
    return fail(decoded.reason);
  }
  const { challenge } = decoded;
  const rid = challenge.rid;
  if (rid.startsWith('REG:')) {
    await recordIpFailure();
    return fail('invalid_code');
  }

  if (limitsOn && (await store.get(`otp:lock:${rid}`))) return fail('locked');

  const attempts = await consume(
    `otp:att:${challenge.jti}`,
    { limit: LIMITS.verifyPerChallenge, windowMs: Math.max(1000, challenge.exp - now) },
    store
  );
  if (!attempts.allowed) return fail('rate_limited');

  if (await store.get(`otp:used:${challenge.jti}`)) return fail('used');

  const latest = await store.get(`otp:latest:${rid}`);
  if (latest && latest !== challenge.jti) return fail('superseded');

  if (rid === DECOY_RESIDENT_ID || !otpCodeMatches(challenge, input.code)) {
    await recordIpFailure();
    if (rid !== DECOY_RESIDENT_ID) {
      const fails = await consume(`otp:vfail:res:${rid}`, LIMITS.verifyFailResidentHour, store);
      if (limitsOn && fails.count >= LIMITS.verifyFailResidentHour.limit) {
        await store.set(`otp:lock:${rid}`, '1', LIMITS.verifyLockMs);
        await store.del(`otp:latest:${rid}`);
        return fail('locked');
      }
    }
    return fail('invalid_code');
  }

  // Single use: the first successful verification wins, even under parallel requests.
  const claimed = await store.setIfAbsent(
    `otp:used:${challenge.jti}`,
    '1',
    Math.max(1000, challenge.exp - now)
  );
  if (!claimed) return fail('used');
  await store.del(`otp:latest:${rid}`);
  await store.del(`otp:vfail:res:${rid}`);

  return { ok: true, residentId: rid };
}

export function isActiveResident(resident: Resident | null): resident is Resident {
  return Boolean(resident && resident.status === 'active');
}
