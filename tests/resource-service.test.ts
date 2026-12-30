import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryRepo } from './helpers/in-memory-repo';
import { setRepositoryForTests } from '@/lib/sheets/repository';
import { setNukiClientForTests, type NukiClientInterface } from '@/lib/nuki/client';
import { formatNukiAuthName } from '@/lib/nuki/pin';
import {
  cancelResourceLoan,
  createResourceLoanForResident,
  handleResidentSuspendedResources,
  markResourceLoanReturned,
  revokeCollidingResourcePinsForBooking,
  runResourceLoansSync,
} from '@/lib/resources/service';
import { createBookingForResident } from '@/lib/bookings/service';
import { DEFAULT_SETTINGS, type Resident } from '@/lib/types';

function makeResident(overrides: Partial<Resident>): Resident {
  return {
    resident_id: 'RES-1',
    full_name: 'דנה כהן',
    apartment: '4ב',
    email: 'dana@test.house',
    phone_e164: '+972502222222',
    role: 'resident',
    status: 'active',
    preferred_channel: 'email',
    notes: '',
    occupancy_role: 'owner_resident',
    clubroom_enabled: true,
    ...overrides,
  };
}

function makeFutureDates(offsetDaysStart: number, offsetDaysEnd: number) {
  const now = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return {
    pickup_date: fmt(new Date(now.getTime() + offsetDaysStart * 86400_000)),
    return_date: fmt(new Date(now.getTime() + offsetDaysEnd * 86400_000)),
  };
}

describe('Resource Lending Service (Concurrency, Nuki Optionality, Suspension & Sync)', () => {
  let repo: InMemoryRepo;
  let admin: Resident;
  let dana: Resident;
  let omer: Resident;

  beforeEach(() => {
    repo = new InMemoryRepo();
    admin = makeResident({
      resident_id: 'RES-ADMIN',
      full_name: 'מאיה לוי',
      apartment: '1א',
      email: 'admin@test.house',
      role: 'admin',
    });
    dana = makeResident({ resident_id: 'RES-1', apartment: '4ב', email: 'dana@test.house' });
    omer = makeResident({
      resident_id: 'RES-2',
      full_name: 'עומר שפירא',
      apartment: '7ג',
      email: 'omer@test.house',
    });
    repo.residents = [admin, dana, omer];
    repo.settings = { ...DEFAULT_SETTINGS };
    setRepositoryForTests(repo);
    setNukiClientForTests(null);
  });

  afterEach(() => {
    setRepositoryForTests(null);
    setNukiClientForTests(null);
  });

  it('defaults to Nuki OFF (manual handover) and issues zero Nuki calls', async () => {
    const provisionAccess = vi.fn();
    const revokeAccess = vi.fn();
    const mockNuki: NukiClientInterface = {
      getLockHealth: vi.fn(),
      listAuthorizations: vi.fn(async () => []),
      provisionAccess,
      revokeAccess,
    };
    setNukiClientForTests(mockNuki);

    const { pickup_date, return_date } = makeFutureDates(1, 2);
    const res = await createResourceLoanForResident(dana, {
      resource_type: 'chairs',
      quantity: 10,
      pickup_date,
      pickup_time: '12:00',
      return_date,
      return_time: '12:00',
      notes: 'ארוחת ערב',
    });

    expect(res.error).toBeUndefined();
    expect(res.loan?.status).toBe('confirmed');
    expect(res.loan?.nuki_pickup_status).toBe('not_required');
    expect(res.loan?.nuki_return_status).toBe('not_required');
    expect(res.loan?.nuki_pickup_code).toBe('');
    expect(provisionAccess).not.toHaveBeenCalled();
  });

  it('serializes 5 concurrent chair requests via shared lock and never overbooks inventory', async () => {
    repo.settings = {
      ...DEFAULT_SETTINGS,
      chairs_total_inventory: 25,
      chairs_max_per_apartment: 10,
    };
    const residents = [1, 2, 3, 4, 5].map((i) =>
      makeResident({
        resident_id: `RES-C-${i}`,
        apartment: `${i + 10}א`,
        email: `r${i}@test.house`,
      })
    );
    repo.residents.push(...residents);

    const { pickup_date, return_date } = makeFutureDates(1, 2);
    const results = await Promise.all(
      residents.map((r) =>
        createResourceLoanForResident(r, {
          resource_type: 'chairs',
          quantity: 10,
          pickup_date,
          pickup_time: '11:00',
          return_date,
          return_time: '11:00',
        })
      )
    );

    const succeeded = results.filter((r) => r.loan && !r.error);
    const rejected = results.filter((r) => r.error);
    // Inventory is 25, each asks for 10 -> strictly 2 succeed (20 <= 25) and 3 fail!
    expect(succeeded).toHaveLength(2);
    expect(rejected).toHaveLength(3);
  });

  it('issues distinct <=20-char Nuki keypad PINs when resource_nuki_access_enabled=true and revokes on return/cancel or Club Room collision', async () => {
    repo.settings = {
      ...DEFAULT_SETTINGS,
      nuki_mode: 'keypad_pin',
      resource_nuki_access_enabled: true,
      resource_nuki_window_minutes: 30,
    };

    const issuedNames: string[] = [];
    const revokedIds: string[] = [];
    let authCounter = 0;
    const mockNuki: NukiClientInterface = {
      getLockHealth: vi.fn(),
      listAuthorizations: vi.fn(async () => []),
      provisionAccess: vi.fn(async (req) => {
        authCounter++;
        const authName = formatNukiAuthName(req.apartment, req.date, req.startTime, req.purpose);
        issuedNames.push(authName);
        return {
          authId: `NUKI-AUTH-${authCounter}`,
          authType: 'keypad_pin' as const,
          accessCode: String(400000 + authCounter),
          status: 'issued' as const,
        };
      }),
      revokeAccess: vi.fn(async (authId) => {
        revokedIds.push(authId);
      }),
    };
    setNukiClientForTests(mockNuki);

    // Format timestamps cleanly in Asia/Jerusalem timezone so pickup/return are ALWAYS strictly within 36h JIT horizon regardless of UTC time-of-day!
    const fmtLocal = (ms: number) => {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Jerusalem',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(new Date(ms));
      const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
      const h = get('hour') === '24' ? '00' : get('hour');
      return {
        date: `${get('year')}-${get('month')}-${get('day')}`,
        time: `${h}:${get('minute')}`,
      };
    };

    const nowMs = Date.now();
    const pLocal = fmtLocal(nowMs + 6 * 3600_000);
    const rLocal = fmtLocal(nowMs + 30 * 3600_000);

    const created = await createResourceLoanForResident(dana, {
      resource_type: 'chairs',
      quantity: 8,
      pickup_date: pLocal.date,
      pickup_time: pLocal.time,
      return_date: rLocal.date,
      return_time: rLocal.time,
    });

    expect(created.error).toBeUndefined();
    expect(created.loan?.nuki_pickup_status).toBe('issued');
    expect(created.loan?.nuki_return_status).toBe('issued');
    expect(issuedNames).toHaveLength(2);
    for (const name of issuedNames) {
      expect(name.length).toBeLessThanOrEqual(20);
    }
    expect(issuedNames[0]).not.toBe(issuedNames[1]);

    // Mark returned -> revokes both Nuki PINs and frees stock
    const returned = await markResourceLoanReturned(dana, created.loan!.loan_id, 'הוחזרו נקיים');
    expect(returned.error).toBeUndefined();
    expect(returned.loan?.status).toBe('returned');
    expect(returned.loan?.nuki_pickup_status).toBe('revoked');
    expect(returned.loan?.nuki_return_status).toBe('revoked');
    expect(revokedIds).toContain('NUKI-AUTH-1');
    expect(revokedIds).toContain('NUKI-AUTH-2');

    // Create a fridge loan strictly 10h..28h from now (always inside 36h JIT horizon),
    // then book Club Room overlapping its pickup window -> revokes colliding pickup PIN!
    revokedIds.length = 0;
    const fStartMs = Math.ceil((nowMs + 10 * 3600_000) / 1800_000) * 1800_000; // aligned to 30m
    const fEndMs = fStartMs + 18 * 3600_000;
    const fPickup = fmtLocal(fStartMs);
    const fReturn = fmtLocal(fEndMs);
    const bkStart = fmtLocal(fStartMs - 30 * 60_000);
    const bkEnd = fmtLocal(fStartMs + 150 * 60_000); // 3h slot covering fStartMs

    const fridgeRes = await createResourceLoanForResident(dana, {
      resource_type: 'fridge',
      quantity: 1,
      kosher_tag: 'pareve',
      pickup_date: fPickup.date,
      pickup_time: fPickup.time,
      return_date: fReturn.date,
      return_time: fReturn.time,
      accepted_fridge_rules: true,
    });
    expect(fridgeRes.error).toBeUndefined();
    expect(fridgeRes.loan?.nuki_pickup_status).toBe('issued');
    const pickupAuthId = fridgeRes.loan!.nuki_pickup_auth_id;

    // Omer (apt 7ג) books Club Room covering fPickup
    const bkRes = await createBookingForResident(omer, {
      date: bkStart.date,
      end_date: bkEnd.date,
      start_time: bkStart.time,
      end_time: bkEnd.time,
      event_title: 'מסיבה',
      guests_count: 10,
      accepted_rules: true,
    });
    expect(bkRes.error).toBeUndefined();

    // Colliding pickup PIN must have been revoked automatically by createBookingForResident!
    const refreshedLoan = await repo.findResourceLoanById(fridgeRes.loan!.loan_id);
    expect(refreshedLoan?.nuki_pickup_status).toBe('revoked');
    expect(refreshedLoan?.nuki_pickup_code).toBe('');
    expect(revokedIds).toContain(pickupAuthId);

    // Calling revokeCollidingResourcePinsForBooking again is an idempotent no-op
    const secondPass = await revokeCollidingResourcePinsForBooking(
      bkRes.booking!,
      repo.settings,
      omer.resident_id
    );
    expect(secondPass.revokedLoanIds).toHaveLength(0);

    // Cancel remaining loan
    const cancelled = await cancelResourceLoan(dana, fridgeRes.loan!.loan_id);
    expect(cancelled.loan?.status).toBe('cancelled');
  });

  it('suspending a resident cancels future loans and revokes PINs while keeping already-started unreturned loans open', async () => {
    repo.settings = {
      ...DEFAULT_SETTINGS,
      nuki_mode: 'keypad_pin',
      resource_nuki_access_enabled: true,
    };
    const revokedIds: string[] = [];
    setNukiClientForTests({
      getLockHealth: vi.fn(),
      listAuthorizations: vi.fn(async () => []),
      provisionAccess: vi.fn(),
      revokeAccess: vi.fn(async (id) => {
        revokedIds.push(id);
      }),
    });

    const nowMs = Date.now();
    // 1. Already-started loan (chairs currently at Dana's apartment)
    await repo.createResourceLoan({
      loan_id: 'LN-STARTED',
      resource_type: 'chairs',
      resident_id: dana.resident_id,
      apartment: dana.apartment,
      resident_name: dana.full_name,
      quantity: 8,
      kosher_tag: '',
      pickup_date: '2026-06-09',
      pickup_time: '08:00',
      return_date: '2026-06-11',
      return_time: '18:00',
      start_iso: new Date(nowMs - 3600_000).toISOString(),
      end_iso: new Date(nowMs + 24 * 3600_000).toISOString(),
      status: 'confirmed',
      notes: '',
      nuki_pickup_auth_id: 'AUTH-S-P',
      nuki_pickup_code: '111222',
      nuki_pickup_status: 'issued',
      nuki_return_auth_id: 'AUTH-S-R',
      nuki_return_code: '333444',
      nuki_return_status: 'issued',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: new Date(nowMs - 7200_000).toISOString(),
      updated_at: new Date(nowMs - 7200_000).toISOString(),
      admin_notes: '',
    });

    // 2. Future loan (not started yet)
    await repo.createResourceLoan({
      loan_id: 'LN-FUTURE',
      resource_type: 'fridge',
      resident_id: dana.resident_id,
      apartment: dana.apartment,
      resident_name: dana.full_name,
      quantity: 1,
      kosher_tag: 'pareve',
      pickup_date: '2026-06-15',
      pickup_time: '10:00',
      return_date: '2026-06-16',
      return_time: '10:00',
      start_iso: new Date(nowMs + 5 * 86400_000).toISOString(),
      end_iso: new Date(nowMs + 6 * 86400_000).toISOString(),
      status: 'confirmed',
      notes: '',
      nuki_pickup_auth_id: '',
      nuki_pickup_code: '',
      nuki_pickup_status: 'scheduled',
      nuki_return_auth_id: '',
      nuki_return_code: '',
      nuki_return_status: 'scheduled',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: new Date(nowMs - 3600_000).toISOString(),
      updated_at: new Date(nowMs - 3600_000).toISOString(),
      admin_notes: '',
    });

    const summary = await handleResidentSuspendedResources(admin, dana.resident_id, 'move_out');
    expect(summary.cancelledFutureLoans).toBe(1);
    expect(summary.unreturnedHoldLoans).toBe(1);
    expect(revokedIds).toEqual(['AUTH-S-P', 'AUTH-S-R']);

    const startedAfter = await repo.findResourceLoanById('LN-STARTED');
    expect(startedAfter?.status).toBe('confirmed'); // still tracked as unreturned!
    expect(startedAfter?.nuki_pickup_status).toBe('revoked');
    expect(startedAfter?.nuki_return_status).toBe('revoked');

    const futureAfter = await repo.findResourceLoanById('LN-FUTURE');
    expect(futureAfter?.status).toBe('cancelled');
  });

  it('runResourceLoansSync issues scheduled JIT PINs, cleans up expired PINs, and dedupes overdue alerts', async () => {
    repo.settings = {
      ...DEFAULT_SETTINGS,
      nuki_mode: 'keypad_pin',
      resource_nuki_access_enabled: true,
    };
    setNukiClientForTests({
      getLockHealth: vi.fn(),
      listAuthorizations: vi.fn(async () => []),
      provisionAccess: vi.fn(async () => ({
        authId: 'NUKI-JIT-1',
        authType: 'keypad_pin' as const,
        accessCode: '654321',
        status: 'issued' as const,
      })),
      revokeAccess: vi.fn(async () => {}),
    });

    const nowMs = Date.now();
    // 1. Loan with scheduled pickup 10h from now -> should JIT-issue!
    await repo.createResourceLoan({
      loan_id: 'LN-JIT',
      resource_type: 'chairs',
      resident_id: dana.resident_id,
      apartment: dana.apartment,
      resident_name: dana.full_name,
      quantity: 5,
      kosher_tag: '',
      pickup_date: '2026-06-10',
      pickup_time: '12:00',
      return_date: '2026-06-13',
      return_time: '12:00',
      start_iso: new Date(nowMs + 10 * 3600_000).toISOString(),
      end_iso: new Date(nowMs + 72 * 3600_000).toISOString(),
      status: 'confirmed',
      notes: '',
      nuki_pickup_auth_id: '',
      nuki_pickup_code: '',
      nuki_pickup_status: 'scheduled',
      nuki_return_auth_id: '',
      nuki_return_code: '',
      nuki_return_status: 'scheduled',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: new Date(nowMs - 86400_000).toISOString(),
      updated_at: new Date(nowMs - 86400_000).toISOString(),
      admin_notes: '',
    });

    // 2. Overdue loan ended 4h ago with an expired pickup PIN -> should clean up PIN & send 1 overdue alert
    await repo.createResourceLoan({
      loan_id: 'LN-OVERDUE-SYNC',
      resource_type: 'fridge',
      resident_id: omer.resident_id,
      apartment: omer.apartment,
      resident_name: omer.full_name,
      quantity: 1,
      kosher_tag: 'dairy',
      pickup_date: '2026-06-08',
      pickup_time: '10:00',
      return_date: '2026-06-09',
      return_time: '10:00',
      start_iso: new Date(nowMs - 28 * 3600_000).toISOString(),
      end_iso: new Date(nowMs - 4 * 3600_000).toISOString(),
      status: 'confirmed',
      notes: '',
      nuki_pickup_auth_id: 'OLD-P',
      nuki_pickup_code: '123987',
      nuki_pickup_status: 'issued',
      nuki_return_auth_id: 'OLD-R',
      nuki_return_code: '789321',
      nuki_return_status: 'issued',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: new Date(nowMs - 48 * 3600_000).toISOString(),
      updated_at: new Date(nowMs - 48 * 3600_000).toISOString(),
      admin_notes: '',
    });

    const first = await runResourceLoansSync();
    expect(first.nukiIssued).toBe(1);
    expect(first.nukiCleanedUp).toBe(2);
    expect(first.overdueAlertsSent).toBe(1);

    // Second run MUST NOT re-send overdue alert!
    const second = await runResourceLoansSync();
    expect(second.overdueAlertsSent).toBe(0);
    expect(second.nukiIssued).toBe(0);
    expect(second.nukiCleanedUp).toBe(0);
  });

  it('enforces non-resident owner block, cross-apt 403/409 return guards, missed-schedule settlement, and immediate retry of colliding active PIN revocations', async () => {
    const landlord = makeResident({
      resident_id: 'RES-LL',
      apartment: '4ב',
      email: 'll@test.house',
      occupancy_role: 'non_resident_owner',
      clubroom_enabled: false,
    });
    repo.residents.push(landlord);

    const { pickup_date, return_date } = makeFutureDates(2, 3);
    const blocked = await createResourceLoanForResident(landlord, {
      resource_type: 'chairs',
      quantity: 4,
      pickup_date,
      pickup_time: '12:00',
      return_date,
      return_time: '12:00',
    });
    expect(blocked.error).toBeTruthy();

    // Create a valid loan for Dana, verify Omer gets 403 trying to mark it returned, then Dana marks returned & 2nd call gets 409
    const created = await createResourceLoanForResident(dana, {
      resource_type: 'chairs',
      quantity: 4,
      pickup_date,
      pickup_time: '12:00',
      return_date,
      return_time: '12:00',
    });
    expect(created.loan).toBeTruthy();
    const crossApt = await markResourceLoanReturned(omer, created.loan!.loan_id);
    expect(crossApt.statusCode).toBe(403);
    const okReturn = await markResourceLoanReturned(dana, created.loan!.loan_id);
    expect(okReturn.loan?.status).toBe('returned');
    const dupReturn = await markResourceLoanReturned(dana, created.loan!.loan_id);
    expect(dupReturn.statusCode).toBe(409);

    // Verify runResourceLoansSync immediately retries revoking an 'issued' PIN on an active loan owned by a suspended resident
    // AND settles a past missed 'scheduled' window to 'cleaned_up'
    const revokedIds: string[] = [];
    setNukiClientForTests({
      getLockHealth: vi.fn(),
      listAuthorizations: vi.fn(async () => []),
      provisionAccess: vi.fn(),
      revokeAccess: vi.fn(async (id) => {
        revokedIds.push(id);
      }),
    });
    const suspended = makeResident({
      resident_id: 'RES-SUSP',
      apartment: '8א',
      email: 'susp@test.house',
      status: 'suspended',
    });
    repo.residents.push(suspended);

    const nowMs = Date.now();
    await repo.createResourceLoan({
      loan_id: 'LN-SUSP-RETRY',
      resource_type: 'chairs',
      resident_id: suspended.resident_id,
      apartment: suspended.apartment,
      resident_name: suspended.full_name,
      quantity: 6,
      kosher_tag: '',
      pickup_date: '2026-06-10',
      pickup_time: '10:00',
      return_date: '2026-06-12',
      return_time: '10:00',
      start_iso: new Date(nowMs - 3600_000).toISOString(),
      end_iso: new Date(nowMs + 48 * 3600_000).toISOString(), // still 48h in the future!
      status: 'confirmed',
      notes: '',
      admin_notes: '',
      nuki_pickup_auth_id: '',
      nuki_pickup_code: '',
      nuki_pickup_status: 'scheduled', // missed/inactive scheduled -> must settle!
      nuki_return_auth_id: 'AUTH-SUSP-FUTURE-R',
      nuki_return_code: '555666',
      nuki_return_status: 'issued', // MUST be revoked NOW without waiting 50h!
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: new Date(nowMs - 7200_000).toISOString(),
      updated_at: new Date(nowMs - 7200_000).toISOString(),
    });

    const syncRes = await runResourceLoansSync();
    expect(syncRes.nukiCleanedUp).toBe(1);
    expect(revokedIds).toEqual(['AUTH-SUSP-FUTURE-R']);
    const after = await repo.findResourceLoanById('LN-SUSP-RETRY');
    expect(after?.nuki_pickup_status).toBe('cleaned_up');
    expect(after?.nuki_return_status).toBe('revoked');
    expect(after?.nuki_return_code).toBe('');
  });
});
