import { describe, expect, it, vi } from 'vitest';
import {
  ALL_TAB_ORDER,
  buildRedactedBackupSnapshot,
  classifyArchivePlan,
  computeArchiveCutoff,
  parseArchiveArgs,
  runArchiveWorkflow,
  sanitizeArchiveResultForJson,
  verifyBackupSnapshot,
  type ArchiveGateway,
  type RedactedArchiveSnapshot,
  type SheetSnapshotData,
  type SheetTabName,
} from '@/lib/sheets/archive';
import {
  SHEET_TABS,
  auditToRow,
  bookingToRow,
  credentialToRow,
  photoToRow,
  registrationRequestToRow,
  residentToRow,
  settingsToRows,
} from '@/lib/sheets/schema';
import {
  DEFAULT_SETTINGS,
  type AccessCredential,
  type AuditLogEntry,
  type Booking,
  type InspectionPhoto,
  type RegistrationRequest,
  type Resident,
} from '@/lib/types';

function makeEmptySnapshot(): SheetSnapshotData {
  const tabs = {} as Record<SheetTabName, string[][]>;
  for (const t of ALL_TAB_ORDER) tabs[t] = [];
  tabs[SHEET_TABS.SETTINGS] = settingsToRows(DEFAULT_SETTINGS);
  tabs[SHEET_TABS.RESIDENTS] = [
    residentToRow({
      resident_id: 'RES-1',
      full_name: 'Dana Cohen',
      apartment: '4B',
      email: 'dana@test.house',
      phone_e164: '+972502222222',
      role: 'resident',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
      occupancy_role: 'tenant',
      clubroom_enabled: true,
      lease_start_date: '2026-06-01',
      lease_end_date: '2027-06-01',
      verified_by: 'RES-ADMIN',
      updated_at: '2026-06-01T10:00:00.000Z',
    }),
  ];
  return {
    spreadsheetId: 'SHEET-PROD-1',
    spreadsheetTitle: 'Oakwood Portal DB',
    tabs,
  };
}

function makeBooking(overrides: Partial<Booking>): Booking {
  return {
    booking_id: 'BK-1',
    resident_id: 'RES-1',
    apartment: '4B',
    resident_name: 'Dana Cohen',
    date: '2026-03-10',
    start_time: '18:00',
    end_time: '20:00',
    start_iso: '2026-03-10T16:00:00.000Z',
    end_iso: '2026-03-10T18:00:00.000Z',
    event_title: 'Birthday',
    guests_count: 10,
    status: 'completed',
    nuki_status: 'cleaned_up',
    nuki_auth_id: 'AUTH-1',
    nuki_auth_type: 'keypad_pin',
    nuki_access_code: '482913',
    before_photos_status: 'complete',
    after_photos_status: 'complete',
    post_booking_reminder_sent: true,
    overdue_alert_sent: false,
    admin_notes: '',
    created_at: '2026-03-01T10:00:00.000Z',
    updated_at: '2026-03-10T20:00:00.000Z',
    ...overrides,
  };
}

function makePhoto(overrides: Partial<InspectionPhoto>): InspectionPhoto {
  return {
    photo_id: 'PH-1',
    booking_id: 'BK-1',
    checkpoint_id: 'CHK-KITCHEN',
    checkpoint_label: 'מטבח',
    stage: 'after',
    storage_file_id: 'DRV-PH-1',
    uploaded_by: 'RES-1',
    uploaded_at: '2026-03-10T19:00:00.000Z',
    resident_note: '',
    admin_review_status: 'ok',
    ...overrides,
  };
}

function makeRequest(overrides: Partial<RegistrationRequest>): RegistrationRequest {
  return {
    request_id: 'REQ-1',
    request_type: 'new_tenant',
    apartment: '4B',
    applicant_name: 'Tomer',
    applicant_email: 'tomer@test.house',
    applicant_phone: '+972541112233',
    claimed_role: 'tenant',
    lease_start: '2025-01-01',
    lease_end: '2026-01-01',
    requested_clubroom: true,
    requested_intercom_json: '',
    requested_parking_json: '',
    replaces_credential_ids: '',
    proof_file_id: '',
    proof_type: 'lease',
    owner_approval_status: 'owner_approved',
    owner_approved_by: 'RES-OWNER',
    committee_status: 'approved',
    reviewed_by: 'RES-ADMIN',
    review_note: '',
    created_at: '2026-02-01T10:00:00.000Z',
    updated_at: '2026-02-02T10:00:00.000Z',
    ...overrides,
  };
}

function makeCredential(overrides: Partial<AccessCredential>): AccessCredential {
  return {
    credential_id: 'CRED-1',
    apartment: '4B',
    resident_id: 'RES-1',
    system: 'parking',
    gate_id: 'GATE-MAIN',
    credential_type: 'gate_phone',
    value: '+972502222222',
    label: 'Dana',
    parking_spot: 'P-14',
    status: 'revoked',
    external_ref: 'PG-99',
    requested_at: '2025-01-01T10:00:00.000Z',
    provisioned_at: '2025-01-02T10:00:00.000Z',
    provisioned_by: 'RES-ADMIN',
    revoked_at: '2026-04-01T10:00:00.000Z',
    notes: '',
    ...overrides,
  };
}

function makeAudit(overrides: Partial<AuditLogEntry>): AuditLogEntry {
  return {
    timestamp: '2026-03-10T20:00:00.000Z',
    actor_id: 'RES-1',
    action: 'BOOKING_CREATED',
    booking_id: 'BK-1',
    status: 'ok',
    details: 'ok',
    ...overrides,
  };
}

describe('Yearly Sheet Archive & Prune Planner', () => {
  it('enforces safe CLI defaults, upper-bound cutoff semantics, and retention guardrails', () => {
    const jan2027 = new Date('2027-01-15T03:00:00.000Z');
    const defaults = parseArchiveArgs([], jan2027);
    expect(defaults.dryRun).toBe(true);
    expect(defaults.year).toBe(2026);
    expect(defaults.retainDays).toBe(90);
    expect(defaults.pruneCredentials).toBe(false);

    // Rejects future year, current year without --force, and <35 retain days without --force
    expect(() => parseArchiveArgs(['--year', '2028'], jan2027)).toThrow(/future/);
    expect(() => parseArchiveArgs(['--year', '2027'], jan2027)).toThrow(/current calendar year/);
    expect(() => parseArchiveArgs(['--retain-days', '14'], jan2027)).toThrow(/35-day floor/);
    expect(parseArchiveArgs(['--year', '2027', '--retain-days', '14', '--force'], jan2027).year).toBe(2027);

    // Jan 15, 2027 with --year 2026 --retain-days 90 -> cutoff is Oct 17, 2026 (Nov-Dec 2026 retained!)
    const cutoffJan2027 = computeArchiveCutoff({ year: 2026, retainDays: 90, now: jan2027 });
    expect(cutoffJan2027.cutoffIso.slice(0, 10)).toBe('2026-10-17');

    // Jan 15, 2028 with --year 2027 --retain-days 90 -> cutoff is Oct 17, 2027, so Nov-Dec 2026 rows ARE swept!
    const jan2028 = new Date('2028-01-15T03:00:00.000Z');
    const cutoffJan2028 = computeArchiveCutoff({ year: 2027, retainDays: 90, now: jan2028 });
    expect(Date.parse('2026-11-20T12:00:00.000Z')).toBeLessThan(cutoffJan2028.cutoffMs);
  });

  it('enforces all hardware, privacy, dispute, and referential-integrity holdback invariants', () => {
    const now = new Date('2027-01-15T03:00:00.000Z');
    const snap = makeEmptySnapshot();

    snap.tabs[SHEET_TABS.BOOKINGS] = [
      // Prunable: old completed & cleaned up
      makeBooking({ booking_id: 'BK-OLD-OK' }),
      // KEEP: unsettled Nuki (issued)
      makeBooking({ booking_id: 'BK-NUKI-ISSUED', nuki_status: 'issued', nuki_auth_id: '' }),
      // KEEP: non-empty nuki_auth_id with not_required (pointer guard)
      makeBooking({ booking_id: 'BK-NUKI-PTR', nuki_status: 'not_required', nuki_auth_id: 'AUTH-99' }),
      // KEEP: overdue after-photos
      makeBooking({ booking_id: 'BK-OVERDUE', after_photos_status: 'overdue' }),
      // KEEP: linked photo is issue_flagged
      makeBooking({ booking_id: 'BK-FLAGGED' }),
      // KEEP: active confirmed booking
      makeBooking({ booking_id: 'BK-CONFIRMED', status: 'confirmed' }),
      // KEEP: created >90d ago, but cancelled 15d ago (within 30d window!)
      makeBooking({
        booking_id: 'BK-RECENT-CANCEL',
        status: 'cancelled',
        nuki_status: 'revoked',
        end_iso: '2026-08-01T18:00:00.000Z',
        updated_at: '2026-12-31T10:00:00.000Z',
      }),
      // KEEP: unparseable end_iso (fail-closed)
      makeBooking({ booking_id: 'BK-BAD-DATE', end_iso: 'not-a-date' }),
    ].map(bookingToRow);

    snap.tabs[SHEET_TABS.INSPECTION_PHOTOS] = [
      makePhoto({ photo_id: 'PH-PRUNE', booking_id: 'BK-OLD-OK', admin_review_status: 'ok' }),
      makePhoto({ photo_id: 'PH-FLAGGED', booking_id: 'BK-FLAGGED', admin_review_status: 'issue_flagged' }),
      makePhoto({
        photo_id: 'PH-ORPHAN-OK',
        booking_id: 'BK-ALREADY-GONE',
        admin_review_status: 'ok',
        uploaded_at: '2026-02-01T10:00:00.000Z',
      }),
      makePhoto({
        photo_id: 'PH-ORPHAN-FLAGGED',
        booking_id: 'BK-ALREADY-GONE-2',
        admin_review_status: 'issue_flagged',
        uploaded_at: '2026-02-01T10:00:00.000Z',
      }),
    ].map(photoToRow);

    snap.tabs[SHEET_TABS.REGISTRATION_REQUESTS] = [
      makeRequest({ request_id: 'REQ-PRUNE', committee_status: 'approved', proof_file_id: '' }),
      makeRequest({ request_id: 'REQ-PENDING', committee_status: 'pending', replaces_credential_ids: 'CRED-REFERENCED' }),
      makeRequest({ request_id: 'REQ-UNPURGED-PROOF', committee_status: 'approved', proof_file_id: 'DRV-PROOF-99' }),
    ].map(registrationRequestToRow);

    snap.tabs[SHEET_TABS.ACCESS_CREDENTIALS] = [
      // Prunable when --prune-credentials: revoked > 90d ago
      makeCredential({ credential_id: 'CRED-REVOKED-OLD', status: 'revoked', revoked_at: '2026-03-01T10:00:00.000Z' }),
      // KEEP: requested 2 years ago, revoked ONLY 10 days ago (drift audit window!)
      makeCredential({
        credential_id: 'CRED-REVOKED-RECENT',
        status: 'revoked',
        requested_at: '2025-01-01T10:00:00.000Z',
        revoked_at: '2027-01-05T10:00:00.000Z',
      }),
      // KEEP: referenced by pending RegistrationRequest
      makeCredential({ credential_id: 'CRED-REFERENCED', status: 'revoked', revoked_at: '2026-03-01T10:00:00.000Z' }),
      // KEEP: active & pending_revocation must NEVER be pruned
      makeCredential({ credential_id: 'CRED-ACTIVE', status: 'active' }),
      makeCredential({ credential_id: 'CRED-PENDING-REV', status: 'pending_revocation' }),
    ].map(credentialToRow);

    snap.tabs[SHEET_TABS.AUDIT_LOG] = [
      // Prunable: old audit on pruned booking
      makeAudit({ timestamp: '2026-03-10T10:00:00.000Z', booking_id: 'BK-OLD-OK', action: 'BOOKING_CREATED' }),
      // KEEP: BOOKING_CANCELLED on kept booking (needed by usage-stats)
      makeAudit({ timestamp: '2026-08-01T10:00:00.000Z', booking_id: 'BK-RECENT-CANCEL', action: 'BOOKING_CANCELLED' }),
      // KEEP: LEASE_EXPIRY_WARNING_SENT for active future lease 2027-06-01
      makeAudit({
        timestamp: '2026-06-05T10:00:00.000Z',
        booking_id: 'RES-1',
        action: 'LEASE_EXPIRY_WARNING_SENT',
        details: 'lease_end=2027-06-01',
      }),
    ].map(auditToRow);

    const plan = classifyArchivePlan(snap, {
      year: 2026,
      retainDays: 90,
      pruneCredentials: true,
      now,
    });

    // Bookings: only BK-OLD-OK pruned
    expect(plan.summary.Bookings).toEqual({ before: 8, pruned: 1, kept: 7 });
    expect(plan.skippedSafety.nukiNotTerminal).toBe(2);
    expect(plan.orphanIssuedNukiBookingIds).toEqual(['BK-NUKI-ISSUED']);
    expect(plan.skippedSafety.bookingOverduePhotos).toBe(1);
    expect(plan.skippedSafety.photosUnreviewedOrFlagged).toBe(1);
    expect(plan.skippedSafety.bookingInvalidDate).toBe(1);

    // Photos: PH-PRUNE & PH-ORPHAN-OK pruned; flagged kept
    expect(plan.summary.InspectionPhotos).toEqual({ before: 4, pruned: 2, kept: 2 });

    // Requests: only REQ-PRUNE pruned; pending & unpurged proof kept
    expect(plan.summary.RegistrationRequests).toEqual({ before: 3, pruned: 1, kept: 2 });
    expect(plan.skippedSafety.requestUnpurgedProof).toBe(1);

    // Credentials: only CRED-REVOKED-OLD pruned
    expect(plan.summary.AccessCredentials).toEqual({ before: 5, pruned: 1, kept: 4 });
    expect(plan.skippedSafety.credentialDriftWindow).toBe(1);
    expect(plan.skippedSafety.credentialReferencedByRequest).toBe(1);
    expect(plan.skippedSafety.credentialInFlight).toBe(2);

    // AuditLog: only old audit for pruned booking pruned
    expect(plan.summary.AuditLog).toEqual({ before: 3, pruned: 1, kept: 2 });

    // ApartmentStats 30d bookings, overduePhotos, and flaggedPhotos remain identical!
    expect(plan.statsDelta.after.bookings30d).toBe(plan.statsDelta.before.bookings30d);
    expect(plan.statsDelta.after.overduePhotos).toBe(plan.statsDelta.before.overduePhotos);
    expect(plan.statsDelta.after.flaggedPhotos).toBe(plan.statsDelta.before.flaggedPhotos);
    expect(plan.statsDelta.after.totalBookings).toBe(plan.statsDelta.before.totalBookings - 1);
  });

  it('redacts nuki_access_code and proof_file_id in backup snapshots and verifies SHA-256 integrity', () => {
    const snap = makeEmptySnapshot();
    snap.tabs[SHEET_TABS.BOOKINGS] = [bookingToRow(makeBooking({ nuki_access_code: '654321' }))];
    snap.tabs[SHEET_TABS.REGISTRATION_REQUESTS] = [
      registrationRequestToRow(makeRequest({ proof_file_id: 'SECRET-DRIVE-PROOF-ID' })),
    ];

    const redacted = buildRedactedBackupSnapshot({
      snapshot: snap,
      year: 2026,
      retainDays: 90,
      cutoffIso: '2026-10-17T00:00:00.000Z',
    });

    expect(redacted.tabs[SHEET_TABS.BOOKINGS][0][14]).toBe('[REDACTED]');
    expect(redacted.tabs[SHEET_TABS.REGISTRATION_REQUESTS][0][13]).toBe('');
    expect(verifyBackupSnapshot(redacted, redacted.rowCounts).valid).toBe(true);

    // Tampering with a single cell fails checksum verification
    const tampered: RedactedArchiveSnapshot = {
      ...redacted,
      tabs: {
        ...redacted.tabs,
        [SHEET_TABS.BOOKINGS]: [['TAMPERED', ...redacted.tabs[SHEET_TABS.BOOKINGS][0].slice(1)]],
      },
    };
    expect(verifyBackupSnapshot(tampered).valid).toBe(false);
  });

  it('guarantees dry-run zero mutations, aborts on backup failure, actively purges lingering proofs, and is idempotent on re-run', async () => {
    const now = new Date('2027-01-15T03:00:00.000Z');
    const liveState = makeEmptySnapshot();
    liveState.tabs[SHEET_TABS.BOOKINGS] = [bookingToRow(makeBooking({ booking_id: 'BK-OLD-1' }))];
    liveState.tabs[SHEET_TABS.REGISTRATION_REQUESTS] = [
      registrationRequestToRow(makeRequest({ request_id: 'REQ-PURGE-OK', proof_file_id: 'DRV-OK' })),
      registrationRequestToRow(makeRequest({ request_id: 'REQ-PURGE-FAIL', proof_file_id: 'DRV-FAIL' })),
    ];

    const saveBackupSpy = vi.fn(async () => ({ location: '.archives/test.json' }));
    const applySpy = vi.fn(async ({ updates, apartmentStatsRows }: Parameters<ArchiveGateway['applyPruneAndStats']>[0]) => {
      for (const u of updates) {
        liveState.tabs[u.tab] = u.keptRows;
      }
      liveState.tabs[SHEET_TABS.APARTMENT_STATS] = apartmentStatsRows;
    });
    const auditSpy = vi.fn(async () => {});
    const purgeSpy = vi.fn(async (id: string) => id === 'DRV-OK');

    const gateway: ArchiveGateway = {
      readSnapshot: async () => structuredClone(liveState),
      purgeProofFile: purgeSpy,
      saveAndVerifyBackup: saveBackupSpy,
      applyPruneAndStats: applySpy,
      appendAuditEntry: auditSpy,
    };

    // 1. Dry-run performs ZERO writes, backups, or proof purges
    const dryRes = await runArchiveWorkflow(gateway, { year: 2026, retainDays: 90, dryRun: true, now });
    expect(dryRes.dryRun).toBe(true);
    expect(saveBackupSpy).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();
    expect(purgeSpy).not.toHaveBeenCalled();

    // 2. Backup failure aborts BEFORE any live sheet mutation
    const failingGateway: ArchiveGateway = {
      ...gateway,
      saveAndVerifyBackup: async () => {
        throw new Error('Disk full');
      },
    };
    await expect(
      runArchiveWorkflow(failingGateway, { year: 2026, retainDays: 90, dryRun: false, now })
    ).rejects.toThrow(/Disk full/);
    expect(applySpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();

    // 3. Apply succeeds: actively purges DRV-OK & prunes REQ-PURGE-OK, keeps REQ-PURGE-FAIL (DRV-FAIL), prunes BK-OLD-1
    const applyRes = await runArchiveWorkflow(gateway, { year: 2026, retainDays: 90, dryRun: false, now });
    expect(applyRes.noOp).toBe(false);
    expect(applyRes.purgedLingeringProofs).toBe(1);
    expect(applyRes.plan.summary.Bookings.pruned).toBe(1);
    expect(applyRes.plan.summary.RegistrationRequests.pruned).toBe(1);
    expect(applyRes.plan.skippedSafety.requestUnpurgedProof).toBe(1);
    expect(saveBackupSpy).toHaveBeenCalledTimes(1);
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(liveState.tabs[SHEET_TABS.BOOKINGS]).toHaveLength(0);
    expect(liveState.tabs[SHEET_TABS.REGISTRATION_REQUESTS]).toHaveLength(1);
    expect(liveState.tabs[SHEET_TABS.REGISTRATION_REQUESTS][0][0]).toBe('REQ-PURGE-FAIL');

    // 4. Re-run after clean completion is an idempotent no-op (zero extra backups or live writes)
    saveBackupSpy.mockClear();
    applySpy.mockClear();
    auditSpy.mockClear();
    const rerunRes = await runArchiveWorkflow(gateway, { year: 2026, retainDays: 90, dryRun: false, now });
    expect(rerunRes.noOp).toBe(true);
    expect(saveBackupSpy).not.toHaveBeenCalled();
    expect(applySpy).not.toHaveBeenCalled();
    expect(auditSpy).not.toHaveBeenCalled();

    // 5. sanitizeArchiveResultForJson NEVER leaks keptTabs, live door PINs, proof_file_id, or resident PII
    const safeJson = JSON.stringify(sanitizeArchiveResultForJson(dryRes));
    expect(safeJson).not.toContain('482913');
    expect(safeJson).not.toContain('DRV-OK');
    expect(safeJson).not.toContain('DRV-FAIL');
    expect(safeJson).not.toContain('keptTabs');
    expect(JSON.parse(safeJson).requestsWithUnpurgedProofCount).toBe(2);
  });

  it('extracts spreadsheet ID from --archive-spreadsheet-id URL, keeps credentials untouched by default, and enforces 90d AuditLog floor', () => {
    const jan2027 = new Date('2027-01-15T03:00:00.000Z');
    const parsed = parseArchiveArgs(
      [
        '--archive-spreadsheet-id',
        'https://docs.google.com/spreadsheets/d/1ArchiveSheetId1234567890abcd/edit#gid=0',
      ],
      jan2027
    );
    expect(parsed.archiveSpreadsheetId).toBe('1ArchiveSheetId1234567890abcd');

    const snap = makeEmptySnapshot();
    snap.tabs[SHEET_TABS.ACCESS_CREDENTIALS] = [
      credentialToRow(makeCredential({ credential_id: 'CRED-OLD', status: 'revoked', revoked_at: '2026-01-01T00:00:00.000Z' })),
    ];
    snap.tabs[SHEET_TABS.AUDIT_LOG] = [
      // 60 days old (< 90d audit floor even when retainDays=45 without --force)
      auditToRow(makeAudit({ timestamp: '2026-11-16T00:00:00.000Z', booking_id: '' })),
    ];

    const plan = classifyArchivePlan(snap, {
      year: 2026,
      retainDays: 45,
      pruneCredentials: false,
      force: false,
      now: jan2027,
    });
    expect(plan.summary.AccessCredentials.pruned).toBe(0);
    expect(plan.summary.AuditLog.pruned).toBe(0);
  });

  it('redacts both ResourceLoans Nuki PIN columns in backups and holds back unreturned or unsettled-Nuki loans', () => {
    const now = new Date('2027-01-15T03:00:00.000Z');
    const snap = makeEmptySnapshot();

    const makeLoanRow = (
      id: string,
      status: 'confirmed' | 'returned' | 'cancelled',
      endIso: string,
      pickupCode: string,
      pickupStatus: 'not_required' | 'issued' | 'cleaned_up' | 'revoked',
      returnCode: string,
      returnStatus: 'not_required' | 'issued' | 'cleaned_up' | 'revoked'
    ): string[] => [
      id,
      'chairs',
      'RES-1',
      '4B',
      'Dana Cohen',
      '8',
      '',
      '2026-04-01',
      '10:00',
      '2026-04-02',
      '10:00',
      '2026-04-01T07:00:00.000Z',
      endIso,
      status,
      'family dinner',
      '', // col 15: admin_notes
      'AUTH-P', // col 16: nuki_pickup_auth_id
      pickupCode, // col 17: nuki_pickup_code
      pickupStatus, // col 18: nuki_pickup_status
      'AUTH-R', // col 19: nuki_return_auth_id
      returnCode, // col 20: nuki_return_code
      returnStatus, // col 21: nuki_return_status
      status === 'returned' ? '2026-04-02T11:00:00.000Z' : '',
      status === 'returned' ? 'RES-1' : '',
      'false',
      '2026-03-25T10:00:00.000Z',
      '2026-04-02T11:00:00.000Z',
    ];

    snap.tabs[SHEET_TABS.RESOURCE_LOANS] = [
      // 1. Returned & cleaned up old loan -> eligible to prune
      makeLoanRow('LN-OLD-OK', 'returned', '2026-04-02T07:00:00.000Z', '111222', 'cleaned_up', '333444', 'cleaned_up'),
      // 2. Old unreturned confirmed loan -> MUST be held back!
      makeLoanRow('LN-UNRETURNED', 'confirmed', '2026-04-02T07:00:00.000Z', '555666', 'issued', '777888', 'issued'),
      // 3. Returned loan whose return Nuki PIN is still 'issued' -> MUST be held back!
      makeLoanRow('LN-UNSETTLED-NUKI', 'returned', '2026-04-02T07:00:00.000Z', '999111', 'cleaned_up', '888222', 'issued'),
    ];

    const backup = buildRedactedBackupSnapshot({
      snapshot: snap,
      year: 2026,
      retainDays: 90,
      cutoffIso: '2026-10-17T03:00:00.000Z',
      archivedAt: now.toISOString(),
    });
    const backupJson = JSON.stringify(backup);
    expect(backupJson).not.toContain('111222');
    expect(backupJson).not.toContain('333444');
    expect(backupJson).not.toContain('555666');
    expect(backupJson).not.toContain('777888');
    expect(backupJson).not.toContain('999111');
    expect(backupJson).not.toContain('888222');
    // Both PIN columns (idx 17 and idx 20) are redacted
    expect(backup.tabs[SHEET_TABS.RESOURCE_LOANS][0][17]).toBe('[REDACTED]');
    expect(backup.tabs[SHEET_TABS.RESOURCE_LOANS][0][20]).toBe('[REDACTED]');
    expect(verifyBackupSnapshot(backup).valid).toBe(true);

    const plan = classifyArchivePlan(snap, { year: 2026, retainDays: 90, now });
    expect(plan.summary.ResourceLoans.pruned).toBe(1);
    expect(plan.summary.ResourceLoans.kept).toBe(2);
    expect(plan.keptTabs[SHEET_TABS.RESOURCE_LOANS].map((r) => r[0])).toEqual([
      'LN-UNRETURNED',
      'LN-UNSETTLED-NUKI',
    ]);
  });
});
