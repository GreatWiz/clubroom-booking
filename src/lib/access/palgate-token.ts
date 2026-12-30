import crypto from 'node:crypto';

/**
 * PalGate Linked-Device X-Bt-Token derivation (server-only).
 * Protocol verified against MIT/Apache-2.0 open-source PalGate clients
 * (Knilo/homebridge-palgate & ShonP40/ha-palgate) using Node built-in AES-128-ECB.
 */

export type PalGateTokenType = 0 | 1 | 2;

const BLOCK_SIZE = 16;
const TIMESTAMP_OFFSET = 2;

// Public protocol constant embedded in PalGate mobile app
const T_C_KEY = Buffer.from([
  0xfa, 0xd3, 0x25, 0x72, 0x81, 0x29, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3a, 0xb4, 0x5a, 0x65,
]);

const TOKEN_TYPE_MARKERS: Record<PalGateTokenType, number> = {
  0: 0x01, // SMS
  1: 0x11, // Primary Linked Device
  2: 0x21, // Secondary Linked Device
};

export interface DerivePalGateTokenInput {
  sessionTokenHex: string;
  /** Digits-only international phone number (e.g. '972501234567' or '+972501234567'). */
  phoneDigits: string;
  tokenType: PalGateTokenType;
  /** Unix timestamp in seconds (injectable for deterministic tests). */
  timestampSec?: number;
}

/**
 * Computes the 46-char uppercase hex `X-Bt-Token` header for `api1.pal-es.com/v1/bt/`.
 */
export function derivePalGateToken(input: DerivePalGateTokenInput): string {
  const cleanHex = input.sessionTokenHex.trim();
  if (!/^[0-9a-fA-F]{32}$/.test(cleanHex)) {
    throw new Error('Invalid PalGate session token: expected 32 hexadecimal characters.');
  }
  const sessionToken = Buffer.from(cleanHex, 'hex');
  if (sessionToken.length !== BLOCK_SIZE) {
    throw new Error('Invalid PalGate session token length.');
  }

  const cleanPhone = input.phoneDigits.trim().replace(/^\+/, '');
  if (!/^\d{8,15}$/.test(cleanPhone)) {
    throw new Error('Invalid PalGate phone number: expected 8-15 digits without leading +.');
  }
  const phoneInt = BigInt(cleanPhone);
  if (phoneInt <= BigInt(0) || phoneInt > BigInt('0xffffffffffff')) {
    throw new Error('PalGate phone number out of supported 48-bit range.');
  }

  const marker = TOKEN_TYPE_MARKERS[input.tokenType];
  if (marker === undefined) {
    throw new Error(`Unknown PalGate token type: ${String(input.tokenType)}`);
  }

  const tsSec =
    input.timestampSec !== undefined ? input.timestampSec : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsSec) || tsSec < 0 || !Number.isInteger(tsSec)) {
    throw new Error('Invalid PalGate timestampSec.');
  }

  const phonePacked = Buffer.alloc(8);
  phonePacked.writeBigUInt64BE(phoneInt, 0);

  // Step 1: AES-128-ECB decrypt(sessionToken, key = T_C_KEY with bytes 6..11 replaced by phonePacked[2..7])
  const step1Key = Buffer.from(T_C_KEY);
  phonePacked.copy(step1Key, 6, 2, 8);
  const decipher = crypto.createDecipheriv('aes-128-ecb', step1Key, null);
  decipher.setAutoPadding(false);
  const step1KeyOut = Buffer.concat([decipher.update(sessionToken), decipher.final()]);

  // Step 2: AES-128-ECB encrypt(state, step1KeyOut)
  const state = Buffer.alloc(BLOCK_SIZE);
  state[1] = 0x0a;
  state[2] = 0x0a;
  state.writeUInt32BE((tsSec + TIMESTAMP_OFFSET) >>> 0, 10);
  const cipher = crypto.createCipheriv('aes-128-ecb', step1KeyOut, null);
  cipher.setAutoPadding(false);
  const step2Out = Buffer.concat([cipher.update(state), cipher.final()]);

  // Final 23-byte token: [marker (1B)] + [phonePacked[2..7] (6B)] + [step2Out (16B)]
  const tokenBuf = Buffer.alloc(23);
  tokenBuf[0] = marker;
  phonePacked.copy(tokenBuf, 1, 2, 8);
  step2Out.copy(tokenBuf, 7);

  return tokenBuf.toString('hex').toUpperCase();
}

/** Masks a phone number for safe display in admin status UI (never exposes full digits). */
export function maskPalGatePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return '***';
  return `***${digits.slice(-4)}`;
}

/** Scrubs PalGate session/derived tokens from any error string before logging or returning. */
export function scrubPalGateSecrets(message: string, secrets: string[]): string {
  let safe = String(message ?? '');
  for (const s of secrets) {
    if (!s || s.length < 6) continue;
    safe = safe.split(s).join('[REDACTED]');
    safe = safe.split(s.toLowerCase()).join('[REDACTED]');
    safe = safe.split(s.toUpperCase()).join('[REDACTED]');
  }
  return safe;
}
