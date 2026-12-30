import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import { google, type drive_v3, type sheets_v4 } from 'googleapis';
import {
  checkGitIgnored,
  loadEnvFile,
  writeSecretFileAtomic,
} from './lib/env';
import {
  ALL_TAB_ORDER,
  classifyArchivePlan,
  parseArchiveArgs,
  runArchiveWorkflow,
  sanitizeArchiveResultForJson,
  verifyBackupSnapshot,
  type ArchiveGateway,
  type ArchiveWorkflowResult,
  type RedactedArchiveSnapshot,
  type SheetSnapshotData,
  type SheetTabName,
} from '../src/lib/sheets/archive';
import { SHEET_TABS, auditToRow, getTabLastCol } from '../src/lib/sheets/schema';
import { UpstashRateLimitStore, withDistributedLock } from '../src/lib/security/rate-limit';

function printHelp() {
  console.log(`
Yearly Google Sheet Archive & Prune Tool (npm run sheet:archive)

Creates a verified, privacy-redacted full 12-tab backup snapshot BEFORE pruning
only closed historical rows from Bookings, ResourceLoans, InspectionPhotos,
RegistrationRequests, AuditLog (and optionally old revoked/rejected AccessCredentials).

Live master tabs (Residents, Apartments, active/pending AccessCredentials,
Settings, PhotoCheckpoints, Texts) are NEVER pruned.

Usage:
  npm run sheet:archive                                       # Safe dry-run preview (last year, 90d retention)
  npm run sheet:archive -- --year 2026 --retain-days 90       # Dry-run for specific year
  npm run sheet:archive -- --year 2026 --apply                # Execute with preview + confirmation
  npm run sheet:archive -- --year 2026 --apply --confirm-spreadsheet=<ID>
  npm run sheet:archive -- --year 2026 --apply --archive-spreadsheet-id <ARCHIVE_SHEET_ID_OR_URL>

Options:
  --dry-run                         Preview counts & safety holdbacks without mutating (default)
  --apply                           Execute backup + in-place pruning
  --year <YYYY>                     Upper-bound archive year (default: previous calendar year)
  --retain-days <N>                 Keep at least the last N days (default: 90, floor: 35)
  --prune-credentials               Opt-in: also prune revoked/rejected AccessCredentials (>= 90d old)
  --archive-spreadsheet-id <ID|URL> Optional: write full sanitized snapshot to a human-created Google Sheet
  --confirm-spreadsheet=<ID>        Non-interactive confirmation matching GOOGLE_SPREADSHEET_ID
  --output-dir <path>               Local backup directory (default: .archives, must be gitignored)
  --allow-unlocked                  Allow --apply without Upstash distributed locks (use off-peak only)
  --force                           Override current-year, <35-day retention, or non-empty archive sheet guardrails
  --json                            Output sanitized (PII/PIN-free) machine-readable JSON summary
`);
}

/** Full-content SHA-256 fingerprint over all 12 tabs so even in-place cell edits abort cleanly. */
function buildSnapshotFingerprint(snapshot: SheetSnapshotData): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(snapshot.tabs), 'utf8')
    .digest('hex');
}

async function readAllTabs(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string
): Promise<{ snapshot: SheetSnapshotData; existingTitles: Set<string> }> {
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const spreadsheetTitle = meta.data.properties?.title || spreadsheetId;
  const existingTitles = new Set(
    (meta.data.sheets ?? []).map((s) => s.properties?.title).filter(Boolean) as string[]
  );

  const presentTabs = ALL_TAB_ORDER.filter((t) => existingTitles.has(t));
  const tabs = {} as Record<SheetTabName, string[][]>;
  for (const t of ALL_TAB_ORDER) tabs[t] = [];

  if (presentTabs.length > 0) {
    const res = await sheets.spreadsheets.values.batchGet({
      spreadsheetId,
      ranges: presentTabs.map((t) => `${t}!A2:${getTabLastCol(t)}`),
    });
    const valueRanges = res.data.valueRanges ?? [];
    presentTabs.forEach((tab, idx) => {
      tabs[tab] = (valueRanges[idx]?.values ?? []).map((r) => r.map((c) => String(c ?? '')));
    });
  }

  return {
    snapshot: { spreadsheetId, spreadsheetTitle, tabs },
    existingTitles,
  };
}

/**
 * Pre-flight checks the optional `--archive-spreadsheet-id` BEFORE acquiring locks or mutating live data:
 * verifies Editor/read access and confirms no existing data will be overwritten unless `--force` is set.
 */
async function preflightArchiveSpreadsheet(
  sheets: sheets_v4.Sheets,
  archiveSpreadsheetId: string,
  force: boolean
): Promise<{ title: string }> {
  let meta: sheets_v4.Schema$Spreadsheet;
  try {
    const res = await sheets.spreadsheets.get({ spreadsheetId: archiveSpreadsheetId });
    meta = res.data;
  } catch (err) {
    throw new Error(
      `Cannot access --archive-spreadsheet-id (${archiveSpreadsheetId}): ${
        err instanceof Error ? err.message : String(err)
      }\n→ Create a blank Google Sheet in Drive and share it with GOOGLE_SERVICE_ACCOUNT_EMAIL as Editor.`
    );
  }

  const existingTitles = new Set(
    (meta.sheets ?? []).map((s) => s.properties?.title).filter(Boolean) as string[]
  );
  if (!force) {
    const tabsToProbe = ALL_TAB_ORDER.filter((t) => existingTitles.has(t));
    if (tabsToProbe.length > 0) {
      const probe = await sheets.spreadsheets.values.batchGet({
        spreadsheetId: archiveSpreadsheetId,
        ranges: tabsToProbe.map((t) => `${t}!A2:B2`),
      });
      const hasExistingData = (probe.data.valueRanges ?? []).some((r) =>
        (r.values ?? []).some((row) => row.some(Boolean))
      );
      if (hasExistingData) {
        throw new Error(
          `Archive spreadsheet "${meta.properties?.title || archiveSpreadsheetId}" (${archiveSpreadsheetId}) already contains data. Use a fresh blank spreadsheet or pass --force to overwrite.`
        );
      }
    }
  }
  return { title: meta.properties?.title || archiveSpreadsheetId };
}

async function writeArchiveToGoogleSheet(
  sheets: sheets_v4.Sheets,
  archiveSpreadsheetId: string,
  snapshot: RedactedArchiveSnapshot,
  force = false
): Promise<void> {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: archiveSpreadsheetId });
  const sheetByTitle = new Map<string, { sheetId: number; rowCount: number; columnCount: number }>();
  for (const s of meta.data.sheets ?? []) {
    const title = s.properties?.title;
    const sheetId = s.properties?.sheetId;
    if (title && typeof sheetId === 'number') {
      sheetByTitle.set(title, {
        sheetId,
        rowCount: s.properties?.gridProperties?.rowCount ?? 1000,
        columnCount: s.properties?.gridProperties?.columnCount ?? 26,
      });
    }
  }

  const structureRequests: sheets_v4.Schema$Request[] = [];
  for (const tab of ALL_TAB_ORDER) {
    const neededRows = Math.max(1000, (snapshot.tabs[tab]?.length ?? 0) + 10);
    const neededCols = Math.max(26, snapshot.headers[tab]?.length ?? 26);
    const existing = sheetByTitle.get(tab);
    if (!existing) {
      structureRequests.push({
        addSheet: {
          properties: {
            title: tab,
            gridProperties: { frozenRowCount: 1, rowCount: neededRows, columnCount: neededCols },
          },
        },
      });
    } else if (existing.rowCount < neededRows || existing.columnCount < neededCols) {
      structureRequests.push({
        updateSheetProperties: {
          properties: {
            sheetId: existing.sheetId,
            gridProperties: {
              rowCount: Math.max(existing.rowCount, neededRows),
              columnCount: Math.max(existing.columnCount, neededCols),
            },
          },
          fields: 'gridProperties.rowCount,gridProperties.columnCount',
        },
      });
    }
  }

  if (structureRequests.length > 0) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: archiveSpreadsheetId,
      requestBody: { requests: structureRequests },
    });
  }

  // When overwriting an existing archive sheet with --force, clear old data first so shorter tabs leave no stale tails
  if (force) {
    const existingPresent = ALL_TAB_ORDER.filter((t) => sheetByTitle.has(t));
    if (existingPresent.length > 0) {
      await sheets.spreadsheets.values.batchClear({
        spreadsheetId: archiveSpreadsheetId,
        requestBody: { ranges: existingPresent.map((t) => `${t}!A2:${getTabLastCol(t)}`) },
      });
    }
  }

  // Write headers + sanitized rows across all 12 tabs in one batchUpdate (0 SA Drive quota!)
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: archiveSpreadsheetId,
    requestBody: {
      valueInputOption: 'RAW',
      data: ALL_TAB_ORDER.map((tab) => ({
        range: `${tab}!A1`,
        values: [[...snapshot.headers[tab]], ...snapshot.tabs[tab]],
      })),
    },
  });
}

async function deleteDriveProofDirectly(
  drive: drive_v3.Drive,
  fileId: string
): Promise<boolean> {
  try {
    await drive.files.delete({ fileId, supportsAllDrives: true });
    return true;
  } catch (err) {
    const status = (err as { code?: number; response?: { status?: number } })?.code ??
      (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) return true;
    return false;
  }
}

function printHumanReport(result: ArchiveWorkflowResult) {
  const { plan } = result;
  console.log(`\n=== Yearly Sheet Archive Report (${result.dryRun ? 'DRY RUN — NO CHANGES' : 'APPLIED'}) ===`);
  console.log(`Year upper-bound : ${plan.year}`);
  console.log(`Retain floor     : ${plan.retainDays} days`);
  console.log(`Effective cutoff : ${plan.cutoffIso}`);
  console.log(`Prune credentials: ${plan.pruneCredentials ? 'YES (revoked/rejected >= 90d)' : 'NO (opt-in)'}`);
  console.log('Master tabs      : Residents, Apartments, Settings, PhotoCheckpoints, Texts (UNTOUCHED)\n');

  console.log('Tab                    | Before | Pruned | Kept');
  console.log('-----------------------+--------+--------+------');
  for (const [tab, s] of Object.entries(plan.summary)) {
    console.log(
      `${tab.padEnd(22)} | ${String(s.before).padStart(6)} | ${String(s.pruned).padStart(6)} | ${String(s.kept).padStart(4)}`
    );
  }
  console.log('-----------------------+--------+--------+------');
  console.log(`Total rows to prune    : ${plan.totalPruned}`);

  const sk = plan.skippedSafety;
  const heldTotal =
    sk.nukiNotTerminal +
    sk.photosUnreviewedOrFlagged +
    sk.bookingOverduePhotos +
    sk.bookingInvalidDate +
    sk.requestUnpurgedProof +
    sk.credentialDriftWindow +
    sk.credentialReferencedByRequest +
    sk.auditKeptForBookingOrLease;

  if (heldTotal > 0) {
    console.log('\nSafety Holdbacks (preserved intentionally):');
    if (sk.nukiNotTerminal) console.log(`  • Unsettled Nuki bookings          : ${sk.nukiNotTerminal}`);
    if (sk.photosUnreviewedOrFlagged) console.log(`  • Bookings w/ pending/flagged photo: ${sk.photosUnreviewedOrFlagged}`);
    if (sk.bookingOverduePhotos) console.log(`  • Bookings w/ overdue after-photos : ${sk.bookingOverduePhotos}`);
    if (sk.bookingInvalidDate) console.log(`  • Bookings w/ unparseable date     : ${sk.bookingInvalidDate}`);
    if (sk.requestUnpurgedProof) console.log(`  • Requests w/ unpurged Drive proof : ${sk.requestUnpurgedProof}`);
    if (sk.credentialDriftWindow) console.log(`  • Revoked creds in 90d drift window: ${sk.credentialDriftWindow}`);
    if (sk.credentialReferencedByRequest) console.log(`  • Creds referenced by open request : ${sk.credentialReferencedByRequest}`);
    if (sk.auditKeptForBookingOrLease) console.log(`  • Audit rows for kept bookings/leases: ${sk.auditKeptForBookingOrLease}`);
  }

  console.log('\nApartmentStats Delta:');
  console.log(
    `  • 30d bookings   : ${plan.statsDelta.before.bookings30d} -> ${plan.statsDelta.after.bookings30d}`
  );
  console.log(
    `  • All-time total : ${plan.statsDelta.before.totalBookings} -> ${plan.statsDelta.after.totalBookings}`
  );
  console.log(
    `  • Overdue photos : ${plan.statsDelta.before.overduePhotos} -> ${plan.statsDelta.after.overduePhotos}`
  );
  console.log(
    `  • Flagged photos : ${plan.statsDelta.before.flaggedPhotos} -> ${plan.statsDelta.after.flaggedPhotos}`
  );

  if (plan.warnings.length > 0) {
    console.log('\nWarnings:');
    for (const w of plan.warnings) console.log(`  ⚠️  ${w}`);
  }

  if (result.purgedLingeringProofs > 0) {
    console.log(`\n✓ Purged lingering Drive proof files: ${result.purgedLingeringProofs}`);
  }
  if (result.backupLocation) {
    console.log(`\n✓ Verified backup saved : ${result.backupLocation} (chmod 0600 — contains resident PII, keep private & never commit)`);
    console.log(`✓ Backup SHA-256        : ${result.backupSha256}`);
  }
  if (result.archiveSpreadsheetId) {
    console.log(
      `✓ Archive Sheet updated : https://docs.google.com/spreadsheets/d/${result.archiveSpreadsheetId}/edit`
    );
  }
  if (result.noOp && !result.dryRun) {
    console.log('\n✓ Nothing qualified for pruning (idempotent no-op).');
  }
  if (result.dryRun && plan.totalPruned > 0) {
    console.log('\nTo execute this archive & prune, re-run with `--apply`.');
  }
  console.log('');
}

async function main() {
  loadEnvFile(path.join(process.cwd(), '.env.local'));
  loadEnvFile(path.join(process.cwd(), '.env'));

  const opts = parseArchiveArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;

  if (!email || !privateKey || !spreadsheetId) {
    throw new Error(
      'Missing GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY, or GOOGLE_SPREADSHEET_ID in .env.local.'
    );
  }

  if (opts.archiveSpreadsheetId && opts.archiveSpreadsheetId === spreadsheetId) {
    throw new Error('--archive-spreadsheet-id must be a DIFFERENT spreadsheet from GOOGLE_SPREADSHEET_ID.');
  }

  const outputDirAbs = path.resolve(opts.outputDir);
  if (!opts.dryRun) {
    const ignoreCheck = checkGitIgnored(path.join(outputDirAbs, 'probe.json'));
    if (ignoreCheck.inGitRepo && !ignoreCheck.ignored) {
      throw new Error(
        `Refusing to write PII backup inside git repository at "${outputDirAbs}" because it is NOT ignored by .gitignore.`
      );
    }
  }

  const sheetsAuth = new google.auth.JWT({
    email,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const driveAuth = new google.auth.JWT({
    email,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });
  const sheets = google.sheets({ version: 'v4', auth: sheetsAuth });
  const drive = google.drive({ version: 'v3', auth: driveAuth });

  // Pre-flight optional --archive-spreadsheet-id BEFORE acquiring locks or mutating live data (also validates in --dry-run!)
  if (opts.archiveSpreadsheetId) {
    const preflight = await preflightArchiveSpreadsheet(sheets, opts.archiveSpreadsheetId, opts.force);
    if (!opts.json) {
      console.log(`✓ Archive target spreadsheet verified: "${preflight.title}" (${opts.archiveSpreadsheetId})`);
    }
  }

  // Preview + confirmation gate for --apply (shows table FIRST and skips confirmation on no-op!)
  if (!opts.dryRun) {
    const { snapshot: previewSnap } = await readAllTabs(sheets, spreadsheetId);
    const previewPlan = classifyArchivePlan(previewSnap, {
      year: opts.year,
      retainDays: opts.retainDays,
      pruneCredentials: opts.pruneCredentials,
      force: opts.force,
    });
    if (previewPlan.totalPruned === 0 && previewPlan.requestsWithUnpurgedProofs.length === 0) {
      const noOpResult: ArchiveWorkflowResult = {
        dryRun: false,
        noOp: true,
        plan: previewPlan,
        purgedLingeringProofs: 0,
        durationMs: 0,
      };
      if (opts.json) {
        console.log(JSON.stringify(sanitizeArchiveResultForJson(noOpResult), null, 2));
      } else {
        printHumanReport(noOpResult);
      }
      return;
    }

    if (opts.confirmSpreadsheet) {
      if (opts.confirmSpreadsheet !== spreadsheetId) {
        throw new Error(
          `--confirm-spreadsheet (${opts.confirmSpreadsheet}) does not match GOOGLE_SPREADSHEET_ID (${spreadsheetId}).`
        );
      }
    } else if (process.stdin.isTTY) {
      printHumanReport({
        dryRun: true,
        noOp: false,
        plan: previewPlan,
        purgedLingeringProofs: 0,
        durationMs: 0,
      });
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      try {
        console.log(`Target spreadsheet: "${previewSnap.spreadsheetTitle}" (${spreadsheetId})`);
        const answer = (
          await rl.question(
            `Type the spreadsheet ID (${spreadsheetId}) to confirm archiving & pruning year <= ${opts.year}: `
          )
        ).trim();
        if (answer !== spreadsheetId) {
          throw new Error('Confirmation did not match spreadsheet ID. Aborted with zero changes.');
        }
      } finally {
        rl.close();
      }
    } else {
      throw new Error(
        `Non-interactive --apply requires --confirm-spreadsheet=${spreadsheetId} to prevent accidental pruning.`
      );
    }
  }

  // Require Upstash distributed locks for --apply against real Sheets unless DEMO_MODE=true or --allow-unlocked
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  const hasUpstash = Boolean(upstashUrl && upstashToken);

  if (!opts.dryRun && process.env.DEMO_MODE !== 'true' && !hasUpstash && !opts.allowUnlocked) {
    throw new Error(
      'Refusing to run --apply against a live Google Spreadsheet without Upstash Redis distributed locks. ' +
        'Set UPSTASH_REDIS_REST_URL/TOKEN in .env.local, or pass --allow-unlocked during off-peak hours.'
    );
  }

  let initialFingerprint = '';
  let presentTabTitles = new Set<string>();
  let capturedSnapshotForArchiveSheet: RedactedArchiveSnapshot | null = null;
  let lastBackupPath = '';

  const gateway: ArchiveGateway = {
    async readSnapshot() {
      const { snapshot, existingTitles } = await readAllTabs(sheets, spreadsheetId);
      initialFingerprint = buildSnapshotFingerprint(snapshot);
      presentTabTitles = existingTitles;
      return snapshot;
    },

    async purgeProofFile(proofFileId: string) {
      return deleteDriveProofDirectly(drive, proofFileId);
    },

    async saveAndVerifyBackup(snapshot) {
      capturedSnapshotForArchiveSheet = snapshot;
      const safeTs = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `sheet-archive-${opts.year}-${safeTs}.json`;
      const targetPath = path.join(outputDirAbs, fileName);
      if (fs.existsSync(targetPath)) {
        throw new Error(`Refusing to overwrite existing backup file: ${targetPath}`);
      }
      writeSecretFileAtomic(targetPath, JSON.stringify(snapshot, null, 2));

      const rawDisk = fs.readFileSync(targetPath, 'utf8');
      const parsedDisk = JSON.parse(rawDisk) as unknown;
      const verified = verifyBackupSnapshot(parsedDisk, snapshot.rowCounts);
      if (!verified.valid) {
        throw new Error(`Disk backup verification failed: ${verified.error}`);
      }
      lastBackupPath = targetPath;
      return { location: targetPath };
    },

    async applyPruneAndStats({ updates, apartmentStatsRows, originalApartmentStatsCount }) {
      // Full-content SHA-256 fingerprint check right before mutating so even in-place edits abort safely
      const { snapshot: liveCheck } = await readAllTabs(sheets, spreadsheetId);
      const liveFingerprint = buildSnapshotFingerprint(liveCheck);
      if (liveFingerprint !== initialFingerprint) {
        throw new Error(
          'Live spreadsheet changed while creating backup snapshot (concurrent traffic detected). ' +
            'Aborted cleanly before modifying any rows — please retry during off-peak hours.'
        );
      }

      const valueUpdates: Array<{ range: string; values: string[][] }> = [];
      const tailClears: string[] = [];

      for (const u of updates) {
        if (u.keptRows.length > 0) {
          valueUpdates.push({
            range: `${u.tab}!A2:${u.lastCol}${u.keptRows.length + 1}`,
            values: u.keptRows,
          });
        }
        if (u.keptRows.length < u.originalRowCount) {
          const startClearRow = u.keptRows.length + 2;
          tailClears.push(`${u.tab}!A${startClearRow}:${u.lastCol}${u.originalRowCount + 1}`);
        }
      }

      // Only write ApartmentStats if the tab exists on this spreadsheet (legacy-safe)
      if (presentTabTitles.has(SHEET_TABS.APARTMENT_STATS)) {
        if (apartmentStatsRows.length > 0) {
          valueUpdates.push({
            range: `${SHEET_TABS.APARTMENT_STATS}!A2:Q${apartmentStatsRows.length + 1}`,
            values: apartmentStatsRows,
          });
        }
        if (apartmentStatsRows.length < originalApartmentStatsCount) {
          tailClears.push(
            `${SHEET_TABS.APARTMENT_STATS}!A${apartmentStatsRows.length + 2}:Q${originalApartmentStatsCount + 1}`
          );
        }
      }

      // 1. Overwrite kept rows in place first (crash-safe: never leaves a live tab empty)
      if (valueUpdates.length > 0) {
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: 'RAW',
            data: valueUpdates,
          },
        });
      }

      // 2. Clear only obsolete trailing rows
      if (tailClears.length > 0) {
        try {
          await sheets.spreadsheets.values.batchClear({
            spreadsheetId,
            requestBody: { ranges: tailClears },
          });
        } catch (err) {
          throw new Error(
            `batchUpdate succeeded but batchClear failed (trailing duplicate rows may remain; full verified backup is safe at ${lastBackupPath}): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    },

    async appendAuditEntry(entry) {
      await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${SHEET_TABS.AUDIT_LOG}!A2`,
        valueInputOption: 'RAW',
        requestBody: { values: [auditToRow(entry)] },
      });
    },
  };

  const execute = async () =>
    runArchiveWorkflow(gateway, {
      year: opts.year,
      retainDays: opts.retainDays,
      dryRun: opts.dryRun,
      pruneCredentials: opts.pruneCredentials,
      force: opts.force,
      actorId: 'CLI:ARCHIVE',
    });

  let result: ArchiveWorkflowResult;
  if (!opts.dryRun && hasUpstash) {
    const store = new UpstashRateLimitStore(upstashUrl, upstashToken);
    // Deterministic lock ordering: cron:sync -> booking -> registry (120s TTL)
    result = await withDistributedLock(
      'cron:sync',
      () =>
        withDistributedLock(
          'booking',
          () => withDistributedLock('registry', execute, { store, ttlMs: 120_000, waitMs: 10_000 }),
          { store, ttlMs: 120_000, waitMs: 10_000 }
        ),
      { store, ttlMs: 120_000, waitMs: 10_000 }
    );
  } else {
    result = await execute();
  }

  // Write optional Archive Google Sheet AFTER releasing distributed locks (uses already-captured snapshot)
  if (!opts.dryRun && !result.noOp && opts.archiveSpreadsheetId && capturedSnapshotForArchiveSheet) {
    try {
      await writeArchiveToGoogleSheet(
        sheets,
        opts.archiveSpreadsheetId,
        capturedSnapshotForArchiveSheet,
        opts.force
      );
      result.archiveSpreadsheetId = opts.archiveSpreadsheetId;
    } catch (err) {
      console.error(
        `\n⚠️  Live pruning & local backup (${result.backupLocation}) SUCCEEDED, ` +
          `but writing to Archive Sheet (${opts.archiveSpreadsheetId}) failed: ${
            err instanceof Error ? err.message : String(err)
          }`
      );
    }
  }

  if (opts.json) {
    console.log(JSON.stringify(sanitizeArchiveResultForJson(result), null, 2));
  } else {
    printHumanReport(result);
  }
}

main().catch((err) => {
  console.error('\nArchive failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
