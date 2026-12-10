import crypto from 'crypto';
import { getConfig } from '@/lib/config';

/**
 * Stateless, HMAC-signed OTP challenges.
 *
 * The emailed 6-digit code is never stored server-side: the challenge token carries a salted
 * HMAC of it, signed with AUTH_SECRET. Each challenge has a random `jti` so the stateful layer
 * (`src/lib/auth/login-flow.ts`) can enforce single use, per-challenge attempt limits and
 * "only the newest code is valid" using the shared rate-limit store.
 */

export interface OtpChallenge {
  code: string;
  challengeToken: string;
  expiresAt: number;
  jti: string;
}

export type OtpFailureReason =
  | 'expired'
  | 'invalid_signature'
  | 'invalid_code'
  | 'malformed'
  | 'rate_limited'
  | 'used'
  | 'superseded'
  | 'locked';

export interface VerifyOtpResult {
  valid: boolean;
  reason?: OtpFailureReason;
  residentId?: string;
  jti?: string;
  expiresAt?: number;
}

export const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes

/** Resident id embedded in decoy challenges returned for unknown identifiers (can never log in). */
export const DECOY_RESIDENT_ID = '__none__';

export function normalizeIdentifier(raw: string): { kind: 'email' | 'phone'; value: string } {
  const trimmed = raw.trim();
  if (trimmed.includes('@')) {
    return { kind: 'email', value: trimmed.toLowerCase() };
  }
  const digits = trimmed.replace(/[^\d+]/g, '');
  return { kind: 'phone', value: digits.startsWith('+') ? digits : `+${digits}` };
}

function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function hashOtp(secret: string, salt: string, code: string): string {
  return crypto.createHmac('sha256', secret).update(`${salt}:${code}`).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function createOtpChallenge(
  residentId: string,
  secretOverride?: string,
  now = Date.now()
): OtpChallenge {
  const secret = secretOverride ?? getConfig().AUTH_SECRET;
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(12).toString('hex');
  const jti = crypto.randomBytes(12).toString('hex');
  const expiresAt = now + OTP_TTL_MS;
  const otpHash = hashOtp(secret, salt, code);
  const body = Buffer.from(
    JSON.stringify({ rid: residentId, jti, salt, otpHash, exp: expiresAt }),
    'utf8'
  ).toString('base64url');
  const sig = hmacHex(secret, body);
  return {
    code,
    challengeToken: `${body}.${sig}`,
    expiresAt,
    jti,
  };
}

interface DecodedChallenge {
  rid: string;
  jti: string;
  salt: string;
  otpHash: string;
  exp: number;
}

/**
 * Verifies signature + expiry only (no code check). Signature is checked FIRST so forged
 * tokens never create any server-side state (SEC-15).
 */
export function decodeOtpChallenge(
  challengeToken: string,
  secretOverride?: string,
  now = Date.now()
): { ok: true; challenge: DecodedChallenge } | { ok: false; reason: OtpFailureReason } {
  const secret = secretOverride ?? getConfig().AUTH_SECRET;
  const parts = challengeToken.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const [body, sig] = parts;

  if (!safeEqualHex(sig, hmacHex(secret, body))) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let parsed: DecodedChallenge;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!parsed.rid || !parsed.jti || !parsed.salt || !parsed.otpHash || !parsed.exp) {
    return { ok: false, reason: 'malformed' };
  }
  if (now > parsed.exp) return { ok: false, reason: 'expired' };
  return { ok: true, challenge: parsed };
}

/** Pure check of a submitted code against a decoded challenge (constant time). */
export function otpCodeMatches(challenge: DecodedChallenge, submittedCode: string, secretOverride?: string): boolean {
  const secret = secretOverride ?? getConfig().AUTH_SECRET;
  return safeEqualHex(hashOtp(secret, challenge.salt, submittedCode.trim()), challenge.otpHash);
}

/**
 * Stateless verification (signature, expiry, code). Attempt limits, single use and
 * superseding are enforced by `verifyLoginCode` in login-flow.ts.
 */
export function verifyOtpChallenge(
  challengeToken: string,
  submittedCode: string,
  secretOverride?: string,
  now = Date.now()
): VerifyOtpResult {
  const decoded = decodeOtpChallenge(challengeToken, secretOverride, now);
  if (!decoded.ok) return { valid: false, reason: decoded.reason };
  const { challenge } = decoded;
  if (!otpCodeMatches(challenge, submittedCode, secretOverride)) {
    return { valid: false, reason: 'invalid_code', residentId: challenge.rid, jti: challenge.jti, expiresAt: challenge.exp };
  }
  return { valid: true, residentId: challenge.rid, jti: challenge.jti, expiresAt: challenge.exp };
}
