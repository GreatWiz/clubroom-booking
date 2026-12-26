import crypto from 'crypto';
import { normalizeIsraeliPhone } from '@/lib/access/palgate';
import { ConfigError, findProductionConfigProblems, parseConfig } from '@/lib/config';
import { DEFAULT_ACCESS_GATES, parseAccessGates, type AccessGate, type NukiMode, type OccupancyRole } from '@/lib/types';

export interface ParsedServiceAccount {
  clientEmail: string;
  privateKeyRaw: string;
  privateKeyEscaped: string;
  projectId: string;
}

export interface SetupAdminInput {
  fullName: string;
  apartment: string;
  email: string;
  phone: string;
  occupancyRole?: OccupancyRole;
}

export interface ValidatedSetupAdmin {
  fullName: string;
  apartment: string;
  email: string;
  phoneE164: string;
  occupancyRole: OccupancyRole;
  clubroomEnabled: boolean;
}

export interface ProductionEnvInput {
  appUrl: string;
  googleServiceAccountEmail: string;
  googlePrivateKeyEscaped: string;
  googleSpreadsheetId: string;
  googleDrivePhotosFolderId: string;
  emailProvider: 'resend' | 'smtp';
  emailFrom: string;
  resendApiKey?: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: string;
  smtpUser?: string;
  smtpPass?: string;
  upstashUrl?: string;
  upstashToken?: string;
  rateLimitStore?: 'auto' | 'memory' | 'upstash';
  nukiApiToken?: string;
  nukiSmartlockId?: string;
  rotateSecrets?: boolean;
  otpDailyGlobalLimit?: number;
}

export interface EnvBuildResult {
  env: Record<string, string>;
  problems: string[];
  rotatedAuthSecret: boolean;
  rotatedCronSecret: boolean;
}

const KNOWN_WEAK_MARKERS = ['dev-only', 'replace', 'changeme', 'change-me', 'example', 'secret123'];

export function generateAuthSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateCronSecret(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '(unset)';
  if (trimmed.length <= 6) return `**** (${trimmed.length} chars)`;
  return `****${trimmed.slice(-4)} (${trimmed.length} chars)`;
}

function isStrongSecret(value: string | undefined, minLength: number): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed.length < minLength) return false;
  const lower = trimmed.toLowerCase();
  return !KNOWN_WEAK_MARKERS.some((m) => lower.includes(m));
}

/** Rejects CR/LF/NUL characters that could inject new keys into .env files or email headers. */
export function assertSingleLine(fieldName: string, value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`${fieldName} must not contain newline or NUL characters.`);
  }
  return value.trim();
}

/** Parses & validates a downloaded Google Cloud Service Account JSON string. */
export function parseGoogleServiceAccountJson(rawJson: string): ParsedServiceAccount {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON in Google Service Account file.');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Service Account JSON must be a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.type !== 'service_account') {
    throw new Error(
      `Expected "type": "service_account" in JSON credentials (got "${String(obj.type ?? '')}").`
    );
  }
  const clientEmail = typeof obj.client_email === 'string' ? obj.client_email.trim() : '';
  if (!clientEmail || !clientEmail.includes('@')) {
    throw new Error('Service Account JSON is missing a valid "client_email".');
  }
  const privateKeyRaw = typeof obj.private_key === 'string' ? obj.private_key.trim() : '';
  if (
    !privateKeyRaw.includes('-----BEGIN PRIVATE KEY-----') ||
    !privateKeyRaw.includes('-----END PRIVATE KEY-----')
  ) {
    throw new Error('Service Account JSON is missing a valid PEM "private_key".');
  }
  const normalizedRaw = privateKeyRaw.replace(/\r\n/g, '\n').replace(/\\n/g, '\n');
  const privateKeyEscaped = normalizedRaw.replace(/\n/g, '\\n');
  const projectId = typeof obj.project_id === 'string' ? obj.project_id.trim() : '';
  return {
    clientEmail,
    privateKeyRaw: normalizedRaw,
    privateKeyEscaped,
    projectId,
  };
}

/** Extracts a Google Spreadsheet ID from either a raw ID or a full docs.google.com URL. */
export function extractGoogleSpreadsheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(trimmed)) return trimmed;
  return null;
}

/** Extracts a Google Drive Folder ID from either a raw ID or a full drive.google.com folder URL. */
export function extractGoogleDriveFolderId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) return folderMatch[1];
  const idParam = trimmed.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (idParam) return idParam[1];
  if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed)) return trimmed;
  return null;
}

/** Validates building name, timezone, and initial committee admin details. */
export function validateSetupAdminInput(input: SetupAdminInput): ValidatedSetupAdmin {
  const fullName = assertSingleLine('Admin full name', input.fullName);
  if (fullName.length < 2) {
    throw new Error('Admin full name must be at least 2 characters.');
  }
  const apartment = assertSingleLine('Admin apartment', input.apartment);
  if (!apartment) {
    throw new Error('Admin apartment is required.');
  }
  const email = assertSingleLine('Admin email', input.email).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`Invalid admin email: "${email}"`);
  }
  const phoneE164 = normalizeIsraeliPhone(assertSingleLine('Admin phone', input.phone));
  if (!phoneE164) {
    throw new Error(`Invalid Israeli/E.164 phone number: "${input.phone}"`);
  }
  const occupancyRole: OccupancyRole = input.occupancyRole ?? 'owner_resident';
  return {
    fullName,
    apartment,
    email,
    phoneE164,
    occupancyRole,
    clubroomEnabled: occupancyRole !== 'non_resident_owner',
  };
}

/** Validates a serialized AccessGates JSON array (unique comma-free IDs, intercom entrance check). */
export function validateAccessGatesJson(rawJson: string): {
  gates: AccessGate[];
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { gates: DEFAULT_ACCESS_GATES, errors: ['access_gates_json is not valid JSON.'], warnings };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return {
      gates: DEFAULT_ACCESS_GATES,
      errors: ['access_gates_json must be a non-empty JSON array.'],
      warnings,
    };
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') {
      errors.push(`Gate at index ${i} must be an object.`);
      continue;
    }
    const obj = item as Record<string, unknown>;
    const id = typeof obj.gate_id === 'string' ? obj.gate_id.trim() : '';
    const name = typeof obj.name === 'string' ? obj.name.trim() : '';
    const system = obj.system;
    if (!id) {
      errors.push(`Gate at index ${i} must have a non-empty gate_id.`);
    } else if (id.includes(',')) {
      errors.push(`Gate ID "${id}" must not contain commas (breaks Apartments.allowed_gates CSV).`);
    } else if (seenIds.has(id)) {
      errors.push(`Duplicate gate_id "${id}".`);
    }
    if (id) seenIds.add(id);
    if (!name) {
      errors.push(`Gate "${id || `#${i}`}" must have a non-empty name.`);
    }
    if (system !== 'parking' && system !== 'intercom') {
      errors.push(`Gate "${id || `#${i}`}" must have system "parking" or "intercom".`);
    }
    if (system === 'intercom' && !(typeof obj.entrance === 'string' && obj.entrance.trim())) {
      errors.push(`Intercom gate "${id || `#${i}`}" must specify an entrance name (e.g. "ראשי").`);
    }
  }
  const gates = errors.length === 0 ? parseAccessGates(rawJson) : DEFAULT_ACCESS_GATES;
  if (errors.length === 0) {
    if (!gates.some((g) => g.system === 'parking' && g.active)) {
      warnings.push('No active parking gates configured — parking requests will have no target gates.');
    }
    if (!gates.some((g) => g.system === 'intercom' && g.active)) {
      warnings.push('No active intercom gates configured — intercom requests will have no target gates.');
    }
  }
  return { gates, errors, warnings };
}

/** Validates an IANA timezone identifier (e.g., Asia/Jerusalem). */
export function isValidTimezone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Merges new production setup values with any existing `.env.local` entries,
 * preserving unknown keys and existing strong `AUTH_SECRET`/`CRON_SECRET` unless `rotateSecrets` is true,
 * and validates the result directly against `findProductionConfigProblems()`.
 */
export function buildProductionEnvMap(
  input: ProductionEnvInput,
  existingEnv: Record<string, string> = {}
): EnvBuildResult {
  const appUrl = assertSingleLine('NEXT_PUBLIC_APP_URL', input.appUrl).replace(/\/+$/, '');
  const googleEmail = assertSingleLine('GOOGLE_SERVICE_ACCOUNT_EMAIL', input.googleServiceAccountEmail);
  const googleKey = assertSingleLine('GOOGLE_PRIVATE_KEY', input.googlePrivateKeyEscaped);
  const sheetId = assertSingleLine('GOOGLE_SPREADSHEET_ID', input.googleSpreadsheetId);
  const driveId = assertSingleLine('GOOGLE_DRIVE_PHOTOS_FOLDER_ID', input.googleDrivePhotosFolderId);
  const emailFrom = assertSingleLine('EMAIL_FROM', input.emailFrom);

  const keepExistingAuth = !input.rotateSecrets && isStrongSecret(existingEnv.AUTH_SECRET, 32);
  const keepExistingCron = !input.rotateSecrets && isStrongSecret(existingEnv.CRON_SECRET, 24);
  const authSecret = keepExistingAuth ? existingEnv.AUTH_SECRET.trim() : generateAuthSecret();
  const cronSecret = keepExistingCron ? existingEnv.CRON_SECRET.trim() : generateCronSecret();

  const merged: Record<string, string> = {
    ...existingEnv,
    NEXT_PUBLIC_APP_URL: appUrl,
    AUTH_SECRET: authSecret,
    CRON_SECRET: cronSecret,
    DEMO_MODE: 'false',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: googleEmail,
    GOOGLE_PRIVATE_KEY: googleKey,
    GOOGLE_SPREADSHEET_ID: sheetId,
    GOOGLE_DRIVE_PHOTOS_FOLDER_ID: driveId,
    NUKI_API_TOKEN: assertSingleLine('NUKI_API_TOKEN', input.nukiApiToken ?? existingEnv.NUKI_API_TOKEN ?? ''),
    NUKI_SMARTLOCK_ID: assertSingleLine(
      'NUKI_SMARTLOCK_ID',
      input.nukiSmartlockId ?? existingEnv.NUKI_SMARTLOCK_ID ?? ''
    ),
    EMAIL_PROVIDER: input.emailProvider,
    EMAIL_FROM: emailFrom,
    RESEND_API_KEY:
      input.emailProvider === 'resend'
        ? assertSingleLine('RESEND_API_KEY', input.resendApiKey ?? existingEnv.RESEND_API_KEY ?? '')
        : existingEnv.RESEND_API_KEY ?? '',
    SMTP_HOST: assertSingleLine('SMTP_HOST', input.smtpHost ?? existingEnv.SMTP_HOST ?? 'smtp.gmail.com'),
    SMTP_PORT: assertSingleLine('SMTP_PORT', input.smtpPort ?? existingEnv.SMTP_PORT ?? '465'),
    SMTP_SECURE: assertSingleLine('SMTP_SECURE', input.smtpSecure ?? existingEnv.SMTP_SECURE ?? 'true'),
    SMTP_USER:
      input.emailProvider === 'smtp'
        ? assertSingleLine('SMTP_USER', input.smtpUser ?? existingEnv.SMTP_USER ?? '')
        : existingEnv.SMTP_USER ?? '',
    SMTP_PASS:
      input.emailProvider === 'smtp'
        ? assertSingleLine('SMTP_PASS', input.smtpPass ?? existingEnv.SMTP_PASS ?? '')
        : existingEnv.SMTP_PASS ?? '',
    WHATSAPP_PROVIDER: existingEnv.WHATSAPP_PROVIDER || 'disabled',
    UPSTASH_REDIS_REST_URL: assertSingleLine(
      'UPSTASH_REDIS_REST_URL',
      input.upstashUrl ?? existingEnv.UPSTASH_REDIS_REST_URL ?? ''
    ),
    UPSTASH_REDIS_REST_TOKEN: assertSingleLine(
      'UPSTASH_REDIS_REST_TOKEN',
      input.upstashToken ?? existingEnv.UPSTASH_REDIS_REST_TOKEN ?? ''
    ),
    RATE_LIMIT_STORE: input.rateLimitStore ?? 'auto',
    OTP_DAILY_GLOBAL_LIMIT: String(input.otpDailyGlobalLimit ?? Number(existingEnv.OTP_DAILY_GLOBAL_LIMIT || 80)),
  };

  // Never allow dev/E2E/build-phase bypasses in generated production config
  delete merged.RATE_LIMITS_DISABLED;
  delete merged.ALLOW_PUBLIC_DEMO;
  delete merged.GITHUB_PAGES;
  delete merged.NEXT_PHASE;

  const extraProblems: string[] = [];
  if (!/^https:\/\//i.test(appUrl)) {
    extraProblems.push('NEXT_PUBLIC_APP_URL must start with https:// in production.');
  }
  if (!googleEmail || !googleKey) {
    extraProblems.push('GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY are required.');
  }
  if (!driveId) {
    extraProblems.push('GOOGLE_DRIVE_PHOTOS_FOLDER_ID is required for private photo & proof storage.');
  }
  if (input.emailProvider === 'resend' && !merged.RESEND_API_KEY) {
    extraProblems.push('RESEND_API_KEY is required when EMAIL_PROVIDER=resend.');
  }
  if (input.emailProvider === 'smtp' && (!merged.SMTP_USER || !merged.SMTP_PASS)) {
    extraProblems.push('SMTP_USER and SMTP_PASS are required when EMAIL_PROVIDER=smtp.');
  }

  let configProblems: string[] = [];
  try {
    const parsed = parseConfig({ ...merged, NODE_ENV: 'production' });
    configProblems = findProductionConfigProblems(parsed, merged.DEMO_MODE);
  } catch (err) {
    if (err instanceof ConfigError) {
      configProblems = err.problems;
    } else {
      configProblems = [err instanceof Error ? err.message : String(err)];
    }
  }

  return {
    env: merged,
    problems: [...extraProblems, ...configProblems],
    rotatedAuthSecret: !keepExistingAuth,
    rotatedCronSecret: !keepExistingCron,
  };
}

/** Determines the safe default Nuki mode given token + optional keypad detection. */
export function resolveSetupNukiMode(params: {
  hasNukiCredentials: boolean;
  keypadPaired?: boolean;
}): NukiMode {
  if (!params.hasNukiCredentials) return 'disabled';
  if (params.keypadPaired === false) return 'app_invite';
  return 'keypad_pin';
}

const VALID_ENV_KEY_RE = /^[A-Z_][A-Z0-9_]*$/i;

function formatEnvValue(key: string, value: string): string {
  if (!VALID_ENV_KEY_RE.test(key)) {
    throw new Error(`Invalid environment variable key: "${key}"`);
  }
  const sanitized = assertSingleLine(key, value);
  if (key === 'GOOGLE_PRIVATE_KEY') {
    return `"${sanitized.replace(/"/g, '\\"')}"`;
  }
  if (/[\s#"'<>=$\\]/.test(sanitized)) {
    const escaped = sanitized
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\$/g, '\\$');
    return `"${escaped}"`;
  }
  return sanitized;
}

const ORDERED_ENV_KEYS = [
  'NEXT_PUBLIC_APP_URL',
  'AUTH_SECRET',
  'CRON_SECRET',
  'DEMO_MODE',
  'GOOGLE_SERVICE_ACCOUNT_EMAIL',
  'GOOGLE_PRIVATE_KEY',
  'GOOGLE_SPREADSHEET_ID',
  'GOOGLE_DRIVE_PHOTOS_FOLDER_ID',
  'NUKI_API_TOKEN',
  'NUKI_SMARTLOCK_ID',
  'EMAIL_PROVIDER',
  'EMAIL_FROM',
  'RESEND_API_KEY',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASS',
  'WHATSAPP_PROVIDER',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'RATE_LIMIT_STORE',
  'OTP_DAILY_GLOBAL_LIMIT',
];

/** Deterministically serializes an env map into a clean `.env.local` file. */
export function serializeEnvFile(env: Record<string, string>): string {
  const lines: string[] = [
    '# Generated by `npm run setup` — NEVER commit this file!',
    '',
  ];
  const emitted = new Set<string>();
  for (const key of ORDERED_ENV_KEYS) {
    if (key in env) {
      lines.push(`${key}=${formatEnvValue(key, env[key])}`);
      emitted.add(key);
    }
  }
  const extras = Object.keys(env)
    .filter((k) => !emitted.has(k) && VALID_ENV_KEY_RE.test(k))
    .sort();
  if (extras.length > 0) {
    lines.push('', '# Preserved custom variables');
    for (const key of extras) {
      lines.push(`${key}=${formatEnvValue(key, env[key])}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
