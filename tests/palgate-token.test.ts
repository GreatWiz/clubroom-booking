import { describe, it, expect } from 'vitest';
import {
  derivePalGateToken,
  maskPalGatePhone,
  scrubPalGateSecrets,
} from '@/lib/access/palgate-token';

describe('PalGate Linked-Device AES-128-ECB token derivation', () => {
  const KAT_SESSION_HEX = '000102030405060708090a0b0c0d0e0f';
  const KAT_PHONE = '972500000000';
  const KAT_TS = 1700000000;

  it('matches verified golden KAT vectors for tokenType 0, 1, and 2', () => {
    expect(
      derivePalGateToken({
        sessionTokenHex: KAT_SESSION_HEX,
        phoneDigits: KAT_PHONE,
        tokenType: 0,
        timestampSec: KAT_TS,
      })
    ).toBe('0100E26D845D009D5046C334E5D64A4B21D74F0DE80208');

    expect(
      derivePalGateToken({
        sessionTokenHex: KAT_SESSION_HEX,
        phoneDigits: KAT_PHONE,
        tokenType: 1,
        timestampSec: KAT_TS,
      })
    ).toBe('1100E26D845D009D5046C334E5D64A4B21D74F0DE80208');

    expect(
      derivePalGateToken({
        sessionTokenHex: KAT_SESSION_HEX,
        phoneDigits: KAT_PHONE,
        tokenType: 2,
        timestampSec: KAT_TS,
      })
    ).toBe('2100E26D845D009D5046C334E5D64A4B21D74F0DE80208');
  });

  it('normalizes E.164 phone numbers with leading + and produces 46-char uppercase hex', () => {
    const t1 = derivePalGateToken({
      sessionTokenHex: KAT_SESSION_HEX.toUpperCase(),
      phoneDigits: '+972500000000',
      tokenType: 2,
      timestampSec: KAT_TS,
    });
    expect(t1).toBe('2100E26D845D009D5046C334E5D64A4B21D74F0DE80208');
    expect(t1).toMatch(/^[0-9A-F]{46}$/);
  });

  it('handles 11-digit and 12-digit phone numbers with distinct outputs', () => {
    const t11 = derivePalGateToken({
      sessionTokenHex: KAT_SESSION_HEX,
      phoneDigits: '97250123456',
      tokenType: 2,
      timestampSec: KAT_TS,
    });
    const t12 = derivePalGateToken({
      sessionTokenHex: KAT_SESSION_HEX,
      phoneDigits: '972501234567',
      tokenType: 2,
      timestampSec: KAT_TS,
    });
    expect(t11).toMatch(/^[0-9A-F]{46}$/);
    expect(t12).toMatch(/^[0-9A-F]{46}$/);
    expect(t11).not.toBe(t12);
  });

  it('varies token output as timestamp changes', () => {
    const a = derivePalGateToken({
      sessionTokenHex: KAT_SESSION_HEX,
      phoneDigits: KAT_PHONE,
      tokenType: 2,
      timestampSec: KAT_TS,
    });
    const b = derivePalGateToken({
      sessionTokenHex: KAT_SESSION_HEX,
      phoneDigits: KAT_PHONE,
      tokenType: 2,
      timestampSec: KAT_TS + 1,
    });
    expect(a).not.toBe(b);
  });

  it('rejects malformed session token, invalid phone, unsupported tokenType, and bad timestamp', () => {
    expect(() =>
      derivePalGateToken({
        sessionTokenHex: 'short',
        phoneDigits: KAT_PHONE,
        tokenType: 2,
        timestampSec: KAT_TS,
      })
    ).toThrow(/32 hexadecimal/);

    expect(() =>
      derivePalGateToken({
        sessionTokenHex: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
        phoneDigits: KAT_PHONE,
        tokenType: 2,
        timestampSec: KAT_TS,
      })
    ).toThrow(/32 hexadecimal/);

    expect(() =>
      derivePalGateToken({
        sessionTokenHex: KAT_SESSION_HEX,
        phoneDigits: '123',
        tokenType: 2,
        timestampSec: KAT_TS,
      })
    ).toThrow(/phone/i);

    expect(() =>
      derivePalGateToken({
        sessionTokenHex: KAT_SESSION_HEX,
        phoneDigits: KAT_PHONE,
        tokenType: 9 as unknown as 2,
        timestampSec: KAT_TS,
      })
    ).toThrow(/token type/i);

    expect(() =>
      derivePalGateToken({
        sessionTokenHex: KAT_SESSION_HEX,
        phoneDigits: KAT_PHONE,
        tokenType: 2,
        timestampSec: -1,
      })
    ).toThrow(/timestamp/i);
  });

  it('masks phone numbers and scrubs session/derived tokens from logs and errors', () => {
    expect(maskPalGatePhone('972501111111')).toBe('***1111');
    expect(maskPalGatePhone('+972541234567')).toBe('***4567');
    expect(maskPalGatePhone('1234')).toBe('***');

    const secret = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const derived = '2100E26D845D009D5046C334E5D64A4B21D74F0DE80208';
    const scrubbed = scrubPalGateSecrets(
      `Failed with session=${secret} header=${derived} ok`,
      [secret, derived]
    );
    expect(scrubbed).not.toContain(secret);
    expect(scrubbed).not.toContain(derived);
    expect(scrubbed).toContain('[REDACTED]');
  });
});
