import { describe, expect, it } from 'vitest';
import {
  buildProductionEnvMap,
  extractGoogleDriveFolderId,
  extractGoogleSpreadsheetId,
  generateAuthSecret,
  generateCronSecret,
  isValidTimezone,
  maskSecret,
  parseGoogleServiceAccountJson,
  resolveSetupNukiMode,
  serializeEnvFile,
  validateAccessGatesJson,
  validateSetupAdminInput,
} from '@/lib/setup/helpers';
import { discoverNukiLocks } from '@/lib/nuki/discover';
import { parseEnvContent } from '../scripts/lib/env';
import { findProductionConfigProblems, parseConfig } from '@/lib/config';

const SAMPLE_SA_JSON = JSON.stringify({
  type: 'service_account',
  project_id: 'oakwood-condo',
  client_email: 'clubroom-bot@oakwood-condo.iam.gserviceaccount.com',
  private_key:
    '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj\n-----END PRIVATE KEY-----\n',
});

describe('Setup Helpers & Secret Hygiene', () => {
  it('parses valid Google Service Account JSON and rejects malformed credentials', () => {
    const parsed = parseGoogleServiceAccountJson(SAMPLE_SA_JSON);
    expect(parsed.clientEmail).toBe('clubroom-bot@oakwood-condo.iam.gserviceaccount.com');
    expect(parsed.privateKeyRaw).toContain('\n-----END PRIVATE KEY-----');
    expect(parsed.privateKeyEscaped).toContain('\\n-----END PRIVATE KEY-----');
    expect(parsed.privateKeyEscaped).not.toContain('\n');

    expect(() => parseGoogleServiceAccountJson('{bad')).toThrow(/Invalid JSON/);
    expect(() =>
      parseGoogleServiceAccountJson(JSON.stringify({ type: 'authorized_user' }))
    ).toThrow(/service_account/);
    expect(() =>
      parseGoogleServiceAccountJson(
        JSON.stringify({
          type: 'service_account',
          client_email: 'bot@example.iam.gserviceaccount.com',
          private_key: 'not-a-pem-key',
        })
      )
    ).toThrow(/PEM/);
  });

  it('extracts Google Sheet & Drive folder IDs from URLs and raw IDs', () => {
    expect(
      extractGoogleSpreadsheetId(
        'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0'
      )
    ).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789');
    expect(extractGoogleSpreadsheetId('1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789')).toBe(
      '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'
    );
    expect(extractGoogleSpreadsheetId('too-short')).toBeNull();

    expect(
      extractGoogleDriveFolderId('https://drive.google.com/drive/folders/1FolderIdABC123456?usp=sharing')
    ).toBe('1FolderIdABC123456');
    expect(extractGoogleDriveFolderId('https://drive.google.com/open?id=1FolderIdABC123456')).toBe(
      '1FolderIdABC123456'
    );
    expect(extractGoogleDriveFolderId('bad')).toBeNull();
  });

  it('validates admin inputs, normalizes Israeli phones, and sets clubroom eligibility by occupancy role', () => {
    const resOwner = validateSetupAdminInput({
      fullName: 'מאיה לוי',
      apartment: '1א',
      email: 'VAAD@Oakwood.House',
      phone: '050-123-4567',
      occupancyRole: 'owner_resident',
    });
    expect(resOwner.email).toBe('vaad@oakwood.house');
    expect(resOwner.phoneE164).toBe('+972501234567');
    expect(resOwner.clubroomEnabled).toBe(true);

    const nonResOwner = validateSetupAdminInput({
      fullName: 'דוד כהן',
      apartment: '12',
      email: 'david@oakwood.house',
      phone: '+9720549998877',
      occupancyRole: 'non_resident_owner',
    });
    expect(nonResOwner.phoneE164).toBe('+972549998877');
    expect(nonResOwner.clubroomEnabled).toBe(false);

    expect(() =>
      validateSetupAdminInput({
        fullName: 'מאיה',
        apartment: '1א',
        email: 'not-an-email',
        phone: '050-1234567',
      })
    ).toThrow(/Invalid admin email/);

    expect(() =>
      validateSetupAdminInput({
        fullName: 'מאיה',
        apartment: '1א',
        email: 'a@b.co',
        phone: '12345',
      })
    ).toThrow(/Invalid Israeli/);

    expect(isValidTimezone('Asia/Jerusalem')).toBe(true);
    expect(isValidTimezone('Not/A_Timezone')).toBe(false);
  });

  it('validates AccessGates JSON (comma-free unique IDs and intercom entrance)', () => {
    const bad = validateAccessGatesJson(
      JSON.stringify([
        { gate_id: 'GATE,1', name: 'Bad', system: 'parking', provider: 'palgate', entrance: '', active: true },
        { gate_id: 'IC-1', name: 'Lobby', system: 'intercom', provider: 'intercom', entrance: '', active: true },
      ])
    );
    expect(bad.errors.some((e) => e.includes('commas'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('entrance'))).toBe(true);
  });

  it('builds production env passing findProductionConfigProblems, preserves existing strong secrets, and blocks injection', () => {
    const sa = parseGoogleServiceAccountJson(SAMPLE_SA_JSON);
    const existingAuth = generateAuthSecret();
    const existingCron = generateCronSecret();

    const built = buildProductionEnvMap(
      {
        appUrl: 'https://portal.oakwood.house/',
        googleServiceAccountEmail: sa.clientEmail,
        googlePrivateKeyEscaped: sa.privateKeyEscaped,
        googleSpreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
        googleDrivePhotosFolderId: '1FolderIdABC123456',
        emailProvider: 'smtp',
        emailFrom: 'בית האלון <vaad@gmail.com>',
        smtpUser: 'vaad@gmail.com',
        smtpPass: 'abcdefghijklmnop',
        upstashUrl: 'https://demo-redis.upstash.io',
        upstashToken: 'AToken1234567890',
      },
      {
        AUTH_SECRET: existingAuth,
        CRON_SECRET: existingCron,
        CUSTOM_BUILDING_NOTE: 'keep-me',
        RATE_LIMITS_DISABLED: 'true',
      }
    );

    expect(built.problems).toEqual([]);
    expect(built.rotatedAuthSecret).toBe(false);
    expect(built.rotatedCronSecret).toBe(false);
    expect(built.env.AUTH_SECRET).toBe(existingAuth);
    expect(built.env.CRON_SECRET).toBe(existingCron);
    expect(built.env.CUSTOM_BUILDING_NOTE).toBe('keep-me');
    expect(built.env.RATE_LIMITS_DISABLED).toBeUndefined();
    expect(built.env.DEMO_MODE).toBe('false');

    // Round-trip through serializeEnvFile -> parseEnvContent -> parseConfig(NODE_ENV=production)
    const serialized = serializeEnvFile(built.env);
    const reparsed = parseEnvContent(serialized);
    const cfg = parseConfig({ ...reparsed, NODE_ENV: 'production' });
    expect(findProductionConfigProblems(cfg, reparsed.DEMO_MODE)).toEqual([]);

    // Rotating secrets generates brand-new strong values
    const rotated = buildProductionEnvMap(
      {
        appUrl: 'https://portal.oakwood.house',
        googleServiceAccountEmail: sa.clientEmail,
        googlePrivateKeyEscaped: sa.privateKeyEscaped,
        googleSpreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
        googleDrivePhotosFolderId: '1FolderIdABC123456',
        emailProvider: 'resend',
        emailFrom: 'בית האלון <noreply@oakwood.house>',
        resendApiKey: 're_1234567890',
        rateLimitStore: 'memory',
        rotateSecrets: true,
      },
      { AUTH_SECRET: existingAuth, CRON_SECRET: existingCron }
    );
    expect(rotated.problems).toEqual([]);
    expect(rotated.rotatedAuthSecret).toBe(true);
    expect(rotated.env.AUTH_SECRET).not.toBe(existingAuth);
    expect(rotated.env.AUTH_SECRET.length).toBeGreaterThanOrEqual(32);

    // Rejects newline injection in single-line fields
    expect(() =>
      buildProductionEnvMap({
        appUrl: 'https://portal.oakwood.house\nRATE_LIMITS_DISABLED=true',
        googleServiceAccountEmail: sa.clientEmail,
        googlePrivateKeyEscaped: sa.privateKeyEscaped,
        googleSpreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
        googleDrivePhotosFolderId: '1FolderIdABC123456',
        emailProvider: 'resend',
        emailFrom: 'Test <a@b.com>',
        resendApiKey: 're_123',
      })
    ).toThrow(/newline/);

    // Flags insecure http:// APP_URL and missing Upstash
    const insecure = buildProductionEnvMap({
      appUrl: 'http://insecure.local',
      googleServiceAccountEmail: sa.clientEmail,
      googlePrivateKeyEscaped: sa.privateKeyEscaped,
      googleSpreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
      googleDrivePhotosFolderId: '1FolderIdABC123456',
      emailProvider: 'resend',
      emailFrom: 'Test <a@b.com>',
      resendApiKey: 're_123',
    });
    expect(insecure.problems.some((p) => p.includes('https://'))).toBe(true);
    expect(insecure.problems.some((p) => p.includes('rate-limit'))).toBe(true);
  });

  it('selects safe Nuki mode, masks secrets, and parses Nuki discovery responses', async () => {
    expect(resolveSetupNukiMode({ hasNukiCredentials: false })).toBe('disabled');
    expect(resolveSetupNukiMode({ hasNukiCredentials: true, keypadPaired: false })).toBe('app_invite');
    expect(resolveSetupNukiMode({ hasNukiCredentials: true, keypadPaired: true })).toBe('keypad_pin');

    const masked = maskSecret('super-secret-value-1234');
    expect(masked).toContain('1234');
    expect(masked).not.toContain('super-secret');

    const locks = await discoverNukiLocks('test-token', {
      fetchFn: async () =>
        new Response(
          JSON.stringify([
            {
              smartlockId: 987654,
              name: 'Club Room Door',
              serverState: 0,
              config: { keypadPaired: false, keypad2Paired: true },
              state: { batteryChargeState: 82, batteryCritical: false },
            },
            {
              smartlockId: 111222,
              name: 'Back Door',
              serverState: 4,
              config: { keypadPaired: false },
              state: { batteryChargeState: 15, batteryCritical: true },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    expect(locks).toHaveLength(2);
    expect(locks[0].keypadPaired).toBe(true);
    expect(locks[0].recommendedMode).toBe('keypad_pin');
    expect(locks[1].online).toBe(false);
    expect(locks[1].recommendedMode).toBe('app_invite');

    await expect(discoverNukiLocks('')).rejects.toThrow(/Missing/);
    await expect(
      discoverNukiLocks('bad', { fetchFn: async () => new Response('Unauthorized', { status: 401 }) })
    ).rejects.toThrow(/401/);
  });

  it('round-trips quoted, dollar, and backslash values cleanly across serializeEnvFile and parseEnvContent and rejects malformed AccessGates', () => {
    const rawEnv: Record<string, string> = {
      EMAIL_FROM: '"ועד הבית" <vaad@oakwood.house>',
      SMTP_PASS: 'p@ss$WORD\\"slash\\end',
      GOOGLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----',
    };
    const once = serializeEnvFile(rawEnv);
    const parsed1 = parseEnvContent(once);
    expect(parsed1.EMAIL_FROM).toBe(rawEnv.EMAIL_FROM);
    expect(parsed1.SMTP_PASS).toBe(rawEnv.SMTP_PASS);
    expect(parsed1.GOOGLE_PRIVATE_KEY).toBe(rawEnv.GOOGLE_PRIVATE_KEY);

    // Second pass is strictly idempotent (no exponential backslash growth)
    const twice = serializeEnvFile(parsed1);
    expect(twice).toBe(once);

    // Malformed gate object fails explicitly instead of silently falling back to defaults
    const badGate = validateAccessGatesJson('[{"bad":true}]');
    expect(badGate.errors.length).toBeGreaterThan(0);

    // Weak existing secret is automatically replaced even when rotateSecrets is false
    const sa = parseGoogleServiceAccountJson(SAMPLE_SA_JSON);
    const fixedWeak = buildProductionEnvMap(
      {
        appUrl: 'https://portal.oakwood.house',
        googleServiceAccountEmail: sa.clientEmail,
        googlePrivateKeyEscaped: sa.privateKeyEscaped,
        googleSpreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
        googleDrivePhotosFolderId: '1FolderIdABC123456',
        emailProvider: 'resend',
        emailFrom: 'Test <a@b.co>',
        resendApiKey: 're_123',
        rateLimitStore: 'memory',
      },
      { AUTH_SECRET: 'dev-only-weak-secret', CRON_SECRET: 'short' }
    );
    expect(fixedWeak.rotatedAuthSecret).toBe(true);
    expect(fixedWeak.rotatedCronSecret).toBe(true);
    expect(fixedWeak.problems).toEqual([]);
  });
});
