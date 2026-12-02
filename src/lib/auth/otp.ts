import crypto from 'crypto';
import { getConfig } from '@/lib/config';

export interface OtpChallenge {
  code: string;
  challengeToken: string;
  expiresAt: number;
}

export interface VerifyOtpResult {
  valid: boolean;
  reason?: 'expired' | 'invalid_signature' | 'invalid_code' | 'malformed' | 'rate_limited';
  residentId?: string;
}

const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS_PER_WINDOW = 5;
const REQUEST_WINDOW_MS = 15 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

const requestTracker = new Map<string, number[]>();
const attemptTracker = new Map<string, number>();

export function normalizeIdentifier(raw: string): { kind: 'email' | 'phone'; value: string } {
  const trimmed = raw.trim();
  if (trimmed.includes('@')) {
    return { kind: 'email', value: trimmed.toLowerCase() };
  }
  const digits = trimmed.replace(/[^\d+]/g, '');
  return { kind: 'phone', value: digits.startsWith('+') ? digits : `+${digits}` };
}

export function checkOtpRequestRateLimit(identifierKey: string, now = Date.now()): boolean {
  const prev = (requestTracker.get(identifierKey) || []).filter((ts) => now - ts < REQUEST_WINDOW_MS);
  if (prev.length >= MAX_REQUESTS_PER_WINDOW) {
    requestTracker.set(identifierKey, prev);
    return false;
  }
  prev.push(now);
  requestTracker.set(identifierKey, prev);
  return true;
}

function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function hashOtp(secret: string, salt: string, code: string): string {
  return crypto.createHmac('sha256', secret).update(`${salt}:${code}`).digest('hex');
}

export function createOtpChallenge(
  residentId: string,
  secretOverride?: string,
  now = Date.now()
): OtpChallenge {
  const secret = secretOverride ?? getConfig().AUTH_SECRET;
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(12).toString('hex');
  const expiresAt = now + OTP_TTL_MS;
  const otpHash = hashOtp(secret, salt, code);
  const body = Buffer.from(
    JSON.stringify({ rid: residentId, salt, otpHash, exp: expiresAt }),
    'utf8'
  ).toString('base64url');
  const sig = hmacHex(secret, body);
  return {
    code,
    challengeToken: `${body}.${sig}`,
    expiresAt,
  };
}

export function verifyOtpChallenge(
  challengeToken: string,
  submittedCode: string,
  secretOverride?: string,
  now = Date.now()
): VerifyOtpResult {
  const secret = secretOverride ?? getConfig().AUTH_SECRET;
  const parts = challengeToken.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'malformed' };
  }
  const [body, sig] = parts;

  const attempts = (attemptTracker.get(sig) || 0) + 1;
  if (attempts > MAX_VERIFY_ATTEMPTS) {
    return { valid: false, reason: 'rate_limited' };
  }
  attemptTracker.set(sig, attempts);

  const expectedSig = hmacHex(secret, body);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  let parsed: { rid: string; salt: string; otpHash: string; exp: number };
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'malformed' };
  }

  if (!parsed.rid || !parsed.salt || !parsed.otpHash || !parsed.exp) {
    return { valid: false, reason: 'malformed' };
  }

  if (now > parsed.exp) {
    return { valid: false, reason: 'expired' };
  }

  const candidateHash = hashOtp(secret, parsed.salt, submittedCode.trim());
  const candBuf = Buffer.from(candidateHash, 'utf8');
  const storedBuf = Buffer.from(parsed.otpHash, 'utf8');
  if (candBuf.length !== storedBuf.length || !crypto.timingSafeEqual(candBuf, storedBuf)) {
    return { valid: false, reason: 'invalid_code' };
  }

  attemptTracker.delete(sig);
  return { valid: true, residentId: parsed.rid };
}

export function resetOtpRateLimits(): void {
  requestTracker.clear();
  attemptTracker.clear();
}
