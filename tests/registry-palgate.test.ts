import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryRepo } from './helpers/in-memory-repo';
import { setRepositoryForTests } from '@/lib/sheets/repository';
import { MemoryRateLimitStore, setRateLimitStoreForTests } from '@/lib/security/rate-limit';
import {
  createBookingForResident,
  saveWizardPhoto,
  suspendResidentAccess,
} from '@/lib/bookings/service';
import { setPhotoStorageForTests, type PhotoStorageAdapter } from '@/lib/storage/adapter';
import {
  computePalGateDrift,
  formatPalGateCsv,
  formatPalGatePhone,
  normalizeIsraeliPhone,
  normalizeLicensePlate,
  parsePalGateExportText,
} from '@/lib/access/palgate';
import {
  countUniqueQuotaUsage,
  getApartmentQuotaLimit,
  validateQuotaForAddition,
} from '@/lib/access/quotas';
import {
  consumeRegistrationToken,
  endorseTenantRequest,
  markCredentialDone,
  offboardResident,
  requestRegistrationOtp,
  reviewRegistrationRequest,
  runRegistryLifecycleSync,
  signRegistrationToken,
  submitAccessChangeRequest,
  submitMoveOutRequest,
  submitRegistrationRequest,
  verifyRegistrationOtp,
} from '@/lib/registry/service';
import { getVisiblePortalModules } from '@/lib/portal/modules';
import { DEFAULT_SETTINGS, parseAccessGates } from '@/lib/types';

describe('PalGate Multi-Gate Utilities, Quotas & Drift Audit', () => {
  it('normalizes Israeli phone numbers and license plates cleanly', () => {
    expect(normalizeIsraeliPhone('050-123-4567')).toBe('+972501234567');
    expect(normalizeIsraeliPhone('972547778899')).toBe('+972547778899');
    expect(normalizeIsraeliPhone('+972 52 999 8877')).toBe('+972529998877');
    expect(normalizeIsraeliPhone('invalid')).toBeNull();
    expect(formatPalGatePhone('+972501234567')).toBe('972501234567');

    expect(normalizeLicensePlate('123-45-678')).toBe('12345678');
    expect(normalizeLicensePlate('12-345-67')).toBe('1234567');
    expect(normalizeLicensePlate('1234')).toBeNull();
  });

  it('escapes formula injection in PalGate CSV export and computes per-gate drift accurately', () => {
    const gates = new Map(parseAccessGates(DEFAULT_SETTINGS.access_gates_json).map((g) => [g.gate_id, g]));
    const creds = [
      {
        credential_id: 'C1',
        apartment: '4B',
        resident_id: 'RES-001',
        system: 'parking' as const,
        gate_id: 'GATE-L1',
        credential_type: 'gate_phone' as const,
        value: '+972502222222',
        label: '=HYPERLINK("evil")',
        parking_spot: 'P-14',
        status: 'active' as const,
        external_ref: '',
        requested_at: '',
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'C2',
        apartment: '4B',
        resident_id: 'RES-001',
        system: 'parking' as const,
        gate_id: 'GATE-L1',
        credential_type: 'gate_phone' as const,
        value: '+972503333333',
        label: 'Omer',
        parking_spot: 'P-14',
        status: 'approved_to_provision' as const,
        external_ref: '',
        requested_at: '',
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: '',
      },
    ];

    const csv = formatPalGateCsv(creds, gates);
    expect(csv).toContain("'=HYPERLINK");
    expect(csv).toContain('972502222222');

    const parsed = parsePalGateExportText(
      'Name,Phone\nDana Cohen,972502222222\nOld Tenant,050-8889999\n'
    );
    expect(parsed).toHaveLength(2);

    const drift = computePalGateDrift({
      gateId: 'GATE-L1',
      palgateRows: parsed,
      credentials: creds,
    });
    expect(drift.matchedCount).toBe(1);
    expect(drift.ghostInPalGate.map((g) => g.phoneE164)).toEqual(['+972508889999']);
    expect(drift.missingInPalGate.map((c) => c.value)).toEqual(['+972503333333']);
  });

  it('counts one phone fanned across multiple PalGate gates as a single quota slot and supports paired replace', () => {
    const repo = new InMemoryRepo();
    const apt = repo.apartments[1]; // 4B, max_parking_phones=2
    const creds = [
      {
        credential_id: 'C1',
        apartment: '4B',
        resident_id: 'RES-001',
        system: 'parking' as const,
        gate_id: 'GATE-MAIN',
        credential_type: 'gate_phone' as const,
        value: '+972502222222',
        label: 'Dana',
        parking_spot: 'P-14',
        status: 'active' as const,
        external_ref: '',
        requested_at: '',
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'C2',
        apartment: '4B',
        resident_id: 'RES-001',
        system: 'parking' as const,
        gate_id: 'GATE-L1',
        credential_type: 'gate_phone' as const,
        value: '+972502222222',
        label: 'Dana',
        parking_spot: 'P-14',
        status: 'active' as const,
        external_ref: '',
        requested_at: '',
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'C3',
        apartment: '4B',
        resident_id: 'RES-001',
        system: 'parking' as const,
        gate_id: 'GATE-MAIN',
        credential_type: 'gate_phone' as const,
        value: '+972504444444',
        label: 'Partner',
        parking_spot: 'P-14',
        status: 'active' as const,
        external_ref: '',
        requested_at: '',
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: '',
      },
    ];

    expect(
      countUniqueQuotaUsage({
        credentials: creds,
        apartment: '4B',
        system: 'parking',
        credentialType: 'gate_phone',
      })
    ).toBe(2);

    // Adding a 3rd unique phone without replacing fails quota
    const blocked = validateQuotaForAddition({
      apartment: apt,
      apartmentId: '4B',
      settings: repo.settings,
      existingCredentials: creds,
      system: 'parking',
      credentialType: 'gate_phone',
      addingValues: ['+972509999999'],
    });
    expect(blocked.valid).toBe(false);

    // Replacing C1 frees Dana's phone across BOTH gates -> allowed
    const allowed = validateQuotaForAddition({
      apartment: apt,
      apartmentId: '4B',
      settings: repo.settings,
      existingCredentials: creds,
      system: 'parking',
      credentialType: 'gate_phone',
      addingValues: ['+972509999999'],
      replacingCredentialIds: ['C1'],
    });
    expect(allowed.valid).toBe(true);
  });
});

describe('End-to-End Registry, Committee-Only Approvals, Multi-Gate Fan-Out & Club Room Photo Alerts', () => {
  let repo: InMemoryRepo;

  beforeEach(() => {
    repo = new InMemoryRepo();
    setRepositoryForTests(repo);
    setRateLimitStoreForTests(new MemoryRateLimitStore());
  });

  it('enforces committee-only approval for registrations, access removals, and move-out cascades', async () => {
    // 1. Registration OTP flow
    const otpReq = await requestRegistrationOtp('tomer@test.house', '127.0.0.1');
    expect(otpReq.ok).toBe(true);
    expect(otpReq.demoCode).toMatch(/^\d{6}$/);

    const otpVer = await verifyRegistrationOtp(otpReq.challengeToken!, otpReq.demoCode!, '127.0.0.1');
    expect(otpVer.ok).toBe(true);
    expect(otpVer.email).toBe('tomer@test.house');

    // 2. Tenant self-registers for Apt 4B (which has verified owner Dana RES-001 & 2 PalGate gates)
    const soonLeaseEnd = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const sub = await submitRegistrationRequest({
      request_type: 'new_tenant',
      apartment: '4B',
      applicant_name: 'Tomer Levi',
      applicant_email: 'tomer@test.house',
      applicant_phone: '054-7778899',
      claimed_role: 'tenant',
      lease_start: '2026-01-01',
      lease_end: soonLeaseEnd,
      requested_clubroom: true,
      intercom: { display_name: 'Levi', phones: ['054-7778899'] },
      parking: { phones: [{ value: '054-7778899', label: 'Tomer' }] },
    });
    expect(sub.error).toBeUndefined();
    expect(sub.request?.owner_approval_status).toBe('pending_owner');
    expect(sub.request?.committee_status).toBe('pending');

    // 3. Verified owner Dana verifies acquaintance — stays pending committee approval; Dana CANNOT approve!
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    const endorsed = await endorseTenantRequest(dana, sub.request!.request_id, 'approve');
    expect(endorsed.request?.owner_approval_status).toBe('owner_approved');
    expect(endorsed.request?.committee_status).toBe('pending');

    const nonAdminApprove = await reviewRegistrationRequest(dana, sub.request!.request_id, 'approve');
    expect(nonAdminApprove.error).toContain('רק ועד הבית');

    // 4. Committee admin approves -> fans out to GATE-MAIN + GATE-L1 + INTERCOM-MAIN (3 credentials)
    const admin = repo.residents.find((r) => r.resident_id === 'RES-ADMIN')!;
    const approved = await reviewRegistrationRequest(admin, sub.request!.request_id, 'approve');
    expect(approved.error).toBeUndefined();
    expect(approved.resident?.status).toBe('active');
    expect(approved.resident?.clubroom_enabled).toBe(true);
    expect(approved.createdCredentials?.length).toBe(3);

    const gateIds = approved.createdCredentials!.map((c) => c.gate_id).sort();
    expect(gateIds).toEqual(['GATE-L1', 'GATE-MAIN', 'INTERCOM-MAIN']);

    // Non-admin cannot mark credentials active
    const nonAdminMark = await markCredentialDone(dana, approved.createdCredentials![0].credential_id, 'active');
    expect(nonAdminMark.error).toContain('רק ועד הבית');

    // Committee marks all 3 credentials active
    for (const c of approved.createdCredentials!) {
      const done = await markCredentialDone(admin, c.credential_id, 'active');
      expect(done.credential?.status).toBe('active');
    }

    // 5. Cron lease-expiry reminder fires once for Tomer's upcoming lease end
    const cron1 = await runRegistryLifecycleSync();
    expect(cron1.leaseWarningsSent).toBe(1);
    const cron2 = await runRegistryLifecycleSync();
    expect(cron2.leaseWarningsSent).toBe(0);

    // 6. Tomer books the Club Room (auto-approved), then owner Dana reports move-out:
    //    Dana CANNOT directly offboard; she submits a move_out request, and ONLY committee approval executes it!
    const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const bk = await createBookingForResident(approved.resident!, {
      date: futureDate,
      start_time: '18:00',
      end_time: '20:00',
      event_title: 'Tomer dinner',
      guests_count: 8,
      accepted_rules: true,
    });
    expect(bk.booking?.status).toBe('confirmed');

    const directNonAdminOffboard = await offboardResident(dana, approved.resident!.resident_id, 'סיום שכירות');
    expect(directNonAdminOffboard.error).toContain('רק ועד הבית');

    const moveOutReq = await submitMoveOutRequest(dana, approved.resident!.resident_id, 'סיום שכירות');
    expect(moveOutReq.error).toBeUndefined();
    expect(moveOutReq.request?.request_type).toBe('move_out');
    expect(moveOutReq.request?.committee_status).toBe('pending');
    // Still active until committee approves!
    expect((await repo.findResidentById(approved.resident!.resident_id))?.status).toBe('active');
    expect((await repo.findBookingById(bk.booking!.booking_id))?.status).toBe('confirmed');

    // Committee approves move_out request -> atomic offboarding cascade executes!
    const approvedMoveOut = await reviewRegistrationRequest(admin, moveOutReq.request!.request_id, 'approve');
    expect(approvedMoveOut.error).toBeUndefined();
    expect(approvedMoveOut.resident?.status).toBe('moved_out');
    expect(approvedMoveOut.cancelledBookings).toBe(1);
    expect(approvedMoveOut.queuedRevocations).toBe(3);

    const updatedBk = await repo.findBookingById(bk.booking!.booking_id);
    expect(updatedBk?.status).toBe('cancelled');
    const tomerCreds = await repo.listAccessCredentials({ residentId: approved.resident!.resident_id });
    expect(tomerCreds.every((c) => c.status === 'pending_revocation')).toBe(true);
  });

  it('requires committee approval for access removal and supports paired phone replacement across sibling gates', async () => {
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    const admin = repo.residents.find((r) => r.resident_id === 'RES-ADMIN')!;

    // Add 1st and 2nd phone via access change -> approve
    const r1 = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'add',
      credentialType: 'gate_phone',
      value: '050-2222222',
    });
    await reviewRegistrationRequest(admin, r1.request!.request_id, 'approve');

    const r2 = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'add',
      credentialType: 'gate_phone',
      value: '050-3333333',
    });
    await reviewRegistrationRequest(admin, r2.request!.request_id, 'approve');

    // 3rd without replace is blocked
    const blocked = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'add',
      credentialType: 'gate_phone',
      value: '050-9999999',
    });
    expect(blocked.error).toContain('מכסת');

    // Paired replace of 1st phone succeeds and queues BOTH gate rows of the old phone for revocation on admin approval
    const firstCred = (await repo.listAccessCredentials({ apartment: '4B' })).find(
      (c) => c.value === '+972502222222'
    )!;
    const replaced = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'replace',
      credentialType: 'gate_phone',
      value: '050-9999999',
      replacesCredentialId: firstCred.credential_id,
    });
    expect(replaced.error).toBeUndefined();
    await reviewRegistrationRequest(admin, replaced.request!.request_id, 'approve');

    const oldGateRows = (await repo.listAccessCredentials({ apartment: '4B' })).filter(
      (c) => c.value === '+972502222222'
    );
    expect(oldGateRows.length).toBe(2);
    expect(oldGateRows.every((c) => c.status === 'pending_revocation')).toBe(true);

    // Pure removal by non-admin creates a pending committee request and keeps credentials untouched until committee approves
    const secondCred = (await repo.listAccessCredentials({ apartment: '4B' })).find(
      (c) => c.value === '+972503333333'
    )!;
    const removeReq = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'remove',
      credentialType: 'gate_phone',
      replacesCredentialId: secondCred.credential_id,
    });
    expect(removeReq.error).toBeUndefined();
    expect(removeReq.request?.committee_status).toBe('pending');
    expect(
      (await repo.listAccessCredentials({ apartment: '4B' }))
        .filter((c) => c.value === '+972503333333')
        .every((c) => c.status === 'approved_to_provision')
    ).toBe(true);

    // Only once committee approves removal do both sibling gate rows move to pending_revocation
    await reviewRegistrationRequest(admin, removeReq.request!.request_id, 'approve');
    expect(
      (await repo.listAccessCredentials({ apartment: '4B' }))
        .filter((c) => c.value === '+972503333333')
        .every((c) => c.status === 'pending_revocation')
    ).toBe(true);
  });

  it('keeps Club Room bookings auto-approved and notifies committee admins when before/after photos are completed', async () => {
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    const futureDate = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Club room booking is auto-approved (confirmed immediately, no committee approval required)
    const bk = await createBookingForResident(dana, {
      date: futureDate,
      start_time: '16:00',
      end_time: '18:00',
      event_title: 'Auto-approved clubroom event',
      guests_count: 10,
      accepted_rules: true,
    });
    expect(bk.error).toBeUndefined();
    expect(bk.booking?.status).toBe('confirmed');

    // Upload the 2 required "before" photos -> committee is notified once stage completes
    const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    await saveWizardPhoto({
      actor: dana,
      bookingId: bk.booking!.booking_id,
      checkpointId: 'CHK-KITCHEN',
      stage: 'before',
      residentNote: '',
      buffer: jpegBuf,
      mimeType: 'image/jpeg',
    });
    expect(
      (await repo.listAuditLogs(50)).filter(
        (a) => a.booking_id === bk.booking!.booking_id && a.action === 'ADMIN_NOTIFIED_PHOTOS_READY'
      )
    ).toHaveLength(0);

    const res2 = await saveWizardPhoto({
      actor: dana,
      bookingId: bk.booking!.booking_id,
      checkpointId: 'CHK-MAIN-ROOM',
      stage: 'before',
      residentNote: '',
      buffer: jpegBuf,
      mimeType: 'image/jpeg',
    });
    expect(res2.booking.before_photos_status).toBe('complete');

    const notifiedLogs = (await repo.listAuditLogs(50)).filter(
      (a) => a.booking_id === bk.booking!.booking_id && a.action === 'ADMIN_NOTIFIED_PHOTOS_READY'
    );
    expect(notifiedLogs).toHaveLength(1);
    expect(notifiedLogs[0].details).toContain('before');
  });

  it('filters visible portal modules by audience and feature flags', () => {
    const guestMods = getVisiblePortalModules(DEFAULT_SETTINGS, {
      authenticated: false,
      isAdmin: false,
    });
    expect(guestMods.map((m) => m.id)).toEqual(['clubroom', 'resources', 'register']);

    const residentMods = getVisiblePortalModules(DEFAULT_SETTINGS, {
      authenticated: true,
      isAdmin: false,
    });
    expect(residentMods.map((m) => m.id)).toEqual(['clubroom', 'resources', 'apartment']);

    const adminMods = getVisiblePortalModules(
      { ...DEFAULT_SETTINGS, module_maintenance_enabled: true },
      { authenticated: true, isAdmin: true }
    );
    expect(adminMods.map((m) => m.id)).toEqual([
      'clubroom',
      'resources',
      'apartment',
      'admin',
      'maintenance',
    ]);

    const disabledResourcesMods = getVisiblePortalModules(
      { ...DEFAULT_SETTINGS, module_resources_enabled: false },
      { authenticated: true, isAdmin: false }
    );
    expect(disabledResourcesMods.map((m) => m.id)).toEqual(['clubroom', 'apartment']);
  });

  afterEach(() => {
    setPhotoStorageForTests(null);
  });

  it('normalizes trunk-zero +97205 / apostrophe phones and honors 0-quota apartments', () => {
    expect(normalizeIsraeliPhone('+9720501234567')).toBe('+972501234567');
    expect(normalizeIsraeliPhone("'050-123-4567")).toBe('+972501234567');
    expect(normalizeIsraeliPhone('+972011234567')).toBeNull();

    const noParkingApt = {
      ...repo.apartments[1],
      max_parking_phones: 0,
      max_parking_plates: 0,
      max_intercom_phones: 0,
    };
    expect(getApartmentQuotaLimit(noParkingApt, repo.settings, 'parking', 'gate_phone')).toBe(0);
    expect(getApartmentQuotaLimit(noParkingApt, repo.settings, 'parking', 'license_plate')).toBe(0);
    expect(getApartmentQuotaLimit(noParkingApt, repo.settings, 'intercom', 'intercom_phone')).toBe(0);
  });

  it('prevents phone-merge admin takeover and downgrades moved-out ex-admins on re-registration (P0 #1)', async () => {
    const admin = repo.residents.find((r) => r.resident_id === 'RES-ADMIN')!;

    // Attacker submits a registration for apt 1A using the admin's phone but attacker's email
    const attackSub = await submitRegistrationRequest({
      request_type: 'new_owner',
      apartment: '1A',
      applicant_name: 'Mallory',
      applicant_email: 'mallory@evil.test',
      applicant_phone: '050-1111111', // same phone as RES-ADMIN!
      claimed_role: 'owner_resident',
      requested_clubroom: true,
    });
    expect(attackSub.error).toBeUndefined();

    const approved = await reviewRegistrationRequest(admin, attackSub.request!.request_id, 'approve');
    expect(approved.error).toBeUndefined();
    expect(approved.resident?.resident_id).not.toBe('RES-ADMIN');
    expect(approved.resident?.role).toBe('resident');
    // Original admin record remains intact with admin email and role
    const originalAdmin = await repo.findResidentById('RES-ADMIN');
    expect(originalAdmin?.email).toBe('admin@test.house');
    expect(originalAdmin?.role).toBe('admin');

    // A moved_out ex-admin re-registering with the same email is downgraded to 'resident'
    repo.residents.push({
      resident_id: 'RES-EX-ADMIN',
      full_name: 'Former Admin',
      apartment: '4B',
      email: 'exadmin@test.house',
      phone_e164: '+972508887766',
      role: 'admin',
      status: 'moved_out',
      preferred_channel: 'email',
      notes: '',
      occupancy_role: 'owner_resident',
      clubroom_enabled: false,
    });
    const reReg = await submitRegistrationRequest({
      request_type: 'new_owner',
      apartment: '4B',
      applicant_name: 'Former Admin',
      applicant_email: 'exadmin@test.house',
      applicant_phone: '050-8887766',
      claimed_role: 'owner_resident',
      requested_clubroom: true,
    });
    const reApproved = await reviewRegistrationRequest(admin, reReg.request!.request_id, 'approve');
    expect(reApproved.resident?.resident_id).toBe('RES-EX-ADMIN');
    expect(reApproved.resident?.role).toBe('resident');
    expect(reApproved.resident?.status).toBe('active');
  });

  it('blocks cross-system credential/type mismatches and cross-system replacement bypasses', async () => {
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    const admin = repo.residents.find((r) => r.resident_id === 'RES-ADMIN')!;

    // Mismatched pair: intercom + gate_phone
    const badPair = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'intercom',
      action: 'add',
      credentialType: 'gate_phone',
      value: '050-2222222',
    });
    expect(badPair.error).toBeDefined();

    // Seed an active intercom phone and try to replace it while adding a parking gate_phone
    const icReq = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'intercom',
      action: 'add',
      credentialType: 'intercom_phone',
      value: '050-2222222',
    });
    await reviewRegistrationRequest(admin, icReq.request!.request_id, 'approve');
    const icCred = (await repo.listAccessCredentials({ apartment: '4B' })).find(
      (c) => c.system === 'intercom'
    )!;

    const crossReplace = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'replace',
      credentialType: 'gate_phone',
      value: '050-7776655',
      replacesCredentialId: icCred.credential_id,
    });
    expect(crossReplace.error).toBeDefined();
  });

  it('revokes both Club Room bookings and PalGate/intercom credentials on suspendResidentAccess and enforces admin role', async () => {
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    const admin = repo.residents.find((r) => r.resident_id === 'RES-ADMIN')!;

    // Provision a parking credential for Dana and book the Club Room
    const addReq = await submitAccessChangeRequest(dana, {
      apartment: '4B',
      system: 'parking',
      action: 'add',
      credentialType: 'gate_phone',
      value: '050-2222222',
    });
    await reviewRegistrationRequest(admin, addReq.request!.request_id, 'approve');
    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const bk = await createBookingForResident(dana, {
      date: futureDate,
      start_time: '18:00',
      end_time: '20:00',
      event_title: 'Dana party',
      guests_count: 5,
      accepted_rules: true,
    });
    expect(bk.booking?.status).toBe('confirmed');

    // Non-admin cannot suspend
    await expect(
      suspendResidentAccess(dana, 'RES-001', { reason: 'unauthorized' })
    ).rejects.toThrow();

    // Admin suspends Dana -> booking cancelled AND all PalGate credentials moved to pending_revocation
    const cancelledCount = await suspendResidentAccess(admin, 'RES-001', { reason: 'השעיית ועד' });
    expect(cancelledCount).toBe(1);
    expect((await repo.findBookingById(bk.booking!.booking_id))?.status).toBe('cancelled');
    const danaCreds = await repo.listAccessCredentials({ residentId: 'RES-001' });
    expect(danaCreds).toHaveLength(2); // GATE-MAIN + GATE-L1
    expect(danaCreds.every((c) => c.status === 'pending_revocation')).toBe(true);
  });

  it('enforces single-use registration tokens, mandatory proof policy, and move-out target guards', async () => {
    const token = signRegistrationToken('once@test.house');
    const first = await consumeRegistrationToken(token, 'once@test.house');
    expect(first.valid).toBe(true);
    const replay = await consumeRegistrationToken(token, 'once@test.house');
    expect(replay.valid).toBe(false);

    // Mandatory proof enforcement when enabled in settings
    repo.settings.require_proof_for_owner = true;
    const missingProof = await submitRegistrationRequest({
      request_type: 'new_owner',
      apartment: '4B',
      applicant_name: 'No Proof',
      applicant_email: 'noproof@test.house',
      applicant_phone: '050-4443322',
      claimed_role: 'owner_resident',
      requested_clubroom: true,
    });
    expect(missingProof.error).toContain('אסמכתת');
    repo.settings.require_proof_for_owner = false;

    // Non-admin owner cannot submit move_out targeting a co-owner or admin
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    repo.residents.push({
      resident_id: 'RES-COOWNER',
      full_name: 'Co Owner',
      apartment: '4B',
      email: 'coowner@test.house',
      phone_e164: '+972505554433',
      role: 'resident',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
      occupancy_role: 'owner_resident',
      clubroom_enabled: true,
    });
    const blockedCoOwner = await submitMoveOutRequest(dana, 'RES-COOWNER', 'test');
    expect(blockedCoOwner.error).toContain('שוכרים');
  });

  it('preserves proof_file_id on transient storage delete error and retries purge during cron sync', async () => {
    let shouldFailDelete = true;
    const mockStorage: PhotoStorageAdapter = {
      async savePhoto() {
        return { storageFileId: 'PROOF-FILE-1' };
      },
      async readPhoto() {
        return null;
      },
      async deletePhoto() {
        return !shouldFailDelete;
      },
    };
    setPhotoStorageForTests(mockStorage);

    const admin = repo.residents.find((r) => r.resident_id === 'RES-ADMIN')!;
    const sub = await submitRegistrationRequest({
      request_type: 'new_owner',
      apartment: '4B',
      applicant_name: 'Proof Retry User',
      applicant_email: 'retry@test.house',
      applicant_phone: '050-6665544',
      claimed_role: 'owner_resident',
      requested_clubroom: true,
      proof_file_id: 'PROOF-FILE-1',
      proof_type: 'tabu',
    });
    expect(sub.error).toBeUndefined();

    // First purge fails transiently -> decision is still committed, proof_file_id preserved, failure logged
    const approved = await reviewRegistrationRequest(admin, sub.request!.request_id, 'approve');
    expect(approved.error).toBeUndefined();
    const afterReview = (await repo.listRegistrationRequests()).find(
      (r) => r.request_id === sub.request!.request_id
    )!;
    expect(afterReview.committee_status).toBe('approved');
    expect(afterReview.proof_file_id).toBe('PROOF-FILE-1');
    expect(
      (await repo.listAuditLogs(20)).some(
        (a) => a.action === 'PROOF_PURGE_FAILED' && a.booking_id === sub.request!.request_id
      )
    ).toBe(true);

    // Storage recovers -> cron sync retries and clears proof_file_id
    shouldFailDelete = false;
    const cronRes = await runRegistryLifecycleSync();
    expect(cronRes.proofsPurged).toBe(1);
    const afterCron = (await repo.listRegistrationRequests()).find(
      (r) => r.request_id === sub.request!.request_id
    )!;
    expect(afterCron.proof_file_id).toBe('');
  });

  it('notifies committee once when after-stage photos complete and does not duplicate on retake', async () => {
    const dana = repo.residents.find((r) => r.resident_id === 'RES-001')!;
    const futureDate = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const bk = await createBookingForResident(dana, {
      date: futureDate,
      start_time: '14:00',
      end_time: '16:00',
      event_title: 'After photo test',
      guests_count: 6,
      accepted_rules: true,
    });
    const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    // Required after checkpoints are CHK-KITCHEN, CHK-MAIN-ROOM, CHK-TRASH, CHK-AC-LIGHTS
    for (const cp of ['CHK-KITCHEN', 'CHK-MAIN-ROOM', 'CHK-TRASH', 'CHK-AC-LIGHTS']) {
      await saveWizardPhoto({
        actor: dana,
        bookingId: bk.booking!.booking_id,
        checkpointId: cp,
        stage: 'after',
        residentNote: '',
        buffer: jpegBuf,
        mimeType: 'image/jpeg',
      });
    }
    const afterLogs1 = (await repo.listAuditLogs(50)).filter(
      (a) =>
        a.booking_id === bk.booking!.booking_id &&
        a.action === 'ADMIN_NOTIFIED_PHOTOS_READY' &&
        a.details.includes('after')
    );
    expect(afterLogs1).toHaveLength(1);

    // Retaking an after photo should NOT re-fire notification
    await saveWizardPhoto({
      actor: dana,
      bookingId: bk.booking!.booking_id,
      checkpointId: 'CHK-KITCHEN',
      stage: 'after',
      residentNote: 'retake',
      buffer: jpegBuf,
      mimeType: 'image/jpeg',
    });
    const afterLogs2 = (await repo.listAuditLogs(50)).filter(
      (a) =>
        a.booking_id === bk.booking!.booking_id &&
        a.action === 'ADMIN_NOTIFIED_PHOTOS_READY' &&
        a.details.includes('after')
    );
    expect(afterLogs2).toHaveLength(1);
  });
});
