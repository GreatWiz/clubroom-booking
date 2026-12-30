import crypto from 'crypto';
import {
  HEADERS,
  SHEET_TABS,
  apartmentStatsToRow,
  auditToRow,
  bookingToRow,
  credentialToRow,
  photoToRow,
  registrationRequestToRow,
  resourceLoanToRow,
  rowToAudit,
  rowToBooking,
  rowToCredential,
  rowToPhoto,
  rowToRegistrationRequest,
  rowToResident,
  rowToResourceLoan,
  rowsToSettings,
} from '@/lib/sheets/schema';
import {
  buildApartmentStatsSheetRows,
  computeUsageStatsBundle,
} from '@/lib/stats/usage-stats';
import type {
  AccessCredential,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  RegistrationRequest,
  Resident,
  ResourceLoan,
} from '@/lib/types';

export const ARCHIVE_SCHEMA_VERSION = 1;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BOOKING_GRACE_MS = 48 * 60 * 60 * 1000;
const MIN_CREDENTIAL_DRIFT_DAYS = 90;
const MIN_AUDIT_RETENTION_DAYS = 90;

export const ALL_TAB_ORDER = [
  SHEET_TABS.RESIDENTS,
  SHEET_TABS.BOOKINGS,
  SHEET_TABS.SETTINGS,
  SHEET_TABS.PHOTO_CHECKPOINTS,
  SHEET_TABS.INSPECTION_PHOTOS,
  SHEET_TABS.TEXTS,
  SHEET_TABS.AUDIT_LOG,
  SHEET_TABS.APARTMENT_STATS,
  SHEET_TABS.APARTMENTS,
  SHEET_TABS.ACCESS_CREDENTIALS,
  SHEET_TABS.REGISTRATION_REQUESTS,
  SHEET_TABS.RESOURCE_LOANS,
] as const;

export type SheetTabName = (typeof ALL_TAB_ORDER)[number];

export interface ArchiveCliOptions {
  year: number;
  retainDays: number;
  dryRun: boolean;
  pruneCredentials: boolean;
  force: boolean;
  allowUnlocked: boolean;
  json: boolean;
  help: boolean;
  archiveSpreadsheetId?: string;
  confirmSpreadsheet?: string;
  outputDir: string;
}

export interface SheetSnapshotData {
  spreadsheetId: string;
  spreadsheetTitle: string;
  /** Data rows WITHOUT row-1 header for each tab. */
  tabs: Record<SheetTabName, string[][]>;
}

export interface SafetyHoldbackCounts {
  nukiNotTerminal: number;
  photosUnreviewedOrFlagged: number;
  bookingOverduePhotos: number;
  bookingInvalidDate: number;
  requestUnpurgedProof: number;
  credentialInFlight: number;
  credentialDriftWindow: number;
  credentialReferencedByRequest: number;
  auditKeptForBookingOrLease: number;
}

export interface TabPruneSummary {
  before: number;
  pruned: number;
  kept: number;
}

export interface StatsSummaryDelta {
  before: { totalBookings: number; bookings30d: number; overduePhotos: number; flaggedPhotos: number };
  after: { totalBookings: number; bookings30d: number; overduePhotos: number; flaggedPhotos: number };
}

export interface ArchivePlan {
  year: number;
  retainDays: number;
  cutoffIso: string;
  cutoffMs: number;
  pruneCredentials: boolean;
  keptTabs: {
    Bookings: string[][];
    InspectionPhotos: string[][];
    RegistrationRequests: string[][];
    AuditLog: string[][];
    AccessCredentials: string[][];
    ResourceLoans: string[][];
    ApartmentStats: string[][];
  };
  originalCounts: {
    Bookings: number;
    InspectionPhotos: number;
    RegistrationRequests: number;
    AuditLog: number;
    AccessCredentials: number;
    ResourceLoans: number;
    ApartmentStats: number;
  };
  summary: {
    Bookings: TabPruneSummary;
    InspectionPhotos: TabPruneSummary;
    RegistrationRequests: TabPruneSummary;
    AuditLog: TabPruneSummary;
    AccessCredentials: TabPruneSummary;
    ResourceLoans: TabPruneSummary;
  };
  totalPruned: number;
  skippedSafety: SafetyHoldbackCounts;
  /** Terminal requests older than cutoff that still have non-empty proof_file_id (for active purge attempt). */
  requestsWithUnpurgedProofs: RegistrationRequest[];
  /** Bookings/loans held back with nuki_status='issued' and empty nuki_auth_id (require manual Nuki Web check). */
  orphanIssuedNukiBookingIds: string[];
  statsDelta: StatsSummaryDelta;
  warnings: string[];
}

export interface RedactedArchiveSnapshot {
  schemaVersion: number;
  archivedAt: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  year: number;
  retainDays: number;
  cutoffIso: string;
  rowCounts: Record<SheetTabName, number>;
  headers: Record<SheetTabName, readonly string[]>;
  tabs: Record<SheetTabName, string[][]>;
  sha256: string;
}

export interface ArchiveGateway {
  readSnapshot(): Promise<SheetSnapshotData>;
  /** Optional active purge of lingering Drive proof files before pruning a terminal request. */
  purgeProofFile?(proofFileId: string): Promise<boolean>;
  /** Persists and verifies the redacted snapshot before any live mutation; returns saved location. */
  saveAndVerifyBackup(snapshot: RedactedArchiveSnapshot): Promise<{ location: string }>;
  /** Overwrites kept rows in place and clears obsolete tails across pruned tabs + ApartmentStats. */
  applyPruneAndStats(params: {
    updates: Array<{ tab: SheetTabName; lastCol: string; keptRows: string[][]; originalRowCount: number }>;
    apartmentStatsRows: string[][];
    originalApartmentStatsCount: number;
  }): Promise<void>;
  /** Appends the final SHEET_ARCHIVED audit log row. */
  appendAuditEntry(entry: AuditLogEntry): Promise<void>;
  /** Optional post-lock copy of sanitized 12-tab snapshot into a user-owned Archive Spreadsheet. */
  writeArchiveSpreadsheet?(
    archiveSpreadsheetId: string,
    snapshot: RedactedArchiveSnapshot
  ): Promise<void>;
}

export interface ArchiveWorkflowResult {
  dryRun: boolean;
  noOp: boolean;
  plan: ArchivePlan;
  backupLocation?: string;
  backupSha256?: string;
  archiveSpreadsheetId?: string;
  purgedLingeringProofs: number;
  durationMs: number;
}

const TAB_HEADERS_MAP: Record<SheetTabName, readonly string[]> = {
  [SHEET_TABS.RESIDENTS]: HEADERS.RESIDENTS,
  [SHEET_TABS.BOOKINGS]: HEADERS.BOOKINGS,
  [SHEET_TABS.SETTINGS]: HEADERS.SETTINGS,
  [SHEET_TABS.PHOTO_CHECKPOINTS]: HEADERS.PHOTO_CHECKPOINTS,
  [SHEET_TABS.INSPECTION_PHOTOS]: HEADERS.INSPECTION_PHOTOS,
  [SHEET_TABS.TEXTS]: HEADERS.TEXTS,
  [SHEET_TABS.AUDIT_LOG]: HEADERS.AUDIT_LOG,
  [SHEET_TABS.APARTMENT_STATS]: HEADERS.APARTMENT_STATS,
  [SHEET_TABS.APARTMENTS]: HEADERS.APARTMENTS,
  [SHEET_TABS.ACCESS_CREDENTIALS]: HEADERS.ACCESS_CREDENTIALS,
  [SHEET_TABS.REGISTRATION_REQUESTS]: HEADERS.REGISTRATION_REQUESTS,
  [SHEET_TABS.RESOURCE_LOANS]: HEADERS.RESOURCE_LOANS,
};

const TAB_LAST_COL: Record<SheetTabName, string> = {
  [SHEET_TABS.RESIDENTS]: 'O',
  [SHEET_TABS.BOOKINGS]: 'W',
  [SHEET_TABS.SETTINGS]: 'B',
  [SHEET_TABS.PHOTO_CHECKPOINTS]: 'H',
  [SHEET_TABS.INSPECTION_PHOTOS]: 'J',
  [SHEET_TABS.TEXTS]: 'B',
  [SHEET_TABS.AUDIT_LOG]: 'F',
  [SHEET_TABS.APARTMENT_STATS]: 'Q',
  [SHEET_TABS.APARTMENTS]: 'L',
  [SHEET_TABS.ACCESS_CREDENTIALS]: 'P',
  [SHEET_TABS.REGISTRATION_REQUESTS]: 'V',
  [SHEET_TABS.RESOURCE_LOANS]: 'AA',
};

function parseTimestampMs(raw: string | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const ms = Date.parse(raw.trim());
  return Number.isFinite(ms) ? ms : null;
}

/** Parses CLI flags for `npm run sheet:archive`. Defaults safely to `--dry-run`, last calendar year, 90-day retention. */
export function parseArchiveArgs(argv: string[], now = new Date()): ArchiveCliOptions {
  const currentYear = now.getUTCFullYear();
  const opts: ArchiveCliOptions = {
    year: currentYear - 1,
    retainDays: 90,
    dryRun: true,
    pruneCredentials: false,
    force: false,
    allowUnlocked: false,
    json: false,
    help: false,
    outputDir: '.archives',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg.startsWith('--confirm-spreadsheet=')) {
      opts.confirmSpreadsheet = arg.slice('--confirm-spreadsheet='.length).trim();
      continue;
    }
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--apply':
        opts.dryRun = false;
        break;
      case '--year': {
        const raw = next();
        if (!/^\d{4}$/.test(raw)) {
          throw new Error(`Invalid --year "${raw}". Expected a 4-digit year (e.g., ${currentYear - 1}).`);
        }
        opts.year = Number(raw);
        break;
      }
      case '--retain-days': {
        const raw = next();
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 0 || n > 3650) {
          throw new Error(`Invalid --retain-days "${raw}". Expected an integer between 0 and 3650.`);
        }
        opts.retainDays = n;
        break;
      }
      case '--prune-credentials':
        opts.pruneCredentials = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--allow-unlocked':
        opts.allowUnlocked = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--archive-spreadsheet-id': {
        const raw = next().trim();
        const urlMatch = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
        opts.archiveSpreadsheetId = urlMatch ? urlMatch[1] : raw;
        break;
      }
      case '--confirm-spreadsheet':
        opts.confirmSpreadsheet = next().trim();
        break;
      case '--output-dir':
        opts.outputDir = next().trim();
        break;
      default:
        throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
    }
  }

  if (!opts.help) {
    if (opts.year > currentYear) {
      throw new Error(`--year ${opts.year} cannot be in the future (current year is ${currentYear}).`);
    }
    if (opts.year === currentYear && !opts.force) {
      throw new Error(
        `--year ${opts.year} is the current calendar year. Use a past year (e.g. ${currentYear - 1}) or pass --force.`
      );
    }
    if (opts.retainDays < 35 && !opts.force) {
      throw new Error(
        `--retain-days ${opts.retainDays} is below the 35-day floor needed to keep 30-day rolling stats accurate. Pass --force to override.`
      );
    }
  }

  return opts;
}

/**
 * Computes the effective archive upper-bound cutoff:
 * `min(endOfYear(year), now - retainDays)`.
 * Using an upper bound ensures prior-year Nov–Dec rows retained under a 90-day floor
 * are cleanly swept in the following year's archive run rather than orphaned forever.
 */
export function computeArchiveCutoff(params: {
  year: number;
  retainDays: number;
  now?: Date;
}): { cutoffMs: number; cutoffIso: string } {
  const now = params.now ?? new Date();
  const endOfYearMs = Date.UTC(params.year, 11, 31, 23, 59, 59, 999);
  const retainCutoffMs = now.getTime() - params.retainDays * MS_PER_DAY;
  const cutoffMs = Math.min(endOfYearMs, retainCutoffMs);
  return {
    cutoffMs,
    cutoffIso: new Date(cutoffMs).toISOString(),
  };
}

/** Computes a deterministic SHA-256 digest over the snapshot's tab contents and metadata. */
export function computeSnapshotDigest(
  payload: Omit<RedactedArchiveSnapshot, 'sha256'>
): string {
  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion,
    spreadsheetId: payload.spreadsheetId,
    year: payload.year,
    retainDays: payload.retainDays,
    cutoffIso: payload.cutoffIso,
    rowCounts: payload.rowCounts,
    tabs: payload.tabs,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Builds a privacy-redacted 11-tab snapshot suitable for local archival or copying to an Archive Sheet:
 * - Blanks `RegistrationRequests.proof_file_id` (index 13) so archive artifacts never retain pointers to ID/lease docs.
 * - Redacts `Bookings.nuki_access_code` (index 14) as `[REDACTED]` so archives never accumulate door PINs.
 */
export function buildRedactedBackupSnapshot(params: {
  snapshot: SheetSnapshotData;
  year: number;
  retainDays: number;
  cutoffIso: string;
  archivedAt?: string;
}): RedactedArchiveSnapshot {
  const archivedAt = params.archivedAt ?? new Date().toISOString();
  const redactedTabs = {} as Record<SheetTabName, string[][]>;
  const rowCounts = {} as Record<SheetTabName, number>;

  for (const tab of ALL_TAB_ORDER) {
    const rawRows = params.snapshot.tabs[tab] ?? [];
    let processed: string[][];
    if (tab === SHEET_TABS.BOOKINGS) {
      processed = rawRows.map((row) => {
        const copy = [...row];
        if (copy[14] && copy[14].trim()) {
          copy[14] = '[REDACTED]';
        }
        return copy;
      });
    } else if (tab === SHEET_TABS.REGISTRATION_REQUESTS) {
      processed = rawRows.map((row) => {
        const copy = [...row];
        if (copy.length > 13) {
          copy[13] = '';
        }
        return copy;
      });
    } else if (tab === SHEET_TABS.RESOURCE_LOANS) {
      processed = rawRows.map((row) => {
        const copy = [...row];
        if (copy[17] && copy[17].trim()) copy[17] = '[REDACTED]';
        if (copy[20] && copy[20].trim()) copy[20] = '[REDACTED]';
        return copy;
      });
    } else {
      processed = rawRows.map((r) => [...r]);
    }
    redactedTabs[tab] = processed;
    rowCounts[tab] = processed.length;
  }

  const base: Omit<RedactedArchiveSnapshot, 'sha256'> = {
    schemaVersion: ARCHIVE_SCHEMA_VERSION,
    archivedAt,
    spreadsheetId: params.snapshot.spreadsheetId,
    spreadsheetTitle: params.snapshot.spreadsheetTitle,
    year: params.year,
    retainDays: params.retainDays,
    cutoffIso: params.cutoffIso,
    rowCounts,
    headers: { ...TAB_HEADERS_MAP },
    tabs: redactedTabs,
  };

  return {
    ...base,
    sha256: computeSnapshotDigest(base),
  };
}

/** Verifies a parsed backup snapshot's schema version, tab presence, row counts, and SHA-256 checksum. */
export function verifyBackupSnapshot(
  candidate: unknown,
  expectedRowCounts?: Record<SheetTabName, number>
): { valid: true; snapshot: RedactedArchiveSnapshot } | { valid: false; error: string } {
  if (!candidate || typeof candidate !== 'object') {
    return { valid: false, error: 'Backup payload is not a JSON object.' };
  }
  const snap = candidate as Partial<RedactedArchiveSnapshot>;
  if (snap.schemaVersion !== ARCHIVE_SCHEMA_VERSION) {
    return { valid: false, error: `Unsupported backup schemaVersion: ${String(snap.schemaVersion)}` };
  }
  if (!snap.tabs || !snap.rowCounts || !snap.sha256) {
    return { valid: false, error: 'Backup payload is missing required tabs, rowCounts, or sha256.' };
  }
  for (const tab of ALL_TAB_ORDER) {
    const rows = snap.tabs[tab];
    if (!Array.isArray(rows)) {
      return { valid: false, error: `Backup payload is missing tab "${tab}".` };
    }
    if (rows.length !== snap.rowCounts[tab]) {
      return {
        valid: false,
        error: `Backup rowCount mismatch on tab "${tab}": declared ${snap.rowCounts[tab]}, found ${rows.length}.`,
      };
    }
    if (expectedRowCounts && rows.length !== expectedRowCounts[tab]) {
      return {
        valid: false,
        error: `Backup rowCount on tab "${tab}" (${rows.length}) does not match live snapshot (${expectedRowCounts[tab]}).`,
      };
    }
  }
  const { sha256, ...rest } = snap as RedactedArchiveSnapshot;
  const computed = computeSnapshotDigest(rest);
  if (computed !== sha256) {
    return { valid: false, error: 'Backup SHA-256 checksum mismatch (file corrupted or modified).' };
  }
  return { valid: true, snapshot: snap as RedactedArchiveSnapshot };
}

/**
 * Pure row-classification planner across all 11 tabs.
 * Enforces every hardware, privacy, analytics, and referential-integrity invariant.
 */
export function classifyArchivePlan(
  snapshot: SheetSnapshotData,
  options: {
    year: number;
    retainDays: number;
    pruneCredentials?: boolean;
    force?: boolean;
    now?: Date;
  }
): ArchivePlan {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const { cutoffMs, cutoffIso } = computeArchiveCutoff({
    year: options.year,
    retainDays: options.retainDays,
    now,
  });
  const pruneCredentials = Boolean(options.pruneCredentials);
  const force = Boolean(options.force);

  const settings: BuildingSettings = rowsToSettings(snapshot.tabs[SHEET_TABS.SETTINGS] ?? []);
  const residents: Resident[] = (snapshot.tabs[SHEET_TABS.RESIDENTS] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToResident);
  const bookings: Booking[] = (snapshot.tabs[SHEET_TABS.BOOKINGS] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToBooking);
  const photos: InspectionPhoto[] = (snapshot.tabs[SHEET_TABS.INSPECTION_PHOTOS] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToPhoto);
  const requests: RegistrationRequest[] = (snapshot.tabs[SHEET_TABS.REGISTRATION_REQUESTS] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToRegistrationRequest);
  const credentials: AccessCredential[] = (snapshot.tabs[SHEET_TABS.ACCESS_CREDENTIALS] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToCredential);
  const auditLogs: AuditLogEntry[] = (snapshot.tabs[SHEET_TABS.AUDIT_LOG] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToAudit);

  const skippedSafety: SafetyHoldbackCounts = {
    nukiNotTerminal: 0,
    photosUnreviewedOrFlagged: 0,
    bookingOverduePhotos: 0,
    bookingInvalidDate: 0,
    requestUnpurgedProof: 0,
    credentialInFlight: 0,
    credentialDriftWindow: 0,
    credentialReferencedByRequest: 0,
    auditKeptForBookingOrLease: 0,
  };
  const warnings: string[] = [];
  const orphanIssuedNukiBookingIds: string[] = [];

  if (options.retainDays < 90) {
    warnings.push(
      `--retain-days=${options.retainDays} is under 90 days; /admin 90-day analytics will be partial.`
    );
  }

  // Index photos by booking_id to protect bookings with pending/flagged inspection evidence
  const photosByBooking = new Map<string, InspectionPhoto[]>();
  for (const p of photos) {
    const arr = photosByBooking.get(p.booking_id) ?? [];
    arr.push(p);
    photosByBooking.set(p.booking_id, arr);
  }

  // 1. Classify Bookings
  const keptBookings: Booking[] = [];
  const prunedBookingIds = new Set<string>();
  const keptBookingIds = new Set<string>();
  const terminalBookingStatuses = new Set(['completed', 'cancelled', 'rejected']);
  const terminalNukiStatuses = new Set(['not_required', 'revoked', 'cleaned_up']);

  for (const b of bookings) {
    // Non-terminal bookings are ALWAYS kept
    if (!terminalBookingStatuses.has(b.status)) {
      keptBookings.push(b);
      keptBookingIds.add(b.booking_id);
      continue;
    }

    const endMs = parseTimestampMs(b.end_iso);
    if (endMs === null) {
      skippedSafety.bookingInvalidDate++;
      keptBookings.push(b);
      keptBookingIds.add(b.booking_id);
      continue;
    }

    // Must be past 48h grace window AND max(end_iso, updated_at, created_at) < cutoff
    const updatedMs = parseTimestampMs(b.updated_at);
    const createdMs = parseTimestampMs(b.created_at);
    const latestMs = Math.max(endMs, updatedMs ?? endMs, createdMs ?? endMs);
    if (endMs >= nowMs - BOOKING_GRACE_MS || latestMs >= cutoffMs) {
      keptBookings.push(b);
      keptBookingIds.add(b.booking_id);
      continue;
    }

    // Hardware safety: Nuki auth MUST be in a terminal state, and non-empty nuki_auth_id requires revoked/cleaned_up
    const nukiPointerUnrevoked =
      Boolean(b.nuki_auth_id.trim()) &&
      b.nuki_status !== 'revoked' &&
      b.nuki_status !== 'cleaned_up';
    if (!terminalNukiStatuses.has(b.nuki_status) || nukiPointerUnrevoked) {
      skippedSafety.nukiNotTerminal++;
      if (b.nuki_status === 'issued' && !b.nuki_auth_id.trim()) {
        orphanIssuedNukiBookingIds.push(b.booking_id);
      }
      keptBookings.push(b);
      keptBookingIds.add(b.booking_id);
      continue;
    }

    // Overdue after-photos protection (abuse/dispute evidence)
    if (b.after_photos_status === 'overdue') {
      skippedSafety.bookingOverduePhotos++;
      keptBookings.push(b);
      keptBookingIds.add(b.booking_id);
      continue;
    }

    // Inspection photo dispute/review protection
    const linkedPhotos = photosByBooking.get(b.booking_id) ?? [];
    const hasProtectedPhoto = linkedPhotos.some(
      (p) => p.admin_review_status === 'pending' || p.admin_review_status === 'issue_flagged'
    );
    if (hasProtectedPhoto) {
      skippedSafety.photosUnreviewedOrFlagged++;
      keptBookings.push(b);
      keptBookingIds.add(b.booking_id);
      continue;
    }

    prunedBookingIds.add(b.booking_id);
  }

  if (orphanIssuedNukiBookingIds.length > 0) {
    warnings.push(
      `${orphanIssuedNukiBookingIds.length} booking(s) have nuki_status='issued' with empty nuki_auth_id (${orphanIssuedNukiBookingIds.join(', ')}); verify and remove any leftover PINs in Nuki Web.`
    );
  }

  // 2. Classify InspectionPhotos (strictly cascaded to pruned bookings, plus safe orphan sweep)
  const keptPhotos: InspectionPhoto[] = [];
  for (const p of photos) {
    if (keptBookingIds.has(p.booking_id)) {
      keptPhotos.push(p);
      continue;
    }
    if (prunedBookingIds.has(p.booking_id)) {
      continue;
    }
    // Orphan photo whose parent booking was already pruned in an interrupted prior run
    const uploadedMs = parseTimestampMs(p.uploaded_at);
    if (
      uploadedMs !== null &&
      uploadedMs < cutoffMs &&
      p.admin_review_status !== 'issue_flagged' &&
      p.admin_review_status !== 'pending'
    ) {
      continue;
    }
    keptPhotos.push(p);
  }

  // 3. Classify RegistrationRequests
  const keptRequests: RegistrationRequest[] = [];
  const requestsWithUnpurgedProofs: RegistrationRequest[] = [];
  const terminalRequestStatuses = new Set(['approved', 'rejected', 'cancelled']);

  for (const req of requests) {
    if (!terminalRequestStatuses.has(req.committee_status)) {
      keptRequests.push(req);
      continue;
    }
    const tsMs = parseTimestampMs(req.updated_at) ?? parseTimestampMs(req.created_at);
    if (tsMs === null || tsMs >= cutoffMs) {
      keptRequests.push(req);
      continue;
    }
    if (req.proof_file_id.trim() !== '') {
      skippedSafety.requestUnpurgedProof++;
      requestsWithUnpurgedProofs.push(req);
      keptRequests.push(req);
      continue;
    }
    // Prune!
  }

  if (requestsWithUnpurgedProofs.length > 0) {
    warnings.push(
      `${requestsWithUnpurgedProofs.length} terminal RegistrationRequest(s) still reference an unpurged Drive proof_file_id; they will be actively purged during --apply or skipped if deletion fails.`
    );
  }

  // Collect credential IDs referenced by any kept RegistrationRequest so we never break replacement links
  const referencedCredIds = new Set<string>();
  for (const req of keptRequests) {
    for (const id of req.replaces_credential_ids.split(',')) {
      if (id.trim()) referencedCredIds.add(id.trim());
    }
  }

  // 4. Classify AccessCredentials (opt-in only, strict terminal + drift window protection)
  const keptCredentials: AccessCredential[] = [];
  const credentialDriftCutoffMs = Math.min(cutoffMs, nowMs - MIN_CREDENTIAL_DRIFT_DAYS * MS_PER_DAY);
  const inFlightCredStatuses = new Set([
    'active',
    'approved_to_provision',
    'pending_approval',
    'pending_revocation',
  ]);

  for (const c of credentials) {
    if (!pruneCredentials) {
      keptCredentials.push(c);
      continue;
    }
    if (inFlightCredStatuses.has(c.status)) {
      skippedSafety.credentialInFlight++;
      keptCredentials.push(c);
      continue;
    }
    if (referencedCredIds.has(c.credential_id)) {
      skippedSafety.credentialReferencedByRequest++;
      keptCredentials.push(c);
      continue;
    }
    if (c.status === 'revoked') {
      const revokedMs = parseTimestampMs(c.revoked_at);
      if (revokedMs === null) {
        keptCredentials.push(c);
        continue;
      }
      if (revokedMs >= credentialDriftCutoffMs) {
        skippedSafety.credentialDriftWindow++;
        keptCredentials.push(c);
        continue;
      }
      // Prune old revoked credential!
      continue;
    }
    if (c.status === 'rejected') {
      const reqMs = parseTimestampMs(c.requested_at);
      if (reqMs === null || reqMs >= cutoffMs) {
        keptCredentials.push(c);
        continue;
      }
      // Prune old rejected credential!
      continue;
    }
    keptCredentials.push(c);
  }

  // 4b. Classify ResourceLoans (ONLY prune terminal returned/cancelled/rejected older than cutoff + 48h with settled Nuki auths)
  const resourceLoans: ResourceLoan[] = (snapshot.tabs[SHEET_TABS.RESOURCE_LOANS] ?? [])
    .filter((r) => r.some(Boolean))
    .map(rowToResourceLoan);
  const keptResourceLoans: ResourceLoan[] = [];
  const keptLoanIds = new Set<string>();
  const terminalLoanStatuses = new Set<ResourceLoan['status']>(['returned', 'cancelled', 'rejected']);

  for (const loan of resourceLoans) {
    if (!terminalLoanStatuses.has(loan.status)) {
      keptResourceLoans.push(loan);
      keptLoanIds.add(loan.loan_id);
      continue;
    }
    const endMs = parseTimestampMs(loan.end_iso);
    if (endMs === null) {
      skippedSafety.bookingInvalidDate++;
      keptResourceLoans.push(loan);
      keptLoanIds.add(loan.loan_id);
      continue;
    }
    const returnedMs = parseTimestampMs(loan.returned_at);
    const updatedMs = parseTimestampMs(loan.updated_at);
    const createdMs = parseTimestampMs(loan.created_at);
    const latestMs = Math.max(endMs, returnedMs ?? endMs, updatedMs ?? endMs, createdMs ?? endMs);
    if (endMs >= nowMs - BOOKING_GRACE_MS || latestMs >= cutoffMs) {
      keptResourceLoans.push(loan);
      keptLoanIds.add(loan.loan_id);
      continue;
    }

    const pickupUnrevoked =
      !terminalNukiStatuses.has(loan.nuki_pickup_status) ||
      (Boolean(loan.nuki_pickup_auth_id.trim()) &&
        loan.nuki_pickup_status !== 'revoked' &&
        loan.nuki_pickup_status !== 'cleaned_up');
    const returnUnrevoked =
      !terminalNukiStatuses.has(loan.nuki_return_status) ||
      (Boolean(loan.nuki_return_auth_id.trim()) &&
        loan.nuki_return_status !== 'revoked' &&
        loan.nuki_return_status !== 'cleaned_up');

    if (pickupUnrevoked || returnUnrevoked) {
      skippedSafety.nukiNotTerminal++;
      if (
        (loan.nuki_pickup_status === 'issued' && !loan.nuki_pickup_auth_id.trim()) ||
        (loan.nuki_return_status === 'issued' && !loan.nuki_return_auth_id.trim())
      ) {
        orphanIssuedNukiBookingIds.push(loan.loan_id);
      }
      keptResourceLoans.push(loan);
      keptLoanIds.add(loan.loan_id);
      continue;
    }
    // Prune closed historical loan!
  }

  // 5. Classify AuditLog (enforce >=90d floor unless --force; keep BOOKING_CANCELLED for kept bookings/loans & active lease warnings)
  const auditCutoffMs = force
    ? cutoffMs
    : Math.min(cutoffMs, nowMs - MIN_AUDIT_RETENTION_DAYS * MS_PER_DAY);

  // Active tenant lease dates in the future (or within warning window)
  const activeLeaseEndDates = new Set<string>();
  const activeLeaseResidentIds = new Set<string>();
  const todayYmd = now.toISOString().slice(0, 10);
  for (const r of residents) {
    if (r.status === 'active' && r.lease_end_date && r.lease_end_date >= todayYmd) {
      activeLeaseEndDates.add(r.lease_end_date);
      activeLeaseResidentIds.add(r.resident_id);
    }
  }

  const keptAuditLogs: AuditLogEntry[] = [];
  for (const a of auditLogs) {
    const tsMs = parseTimestampMs(a.timestamp);
    if (tsMs === null || tsMs >= auditCutoffMs) {
      keptAuditLogs.push(a);
      continue;
    }
    // Preserve any audit rows linked to a kept booking or kept resource loan
    if (a.booking_id && (keptBookingIds.has(a.booking_id) || keptLoanIds.has(a.booking_id))) {
      skippedSafety.auditKeptForBookingOrLease++;
      keptAuditLogs.push(a);
      continue;
    }
    // Preserve lease-expiry dedupe markers for active future leases
    if (a.action === 'LEASE_EXPIRY_WARNING_SENT') {
      const matchesActiveLease =
        (a.booking_id && activeLeaseResidentIds.has(a.booking_id)) ||
        Array.from(activeLeaseEndDates).some((d) => a.details.includes(d));
      if (matchesActiveLease) {
        skippedSafety.auditKeptForBookingOrLease++;
        keptAuditLogs.push(a);
        continue;
      }
    }
    // Prune old audit row!
  }

  // 6. Compute before & after ApartmentStats for dry-run delta and post-prune refresh
  const beforeStatsBundle = computeUsageStatsBundle({
    bookings,
    residents,
    photos,
    auditLogs,
    settings,
    now,
  });
  const afterStatsBundle = computeUsageStatsBundle({
    bookings: keptBookings,
    residents,
    photos: keptPhotos,
    auditLogs: keptAuditLogs,
    settings,
    now,
  });
  const newApartmentStatsRows = buildApartmentStatsSheetRows(afterStatsBundle).map(
    apartmentStatsToRow
  );

  const summary = {
    Bookings: {
      before: bookings.length,
      pruned: bookings.length - keptBookings.length,
      kept: keptBookings.length,
    },
    InspectionPhotos: {
      before: photos.length,
      pruned: photos.length - keptPhotos.length,
      kept: keptPhotos.length,
    },
    RegistrationRequests: {
      before: requests.length,
      pruned: requests.length - keptRequests.length,
      kept: keptRequests.length,
    },
    AuditLog: {
      before: auditLogs.length,
      pruned: auditLogs.length - keptAuditLogs.length,
      kept: keptAuditLogs.length,
    },
    AccessCredentials: {
      before: credentials.length,
      pruned: credentials.length - keptCredentials.length,
      kept: keptCredentials.length,
    },
    ResourceLoans: {
      before: resourceLoans.length,
      pruned: resourceLoans.length - keptResourceLoans.length,
      kept: keptResourceLoans.length,
    },
  };

  const totalPruned =
    summary.Bookings.pruned +
    summary.InspectionPhotos.pruned +
    summary.RegistrationRequests.pruned +
    summary.AuditLog.pruned +
    summary.AccessCredentials.pruned +
    summary.ResourceLoans.pruned;

  if (summary.Bookings.pruned > 0) {
    warnings.push(
      `Note: ApartmentStats total_* (all-time) counts will reflect the ${keptBookings.length} retained booking(s) after pruning; full pre-prune totals are preserved in the backup snapshot. Drive inspection photo files are NOT deleted.`
    );
  }

  return {
    year: options.year,
    retainDays: options.retainDays,
    cutoffIso,
    cutoffMs,
    pruneCredentials,
    keptTabs: {
      Bookings: keptBookings.map(bookingToRow),
      InspectionPhotos: keptPhotos.map(photoToRow),
      RegistrationRequests: keptRequests.map(registrationRequestToRow),
      AuditLog: keptAuditLogs.map(auditToRow),
      AccessCredentials: keptCredentials.map(credentialToRow),
      ResourceLoans: keptResourceLoans.map(resourceLoanToRow),
      ApartmentStats: newApartmentStatsRows,
    },
    originalCounts: {
      Bookings: (snapshot.tabs[SHEET_TABS.BOOKINGS] ?? []).length,
      InspectionPhotos: (snapshot.tabs[SHEET_TABS.INSPECTION_PHOTOS] ?? []).length,
      RegistrationRequests: (snapshot.tabs[SHEET_TABS.REGISTRATION_REQUESTS] ?? []).length,
      AuditLog: (snapshot.tabs[SHEET_TABS.AUDIT_LOG] ?? []).length,
      AccessCredentials: (snapshot.tabs[SHEET_TABS.ACCESS_CREDENTIALS] ?? []).length,
      ResourceLoans: (snapshot.tabs[SHEET_TABS.RESOURCE_LOANS] ?? []).length,
      ApartmentStats: (snapshot.tabs[SHEET_TABS.APARTMENT_STATS] ?? []).length,
    },
    summary,
    totalPruned,
    skippedSafety,
    requestsWithUnpurgedProofs,
    orphanIssuedNukiBookingIds,
    statsDelta: {
      before: {
        totalBookings: beforeStatsBundle.allTime.summary.totalBookings,
        bookings30d: beforeStatsBundle.last30d.summary.totalBookings,
        overduePhotos: beforeStatsBundle.allTime.summary.overduePhotos,
        flaggedPhotos: beforeStatsBundle.allTime.summary.flaggedPhotos,
      },
      after: {
        totalBookings: afterStatsBundle.allTime.summary.totalBookings,
        bookings30d: afterStatsBundle.last30d.summary.totalBookings,
        overduePhotos: afterStatsBundle.allTime.summary.overduePhotos,
        flaggedPhotos: afterStatsBundle.allTime.summary.flaggedPhotos,
      },
    },
    warnings,
  };
}

/**
 * Executes the full archive workflow (dry-run preview OR verified-backup-then-prune apply).
 * Designed around an injectable `ArchiveGateway` for deterministic fault-injection testing.
 */
export async function runArchiveWorkflow(
  gateway: ArchiveGateway,
  options: {
    year: number;
    retainDays: number;
    dryRun: boolean;
    pruneCredentials?: boolean;
    force?: boolean;
    archiveSpreadsheetId?: string;
    actorId?: string;
    now?: Date;
  }
): Promise<ArchiveWorkflowResult> {
  const startMs = Date.now();
  const now = options.now ?? new Date();
  let snapshot = await gateway.readSnapshot();

  let plan = classifyArchivePlan(snapshot, {
    year: options.year,
    retainDays: options.retainDays,
    pruneCredentials: options.pruneCredentials,
    force: options.force,
    now,
  });

  if (options.dryRun) {
    return {
      dryRun: true,
      noOp: plan.totalPruned === 0 && plan.requestsWithUnpurgedProofs.length === 0,
      plan,
      purgedLingeringProofs: 0,
      durationMs: Date.now() - startMs,
    };
  }

  // Active proof purge attempt (bounded concurrency = 5) so decided requests with lingering Drive proofs aren't orphaned
  let purgedLingeringProofs = 0;
  if (gateway.purgeProofFile && plan.requestsWithUnpurgedProofs.length > 0) {
    const purgedRequestIds = new Set<string>();
    const queue = [...plan.requestsWithUnpurgedProofs];
    const CONCURRENCY = 5;
    for (let i = 0; i < queue.length; i += CONCURRENCY) {
      const batch = queue.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map(async (req) => {
          try {
            const deleted = await gateway.purgeProofFile!(req.proof_file_id);
            return { id: req.request_id, deleted };
          } catch {
            return { id: req.request_id, deleted: false };
          }
        })
      );
      for (const r of results) {
        if (r.deleted) {
          purgedRequestIds.add(r.id);
          purgedLingeringProofs++;
        }
      }
    }
    if (purgedRequestIds.size > 0) {
      snapshot = {
        ...snapshot,
        tabs: {
          ...snapshot.tabs,
          [SHEET_TABS.REGISTRATION_REQUESTS]: (
            snapshot.tabs[SHEET_TABS.REGISTRATION_REQUESTS] ?? []
          ).map((row) => {
            if (purgedRequestIds.has(row[0])) {
              const copy = [...row];
              if (copy.length > 13) copy[13] = '';
              return copy;
            }
            return row;
          }),
        },
      };
      plan = classifyArchivePlan(snapshot, {
        year: options.year,
        retainDays: options.retainDays,
        pruneCredentials: options.pruneCredentials,
        force: options.force,
        now,
      });
    }
  }

  // Idempotent no-op: if nothing qualifies for pruning, do not write redundant backups or mutate live tabs
  if (plan.totalPruned === 0) {
    return {
      dryRun: false,
      noOp: true,
      plan,
      purgedLingeringProofs,
      durationMs: Date.now() - startMs,
    };
  }

  // Step 1: Mandatory verified backup snapshot BEFORE any mutation
  const redactedBackup = buildRedactedBackupSnapshot({
    snapshot,
    year: options.year,
    retainDays: options.retainDays,
    cutoffIso: plan.cutoffIso,
    archivedAt: now.toISOString(),
  });
  const backupVerification = verifyBackupSnapshot(redactedBackup, redactedBackup.rowCounts);
  if (!backupVerification.valid) {
    throw new Error(`Backup verification failed before save: ${backupVerification.error}`);
  }
  const { location: backupLocation } = await gateway.saveAndVerifyBackup(redactedBackup);

  // Step 2: Apply overwrite-then-clear-tail across pruned tabs + ApartmentStats
  const updates: Array<{
    tab: SheetTabName;
    lastCol: string;
    keptRows: string[][];
    originalRowCount: number;
  }> = [];

  if (plan.summary.Bookings.pruned > 0) {
    updates.push({
      tab: SHEET_TABS.BOOKINGS,
      lastCol: TAB_LAST_COL[SHEET_TABS.BOOKINGS],
      keptRows: plan.keptTabs.Bookings,
      originalRowCount: plan.originalCounts.Bookings,
    });
  }
  if (plan.summary.InspectionPhotos.pruned > 0) {
    updates.push({
      tab: SHEET_TABS.INSPECTION_PHOTOS,
      lastCol: TAB_LAST_COL[SHEET_TABS.INSPECTION_PHOTOS],
      keptRows: plan.keptTabs.InspectionPhotos,
      originalRowCount: plan.originalCounts.InspectionPhotos,
    });
  }
  if (plan.summary.RegistrationRequests.pruned > 0 || purgedLingeringProofs > 0) {
    updates.push({
      tab: SHEET_TABS.REGISTRATION_REQUESTS,
      lastCol: TAB_LAST_COL[SHEET_TABS.REGISTRATION_REQUESTS],
      keptRows: plan.keptTabs.RegistrationRequests,
      originalRowCount: plan.originalCounts.RegistrationRequests,
    });
  }
  if (plan.summary.AuditLog.pruned > 0) {
    updates.push({
      tab: SHEET_TABS.AUDIT_LOG,
      lastCol: TAB_LAST_COL[SHEET_TABS.AUDIT_LOG],
      keptRows: plan.keptTabs.AuditLog,
      originalRowCount: plan.originalCounts.AuditLog,
    });
  }
  if (plan.summary.AccessCredentials.pruned > 0) {
    updates.push({
      tab: SHEET_TABS.ACCESS_CREDENTIALS,
      lastCol: TAB_LAST_COL[SHEET_TABS.ACCESS_CREDENTIALS],
      keptRows: plan.keptTabs.AccessCredentials,
      originalRowCount: plan.originalCounts.AccessCredentials,
    });
  }
  if (plan.summary.ResourceLoans.pruned > 0) {
    updates.push({
      tab: SHEET_TABS.RESOURCE_LOANS,
      lastCol: TAB_LAST_COL[SHEET_TABS.RESOURCE_LOANS],
      keptRows: plan.keptTabs.ResourceLoans,
      originalRowCount: plan.originalCounts.ResourceLoans,
    });
  }

  await gateway.applyPruneAndStats({
    updates,
    apartmentStatsRows: plan.keptTabs.ApartmentStats,
    originalApartmentStatsCount: plan.originalCounts.ApartmentStats,
  });

  // Step 3: Append structured SHEET_ARCHIVED audit log entry
  const hasSafetyHoldbacks =
    plan.skippedSafety.nukiNotTerminal > 0 ||
    plan.skippedSafety.requestUnpurgedProof > 0 ||
    plan.skippedSafety.photosUnreviewedOrFlagged > 0;
  const durationMs = Date.now() - startMs;

  await gateway.appendAuditEntry({
    timestamp: new Date().toISOString(),
    actor_id: options.actorId ?? 'CLI:ARCHIVE',
    action: 'SHEET_ARCHIVED',
    booking_id: `ARCHIVE-${options.year}`,
    status: hasSafetyHoldbacks ? 'warn' : 'ok',
    details:
      `year=${options.year} cutoff=${plan.cutoffIso} retainDays=${options.retainDays} ` +
      `sha256=${redactedBackup.sha256.slice(0, 12)} ` +
      `pruned={bookings:${plan.summary.Bookings.pruned},photos:${plan.summary.InspectionPhotos.pruned},` +
      `requests:${plan.summary.RegistrationRequests.pruned},audit:${plan.summary.AuditLog.pruned},` +
      `creds:${plan.summary.AccessCredentials.pruned},loans:${plan.summary.ResourceLoans.pruned}} ` +
      `skipped={nuki:${plan.skippedSafety.nukiNotTerminal},photos:${plan.skippedSafety.photosUnreviewedOrFlagged},` +
      `proofs:${plan.skippedSafety.requestUnpurgedProof}} durationMs=${durationMs}`,
  });

  // Step 4: Optional copy to a human-created Google Sheet archive (0 SA Drive quota)
  if (options.archiveSpreadsheetId && gateway.writeArchiveSpreadsheet) {
    await gateway.writeArchiveSpreadsheet(options.archiveSpreadsheetId, redactedBackup);
  }

  return {
    dryRun: false,
    noOp: false,
    plan,
    backupLocation,
    backupSha256: redactedBackup.sha256,
    archiveSpreadsheetId: options.archiveSpreadsheetId,
    purgedLingeringProofs,
    durationMs,
  };
}

/**
 * Projects an `ArchiveWorkflowResult` into a PII/secret-free JSON summary safe for stdout/CI logs
 * (never emits raw `keptTabs`, live `nuki_access_code`, `proof_file_id`, or resident contact data).
 */
export function sanitizeArchiveResultForJson(result: ArchiveWorkflowResult) {
  return {
    dryRun: result.dryRun,
    noOp: result.noOp,
    year: result.plan.year,
    retainDays: result.plan.retainDays,
    cutoffIso: result.plan.cutoffIso,
    pruneCredentials: result.plan.pruneCredentials,
    summary: result.plan.summary,
    totalPruned: result.plan.totalPruned,
    skippedSafety: result.plan.skippedSafety,
    requestsWithUnpurgedProofCount: result.plan.requestsWithUnpurgedProofs.length,
    orphanIssuedNukiBookingIds: result.plan.orphanIssuedNukiBookingIds,
    statsDelta: result.plan.statsDelta,
    warnings: result.plan.warnings,
    backupLocation: result.backupLocation,
    backupSha256: result.backupSha256,
    archiveSpreadsheetId: result.archiveSpreadsheetId,
    purgedLingeringProofs: result.purgedLingeringProofs,
    durationMs: result.durationMs,
  };
}
