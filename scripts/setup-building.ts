import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import { Writable } from 'stream';
import { spawnSync } from 'child_process';
import { google } from 'googleapis';
import {
  checkGitIgnored,
  readEnvFile,
  writeSecretFileAtomic,
} from './lib/env';
import {
  assertSingleLine,
  buildProductionEnvMap,
  extractGoogleDriveFolderId,
  extractGoogleSpreadsheetId,
  isValidTimezone,
  maskSecret,
  parseGoogleServiceAccountJson,
  resolveSetupNukiMode,
  serializeEnvFile,
  validateSetupAdminInput,
} from '../src/lib/setup/helpers';
import { bootstrapGoogleSheet } from '../src/lib/sheets/bootstrap';
import { discoverNukiLocks } from '../src/lib/nuki/discover';
import type { NukiMode, OccupancyRole } from '../src/lib/types';

interface CliFlags {
  nonInteractive: boolean;
  help: boolean;
  skipVerify: boolean;
  rotateSecrets: boolean;
  appendAdmin: boolean;
  configureGhSecrets: boolean;
  selfHostedMemory: boolean;
  saJson?: string;
  sheet?: string;
  driveFolder?: string;
  buildingName?: string;
  timezone?: string;
  adminName?: string;
  adminApt?: string;
  adminEmail?: string;
  adminPhone?: string;
  adminRole?: OccupancyRole;
  appUrl?: string;
  emailProvider?: 'resend' | 'smtp';
  emailFrom?: string;
  resendKey?: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpUser?: string;
  smtpPass?: string;
  upstashUrl?: string;
  upstashToken?: string;
  nukiToken?: string;
  nukiLockId?: string;
}

function parseCliFlags(argv: string[]): CliFlags {
  const flags: CliFlags = {
    nonInteractive: false,
    help: false,
    skipVerify: false,
    rotateSecrets: false,
    appendAdmin: false,
    configureGhSecrets: false,
    selfHostedMemory: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    switch (arg) {
      case '-h':
      case '--help':
        flags.help = true;
        break;
      case '--non-interactive':
        flags.nonInteractive = true;
        break;
      case '--skip-verify':
        flags.skipVerify = true;
        break;
      case '--rotate-secrets':
        flags.rotateSecrets = true;
        break;
      case '--append-admin':
        flags.appendAdmin = true;
        break;
      case '--configure-gh-secrets':
        flags.configureGhSecrets = true;
        break;
      case '--self-hosted-memory':
        flags.selfHostedMemory = true;
        break;
      case '--sa-json':
        flags.saJson = next();
        break;
      case '--sheet':
        flags.sheet = next();
        break;
      case '--drive-folder':
        flags.driveFolder = next();
        break;
      case '--building-name':
        flags.buildingName = next();
        break;
      case '--timezone':
        flags.timezone = next();
        break;
      case '--admin-name':
        flags.adminName = next();
        break;
      case '--admin-apt':
        flags.adminApt = next();
        break;
      case '--admin-email':
        flags.adminEmail = next();
        break;
      case '--admin-phone':
        flags.adminPhone = next();
        break;
      case '--admin-role': {
        const val = next();
        if (val !== 'owner_resident' && val !== 'non_resident_owner') {
          throw new Error('--admin-role must be owner_resident or non_resident_owner');
        }
        flags.adminRole = val;
        break;
      }
      case '--app-url':
        flags.appUrl = next();
        break;
      case '--email-provider': {
        const val = next();
        if (val !== 'resend' && val !== 'smtp') {
          throw new Error('--email-provider must be resend or smtp');
        }
        flags.emailProvider = val;
        break;
      }
      case '--email-from':
        flags.emailFrom = next();
        break;
      case '--resend-key':
        flags.resendKey = next();
        break;
      case '--smtp-host':
        flags.smtpHost = next();
        break;
      case '--smtp-port':
        flags.smtpPort = next();
        break;
      case '--smtp-user':
        flags.smtpUser = next();
        break;
      case '--smtp-pass':
        flags.smtpPass = next();
        break;
      case '--upstash-url':
        flags.upstashUrl = next();
        break;
      case '--upstash-token':
        flags.upstashToken = next();
        break;
      case '--nuki-token':
        flags.nukiToken = next();
        break;
      case '--nuki-lock-id':
        flags.nukiLockId = next();
        break;
      default:
        throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
    }
  }
  return flags;
}

function printHelp() {
  console.log(`
Building Portal Interactive Setup Wizard (npm run setup)

Guides a committee admin through validating Google Sheets + Private Drive,
generating strong production secrets, writing .env.local (chmod 0600),
bootstrapping all 11 tabs + initial committee admin, and optionally pushing
GitHub Actions cron secrets via gh CLI.

Usage:
  npm run setup
  npm run setup -- --non-interactive --sa-json /path/to/key.json --sheet <ID|URL> \\
    --drive-folder <ID|URL> --building-name "בית האלון" --admin-name "מאיה לוי" \\
    --admin-apt "1א" --admin-email "vaad@example.com" --admin-phone "050-1234567" \\
    --app-url "https://portal.example.com" --email-provider smtp \\
    --smtp-user "vaad@gmail.com" --email-from "ועד הבית <vaad@gmail.com>"

Note: In --non-interactive mode, secrets (SMTP_PASS, RESEND_API_KEY, UPSTASH_REDIS_REST_TOKEN,
NUKI_API_TOKEN) can be supplied via environment variables instead of CLI flags to avoid ps/history exposure.

Options:
  --non-interactive       Skip prompts (requires values via flags, env, or existing .env.local)
  --sa-json <path>        Path to Google Cloud Service Account JSON key
  --sheet <id|url>        Google Spreadsheet ID or URL
  --drive-folder <id|url> Private Google Drive folder ID or URL
  --building-name <name>  Building display name (default: בית האלון)
  --timezone <iana>       IANA timezone (default: Asia/Jerusalem)
  --admin-name <name>     Initial committee admin full name
  --admin-apt <apt>       Initial committee admin apartment
  --admin-email <email>   Initial committee admin email
  --admin-phone <phone>   Initial committee admin Israeli/E.164 phone
  --admin-role <role>     owner_resident | non_resident_owner (default: owner_resident)
  --app-url <https-url>   Public HTTPS URL (e.g. https://your-app.vercel.app)
  --email-provider <p>    smtp | resend
  --email-from <header>   From header (e.g. "ועד הבית <vaad@gmail.com>")
  --resend-key <key>      Resend API key (or set RESEND_API_KEY env var)
  --smtp-host / --smtp-port / --smtp-user / --smtp-pass (or SMTP_PASS env var)
  --upstash-url / --upstash-token (or UPSTASH_REDIS_REST_TOKEN env var)
  --self-hosted-memory    Explicitly set RATE_LIMIT_STORE=memory (single VPS only; NOT Vercel)
  --nuki-token <token>    Optional Nuki Web API token (or NUKI_API_TOKEN env var)
  --nuki-lock-id <id>     Optional numeric Nuki Smart Lock ID
  --append-admin          Append admin row if Residents tab already has other residents
  --rotate-secrets        Force-regenerate AUTH_SECRET & CRON_SECRET (logs out active users!)
  --configure-gh-secrets  Also configure APP_URL & CRON_SECRET in GitHub Actions via gh CLI
  --skip-verify           Skip live Google Sheet / Drive API checks (offline env generation only)
`);
}

async function promptText(
  rl: readline.Interface | null,
  question: string,
  defaultVal = ''
): Promise<string> {
  if (!rl) return defaultVal;
  const suffix = defaultVal ? ` [${defaultVal}]` : '';
  const answer = (await rl.question(`${question}${suffix}: `)).trim();
  return answer || defaultVal;
}

/**
 * Prompts for a secret without ever displaying existing plaintext values or echoing typed characters to TTY.
 */
async function promptSecret(
  question: string,
  existingVal = ''
): Promise<string> {
  if (!process.stdin.isTTY) {
    return existingVal;
  }
  const suffix = existingVal ? ` [${maskSecret(existingVal)} — press Enter to keep]` : ' [leave blank to skip]';
  process.stdout.write(`${question}${suffix}: `);

  let muted = true;
  const mutedOut = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) {
        process.stdout.write(chunk, encoding);
      }
      callback();
    },
  });

  const secretRl = readline.createInterface({
    input: process.stdin,
    output: mutedOut,
    terminal: true,
  });
  try {
    muted = true;
    const answer = (await secretRl.question('')).trim();
    process.stdout.write('\n');
    return answer || existingVal;
  } finally {
    secretRl.close();
  }
}

async function promptYesNo(
  rl: readline.Interface | null,
  question: string,
  defaultYes = false
): Promise<boolean> {
  if (!rl) return defaultYes;
  const hint = defaultYes ? '[Y/n]' : '[y/N]';
  const answer = (await rl.question(`${question} ${hint}: `)).trim().toLowerCase();
  if (!answer) return defaultYes;
  return answer === 'y' || answer === 'yes' || answer === 'כן';
}

function getGhRepoNameWithOwner(): string | null {
  const res = spawnSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], {
    shell: false,
    encoding: 'utf8',
  });
  if (res.status !== 0) return null;
  return res.stdout.trim() || null;
}

function setGhSecretViaStdin(repo: string, name: string, value: string): { ok: boolean; error?: string } {
  const res = spawnSync('gh', ['secret', 'set', name, '--repo', repo], {
    input: value,
    shell: false,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    return { ok: false, error: (res.stderr || res.stdout || 'gh secret set failed').trim() };
  }
  return { ok: true };
}

async function verifyGoogleAccess(params: {
  clientEmail: string;
  privateKeyRaw: string;
  spreadsheetId: string;
  driveFolderId: string;
}): Promise<{
  sheets: ReturnType<typeof google.sheets>;
  spreadsheetTitle: string;
  driveFolderName: string;
  drivePrivacyVerified: boolean;
}> {
  const sheetsAuth = new google.auth.JWT({
    email: params.clientEmail,
    key: params.privateKeyRaw,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const driveAuth = new google.auth.JWT({
    email: params.clientEmail,
    key: params.privateKeyRaw,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });
  const sheets = google.sheets({ version: 'v4', auth: sheetsAuth });
  const drive = google.drive({ version: 'v3', auth: driveAuth });

  let spreadsheetTitle = '';
  try {
    const meta = await sheets.spreadsheets.get({ spreadsheetId: params.spreadsheetId });
    spreadsheetTitle = meta.data.properties?.title || params.spreadsheetId;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Cannot access Google Spreadsheet (${params.spreadsheetId}): ${msg}\n` +
        `→ Share the Google Sheet with "${params.clientEmail}" as Editor and ensure Google Sheets API is enabled.`
    );
  }

  let driveFolderName = '';
  let drivePrivacyVerified = false;
  try {
    const folder = await drive.files.get({
      fileId: params.driveFolderId,
      fields: 'id,name,mimeType,capabilities(canAddChildren),permissions(type)',
      supportsAllDrives: true,
    });
    if (folder.data.mimeType !== 'application/vnd.google-apps.folder') {
      throw new Error(
        `GOOGLE_DRIVE_PHOTOS_FOLDER_ID (${params.driveFolderId}) is not a Google Drive folder (mimeType=${folder.data.mimeType}).`
      );
    }
    if (!folder.data.capabilities?.canAddChildren) {
      throw new Error(
        `Service Account "${params.clientEmail}" does NOT have Editor (canAddChildren) permission on Drive folder "${folder.data.name}".`
      );
    }

    let perms = folder.data.permissions;
    if (!Array.isArray(perms) || perms.length === 0) {
      try {
        const listed = await drive.permissions.list({
          fileId: params.driveFolderId,
          fields: 'permissions(type,role)',
          supportsAllDrives: true,
        });
        perms = listed.data.permissions ?? undefined;
      } catch {
        perms = undefined;
      }
    }

    if (Array.isArray(perms) && perms.length > 0) {
      const publicPerm = perms.find((p) => p.type === 'anyone' || p.type === 'domain');
      if (publicPerm) {
        throw new Error(
          `SECURITY WARNING: Drive folder "${folder.data.name}" has a "${publicPerm.type}" sharing permission! Remove public/domain sharing so resident photos & proofs remain private.`
        );
      }
      drivePrivacyVerified = true;
    }

    driveFolderName = folder.data.name || params.driveFolderId;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes('SECURITY WARNING') ||
      msg.includes('not a Google Drive folder') ||
      msg.includes('canAddChildren')
    ) {
      throw new Error(msg);
    }
    throw new Error(
      `Cannot access Private Drive Folder (${params.driveFolderId}): ${msg}\n` +
        `→ Share the private Drive folder with "${params.clientEmail}" as Editor and ensure Google Drive API is enabled.`
    );
  }

  return { sheets, spreadsheetTitle, driveFolderName, drivePrivacyVerified };
}

async function main() {
  const flags = parseCliFlags(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }

  const envPath = path.join(process.cwd(), '.env.local');
  const ignoreStatus = checkGitIgnored(envPath);
  if (ignoreStatus.inGitRepo && !ignoreStatus.ignored) {
    throw new Error('Refusing to write .env.local because it is NOT ignored by .gitignore!');
  }

  const existingEnv = readEnvFile(envPath);
  const createRl = () =>
    flags.nonInteractive
      ? null
      : readline.createInterface({ input: process.stdin, output: process.stdout });

  let rl = createRl();

  try {
    console.log('\n=== Building Portal Setup Wizard (פורטל הבניין) ===\n');

    // 1. Google Service Account
    let saEmail = existingEnv.GOOGLE_SERVICE_ACCOUNT_EMAIL || '';
    let saKeyEscaped = existingEnv.GOOGLE_PRIVATE_KEY || '';
    let saKeyRaw = saKeyEscaped.replace(/\\n/g, '\n');

    const saPathInput =
      flags.saJson ??
      (await promptText(
        rl,
        'Path to Google Service Account JSON file (leave blank to reuse existing .env.local key)',
        ''
      ));

    if (saPathInput) {
      const resolvedSa = path.resolve(saPathInput);
      if (!fs.existsSync(resolvedSa)) {
        throw new Error(`Service Account JSON file not found: ${resolvedSa}`);
      }
      const saGitCheck = checkGitIgnored(resolvedSa);
      if (saGitCheck.inGitRepo && !saGitCheck.ignored) {
        console.warn(
          `\n⚠️  WARNING: "${resolvedSa}" is inside this git repository and NOT ignored by .gitignore! Move or delete it immediately after setup.\n`
        );
      }
      const parsedSa = parseGoogleServiceAccountJson(fs.readFileSync(resolvedSa, 'utf8'));
      saEmail = parsedSa.clientEmail;
      saKeyEscaped = parsedSa.privateKeyEscaped;
      saKeyRaw = parsedSa.privateKeyRaw;
      console.log(`✓ Loaded Service Account: ${saEmail}`);
    } else if (!saEmail || !saKeyEscaped) {
      throw new Error(
        'Google Service Account credentials are required (pass --sa-json <path> or configure GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_PRIVATE_KEY).'
      );
    }

    // 2. Google Sheet & Private Drive Folder
    const sheetRaw =
      flags.sheet ??
      (await promptText(
        rl,
        'Google Spreadsheet URL or ID (shared with Service Account as Editor)',
        existingEnv.GOOGLE_SPREADSHEET_ID || ''
      ));
    const spreadsheetId = extractGoogleSpreadsheetId(sheetRaw);
    if (!spreadsheetId) {
      throw new Error(`Could not extract a valid Google Spreadsheet ID from "${sheetRaw}".`);
    }

    const driveRaw =
      flags.driveFolder ??
      (await promptText(
        rl,
        'Private Google Drive Folder URL or ID (shared with Service Account as Editor)',
        existingEnv.GOOGLE_DRIVE_PHOTOS_FOLDER_ID || ''
      ));
    const driveFolderId = extractGoogleDriveFolderId(driveRaw);
    if (!driveFolderId) {
      throw new Error(`Could not extract a valid Google Drive Folder ID from "${driveRaw}".`);
    }

    // 3. Building & Committee Admin details
    const buildingName = assertSingleLine(
      'Building name',
      flags.buildingName ?? (await promptText(rl, 'Building display name (Hebrew/English)', 'בית האלון'))
    );
    if (!buildingName) {
      throw new Error('Building display name cannot be empty.');
    }
    const timezone = flags.timezone ?? (await promptText(rl, 'Building IANA timezone', 'Asia/Jerusalem'));
    if (!isValidTimezone(timezone)) {
      throw new Error(`Invalid IANA timezone: "${timezone}"`);
    }

    const adminName = flags.adminName ?? (await promptText(rl, 'Committee Admin full name', 'ועד הבית'));
    const adminApt = flags.adminApt ?? (await promptText(rl, 'Committee Admin apartment (e.g. 1א or 12)', '1א'));
    const adminEmail = flags.adminEmail ?? (await promptText(rl, 'Committee Admin email', ''));
    const adminPhone =
      flags.adminPhone ?? (await promptText(rl, 'Committee Admin Israeli phone (e.g. 050-1234567)', ''));
    const adminRoleRaw =
      flags.adminRole ??
      (await promptText(
        rl,
        'Committee Admin role (owner_resident | non_resident_owner)',
        'owner_resident'
      ));
    if (adminRoleRaw !== 'owner_resident' && adminRoleRaw !== 'non_resident_owner') {
      throw new Error(`Invalid admin role "${adminRoleRaw}". Expected owner_resident or non_resident_owner.`);
    }

    const validatedAdmin = validateSetupAdminInput({
      fullName: adminName,
      apartment: adminApt,
      email: adminEmail,
      phone: adminPhone,
      occupancyRole: adminRoleRaw,
    });

    // 4. App URL & Email provider
    const existingHttpsUrl = existingEnv.NEXT_PUBLIC_APP_URL?.startsWith('https://')
      ? existingEnv.NEXT_PUBLIC_APP_URL
      : '';
    const appUrl =
      flags.appUrl ??
      (flags.nonInteractive
        ? existingHttpsUrl
        : await promptText(
            rl,
            'Public HTTPS App URL (e.g. https://your-building.vercel.app)',
            existingHttpsUrl || 'https://clubroom-booking.vercel.app'
          ));
    if (!appUrl) {
      throw new Error('Public HTTPS --app-url is required in --non-interactive mode.');
    }

    const emailProviderRaw =
      flags.emailProvider ??
      (await promptText(
        rl,
        'Email provider ("smtp" for Gmail App Password [$0] or "resend")',
        existingEnv.EMAIL_PROVIDER === 'resend' ? 'resend' : 'smtp'
      ));
    if (emailProviderRaw !== 'resend' && emailProviderRaw !== 'smtp') {
      throw new Error(`Invalid email provider "${emailProviderRaw}". Expected "smtp" or "resend".`);
    }
    const emailProvider: 'resend' | 'smtp' = emailProviderRaw;

    let resendApiKey = flags.resendKey ?? process.env.RESEND_API_KEY ?? existingEnv.RESEND_API_KEY ?? '';
    let smtpHost = flags.smtpHost ?? existingEnv.SMTP_HOST ?? 'smtp.gmail.com';
    let smtpPort = flags.smtpPort ?? existingEnv.SMTP_PORT ?? '465';
    let smtpUser = flags.smtpUser ?? existingEnv.SMTP_USER ?? '';
    let smtpPass = flags.smtpPass ?? process.env.SMTP_PASS ?? existingEnv.SMTP_PASS ?? '';

    // Prompt SMTP_USER BEFORE EMAIL_FROM so default EMAIL_FROM aligns with the sending Gmail account (avoids DMARC mismatch)
    if (emailProvider === 'smtp') {
      if (!flags.smtpHost && rl) smtpHost = await promptText(rl, 'SMTP host', smtpHost);
      if (!flags.smtpPort && rl) smtpPort = await promptText(rl, 'SMTP port', smtpPort);
      if (!flags.smtpUser && rl) {
        smtpUser = await promptText(
          rl,
          'SMTP username (shared building Gmail address)',
          smtpUser || validatedAdmin.email
        );
      }
      if (!flags.smtpPass && !flags.nonInteractive) {
        rl?.close();
        smtpPass = await promptSecret('SMTP App Password (16-char Google App Password)', smtpPass);
        rl = createRl();
      }
    } else if (!flags.resendKey && !flags.nonInteractive) {
      rl?.close();
      resendApiKey = await promptSecret('Resend API Key', resendApiKey);
      rl = createRl();
    }

    const defaultFromEmail = emailProvider === 'smtp' ? smtpUser || validatedAdmin.email : validatedAdmin.email;
    const emailFrom =
      flags.emailFrom ??
      (await promptText(
        rl,
        'Email From header',
        existingEnv.EMAIL_FROM || `${buildingName} <${defaultFromEmail}>`
      ));

    // 5. Upstash Redis / Rate Limit Store
    let upstashUrl =
      flags.upstashUrl ??
      process.env.UPSTASH_REDIS_REST_URL ??
      existingEnv.UPSTASH_REDIS_REST_URL ??
      existingEnv.KV_REST_API_URL ??
      '';
    let upstashToken =
      flags.upstashToken ??
      process.env.UPSTASH_REDIS_REST_TOKEN ??
      existingEnv.UPSTASH_REDIS_REST_TOKEN ??
      existingEnv.KV_REST_API_TOKEN ??
      '';
    let rateLimitStore: 'auto' | 'memory' | 'upstash' = flags.selfHostedMemory ? 'memory' : 'auto';

    if (!flags.selfHostedMemory && !flags.upstashUrl && rl) {
      const hasUpstash = await promptYesNo(
        rl,
        'Do you already have Upstash Redis REST credentials (recommended for Vercel)?',
        Boolean(upstashUrl)
      );
      if (hasUpstash) {
        upstashUrl = await promptText(rl, 'UPSTASH_REDIS_REST_URL', upstashUrl);
        rl.close();
        upstashToken = await promptSecret('UPSTASH_REDIS_REST_TOKEN', upstashToken);
        rl = createRl();
      } else {
        const singleServer = await promptYesNo(
          rl,
          'Are you self-hosting on a SINGLE Node.js server (NOT Vercel)? Only then can RATE_LIMIT_STORE=memory be used.',
          false
        );
        if (singleServer) rateLimitStore = 'memory';
      }
    }

    // 6. Optional Nuki Smart Lock discovery
    let nukiToken = flags.nukiToken ?? process.env.NUKI_API_TOKEN ?? existingEnv.NUKI_API_TOKEN ?? '';
    let nukiLockId = flags.nukiLockId ?? existingEnv.NUKI_SMARTLOCK_ID ?? '';
    let detectedKeypadPaired: boolean | undefined;

    if (!flags.nukiToken && rl) {
      const configureNuki = await promptYesNo(
        rl,
        'Configure Nuki Smart Lock for the Club Room now?',
        Boolean(nukiToken)
      );
      if (configureNuki) {
        rl.close();
        nukiToken = await promptSecret('NUKI_API_TOKEN', nukiToken);
        rl = createRl();
      } else {
        nukiToken = '';
        nukiLockId = '';
      }
    }

    if (nukiLockId && !/^\d+$/.test(nukiLockId.trim())) {
      throw new Error(`Invalid NUKI_SMARTLOCK_ID "${nukiLockId}": must be numeric.`);
    }

    if (nukiToken && !flags.skipVerify) {
      try {
        console.log('Probing Nuki Web API...');
        const locks = await discoverNukiLocks(nukiToken);
        if (locks.length === 0) {
          console.warn('⚠️  No Nuki Smart Locks found on this Nuki Web account.');
        } else {
          for (const lock of locks) {
            console.log(
              `  • ID ${lock.smartlockId} — "${lock.name}" (${lock.online ? 'Online' : 'Offline'}, ${
                lock.keypadPaired ? 'Keypad paired' : 'No keypad → app_invite'
              }${lock.batteryCharge !== null ? `, Battery ${lock.batteryCharge}%` : ''})`
            );
          }
          if (!nukiLockId) {
            const defaultLock = String(locks[0].smartlockId);
            nukiLockId = rl ? await promptText(rl, 'Select NUKI_SMARTLOCK_ID', defaultLock) : defaultLock;
          }
          if (nukiLockId && !/^\d+$/.test(nukiLockId.trim())) {
            throw new Error(`Invalid NUKI_SMARTLOCK_ID "${nukiLockId}": must be numeric.`);
          }
          const matched = locks.find((l) => String(l.smartlockId) === nukiLockId.trim());
          if (!matched) {
            const msg = `NUKI_SMARTLOCK_ID "${nukiLockId}" was not found among locks on this Nuki Web account.`;
            if (flags.nonInteractive) throw new Error(msg);
            console.warn(`⚠️  ${msg}`);
          } else {
            detectedKeypadPaired = matched.keypadPaired;
            if (!matched.keypadPaired) {
              console.warn(
                '⚠️  Selected Nuki lock has NO paired keypad — seeding Settings.nuki_mode = "app_invite".'
              );
            }
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('NUKI_SMARTLOCK_ID')) throw new Error(msg);
        console.warn(`⚠️  Nuki probe failed: ${msg}`);
      }
    } else if (nukiToken && !nukiLockId) {
      console.warn(
        '⚠️  NUKI_API_TOKEN was provided without NUKI_SMARTLOCK_ID; seeding Settings.nuki_mode = "disabled" until a lock ID is set.'
      );
    }

    const nukiMode: NukiMode = resolveSetupNukiMode({
      hasNukiCredentials: Boolean(nukiToken && nukiLockId),
      keypadPaired: detectedKeypadPaired,
    });

    // 7. Build & validate production env
    const built = buildProductionEnvMap(
      {
        appUrl,
        googleServiceAccountEmail: saEmail,
        googlePrivateKeyEscaped: saKeyEscaped,
        googleSpreadsheetId: spreadsheetId,
        googleDrivePhotosFolderId: driveFolderId,
        emailProvider,
        emailFrom,
        resendApiKey,
        smtpHost,
        smtpPort,
        smtpUser,
        smtpPass,
        upstashUrl,
        upstashToken,
        rateLimitStore,
        nukiApiToken: nukiToken,
        nukiSmartlockId: nukiLockId,
        rotateSecrets: flags.rotateSecrets,
      },
      existingEnv
    );

    // 8. Verify Google Sheet + Private Drive access & bootstrap 11 tabs
    if (!flags.skipVerify) {
      console.log('\nVerifying Google Sheet & Private Drive Folder access...');
      const { sheets, spreadsheetTitle, driveFolderName, drivePrivacyVerified } =
        await verifyGoogleAccess({
          clientEmail: saEmail,
          privateKeyRaw: saKeyRaw,
          spreadsheetId,
          driveFolderId,
        });
      console.log(`✓ Google Sheet accessible: "${spreadsheetTitle}"`);
      if (drivePrivacyVerified) {
        console.log(`✓ Private Drive Folder accessible & private: "${driveFolderName}"`);
      } else {
        console.log(`✓ Drive Folder accessible (Editor): "${driveFolderName}"`);
        console.warn(
          '⚠️  Drive API did not expose folder sharing permissions under `drive.file` scope — verify manually in Google Drive that General Access is set to "Restricted".'
        );
      }

      console.log('\nInitializing 11 Google Sheet tabs...');
      const boot = await bootstrapGoogleSheet(sheets, spreadsheetId, {
        buildingName,
        timezone,
        nukiMode,
        admin: validatedAdmin,
        appendAdminIfMissing: flags.appendAdmin,
      });
      if (boot.createdTabs.length > 0) {
        console.log(`✓ Created tabs: ${boot.createdTabs.join(', ')}`);
      }
      console.log(`✓ Verified headers on all ${boot.ensuredHeaders.length} tabs`);
      console.log(
        boot.seededSettings
          ? `✓ Seeded Settings (building="${buildingName}", nuki_mode="${nukiMode}")`
          : '• Preserved existing Settings tab (not overwritten)'
      );
      if (boot.seededCheckpoints) console.log('✓ Seeded default PhotoCheckpoints');
      if (boot.seededTexts) console.log('✓ Seeded editable Hebrew Texts');
      if (boot.adminAction === 'kept_existing') {
        console.log(
          '• Preserved existing Residents tab (pass --append-admin to add another committee admin).'
        );
      } else {
        console.log(
          `✓ Committee Admin action: ${boot.adminAction} (${validatedAdmin.email}, ${validatedAdmin.phoneE164})`
        );
      }
      if (boot.seededAdminApartment) {
        console.log(`✓ Seeded Apartments row for unit "${validatedAdmin.apartment}"`);
      }
    }

    // 9. Backup existing .env.local (0600) and atomically write updated .env.local (0600)
    if (fs.existsSync(envPath)) {
      const backupPath = `${envPath}.bak.${Date.now()}`;
      writeSecretFileAtomic(backupPath, fs.readFileSync(envPath, 'utf8'));
      console.log(`\n✓ Backed up previous .env.local -> ${path.basename(backupPath)} (chmod 0600)`);
    }
    writeSecretFileAtomic(envPath, serializeEnvFile(built.env));
    console.log('✓ Wrote .env.local atomically (chmod 0600, gitignored)');

    // 10. Optional GitHub Actions cron secrets via stdin (zero argv leak)
    const shouldPushGh =
      flags.configureGhSecrets ||
      (rl
        ? await promptYesNo(
            rl,
            'Configure GitHub Actions cron secrets (APP_URL, CRON_SECRET) via gh CLI now?',
            false
          )
        : false);

    if (shouldPushGh) {
      const repo = getGhRepoNameWithOwner();
      if (!repo) {
        console.warn('⚠️  Could not detect GitHub repository via `gh repo view`. Skipping gh secret setup.');
      } else {
        const confirmedRepo =
          flags.nonInteractive ||
          (await promptYesNo(rl, `Push APP_URL & CRON_SECRET to GitHub repository "${repo}"?`, true));
        if (confirmedRepo) {
          const r1 = setGhSecretViaStdin(repo, 'APP_URL', built.env.NEXT_PUBLIC_APP_URL);
          const r2 = setGhSecretViaStdin(repo, 'CRON_SECRET', built.env.CRON_SECRET);
          if (r1.ok && r2.ok) {
            console.log(`✓ Set GitHub Actions secrets APP_URL & CRON_SECRET on ${repo}`);
          } else {
            console.warn(`⚠️  gh secret set error: ${r1.error || r2.error}`);
          }
        }
      }
    }

    // 11. Masked Production Readiness Checklist (ZERO raw secrets echoed)
    console.log('\n=== Production Readiness Summary ===');
    console.log(`• NEXT_PUBLIC_APP_URL : ${built.env.NEXT_PUBLIC_APP_URL}`);
    console.log(`• DEMO_MODE           : ${built.env.DEMO_MODE}`);
    console.log(
      `• AUTH_SECRET         : ${maskSecret(built.env.AUTH_SECRET)} ${
        built.rotatedAuthSecret ? '(newly generated)' : '(preserved)'
      }`
    );
    console.log(
      `• CRON_SECRET         : ${maskSecret(built.env.CRON_SECRET)} ${
        built.rotatedCronSecret ? '(newly generated)' : '(preserved)'
      }`
    );
    console.log(`• GOOGLE_SHEET        : https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`);
    console.log(`• DRIVE_FOLDER_ID     : ${driveFolderId}`);
    console.log(`• EMAIL_PROVIDER      : ${built.env.EMAIL_PROVIDER} (${built.env.EMAIL_FROM})`);
    console.log(`• NUKI_MODE           : ${nukiMode}`);
    console.log(
      `• RATE_LIMIT_STORE    : ${built.env.UPSTASH_REDIS_REST_URL ? 'upstash' : built.env.RATE_LIMIT_STORE}`
    );

    if (built.problems.length === 0) {
      console.log(
        '\n✅ PASS: Configuration passes all production safety checks (`findProductionConfigProblems`).'
      );
    } else {
      console.log('\n⚠️  PENDING BEFORE VERCEL DEPLOY (server will refuse to start until resolved):');
      for (const p of built.problems) {
        console.log(`   - ${p}`);
      }
    }

    console.log('\nNext steps for Vercel Hobby ($0/mo) & Va\'ad Bayit onboarding:');
    console.log('  1. Import this repo in Vercel -> Storage -> Marketplace -> Upstash for Redis (Free).');
    console.log('  2. Copy environment variables from your local .env.local into Vercel Project Settings.');
    console.log('  3. Deploy & sign in at /login using your committee admin email.');
    console.log('  4. Open /admin -> "דירות ודיירים" to bulk-import all building apartments before inviting residents to /register.');
    console.log('  5. Open /admin -> verify/customize PalGate gates & Lobby Intercom entrances in Settings (`access_gates_json`).\n');
  } finally {
    rl?.close();
  }
}

main().catch((err) => {
  console.error('\nSetup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
