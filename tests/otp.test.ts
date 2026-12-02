import { describe, it, expect, beforeEach } from 'vitest';
import {
  checkOtpRequestRateLimit,
  createOtpChallenge,
  normalizeIdentifier,
  resetOtpRateLimits,
  verifyOtpChallenge,
} from '@/lib/auth/otp';

const SECRET = 'test-secret-key-with-at-least-32-characters-001';

describe('Stateless HMAC OTP authentication', () => {
  beforeEach(() => {
    resetOtpRateLimits();
  });

  it('normalizes emails and phone numbers consistently', () => {
    expect(normalizeIdentifier('  Dana@Oakwood.HOUSE ')).toEqual({
      kind: 'email',
      value: 'dana@oakwood.house',
    });
    expect(normalizeIdentifier('+972 50-222-2222')).toEqual({
      kind: 'phone',
      value: '+972502222222',
    });
  });

  it('verifies a valid 6-digit OTP and rejects wrong, tampered, or expired codes', () => {
    const now = 1_700_000_000_000;
    const challenge = createOtpChallenge('RES-001', SECRET, now);
    expect(challenge.code).toMatch(/^\d{6}$/);

    // Wrong code
    const wrong = verifyOtpChallenge(challenge.challengeToken, '000000', SECRET, now + 1000);
    expect(wrong.valid).toBe(false);
    expect(wrong.reason).toBe('invalid_code');

    // Tampered token
    const tampered = verifyOtpChallenge(`${challenge.challengeToken}x`, challenge.code, SECRET, now + 1000);
    expect(tampered.valid).toBe(false);
    expect(tampered.reason).toBe('invalid_signature');

    // Expired token
    const expired = verifyOtpChallenge(
      challenge.challengeToken,
      challenge.code,
      SECRET,
      now + 11 * 60 * 1000
    );
    expect(expired.valid).toBe(false);
    expect(expired.reason).toBe('expired');

    // Valid code
    const ok = verifyOtpChallenge(challenge.challengeToken, challenge.code, SECRET, now + 2000);
    expect(ok.valid).toBe(true);
    expect(ok.residentId).toBe('RES-001');
  });

  it('enforces request rate limiting per identifier', () => {
    const now = 1_700_000_000_000;
    for (let i = 0; i < 5; i++) {
      expect(checkOtpRequestRateLimit('dana@oakwood.house', now + i * 1000)).toBe(true);
    }
    expect(checkOtpRequestRateLimit('dana@oakwood.house', now + 6000)).toBe(false);
  });
});
