import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Booking, type ResourceLoan } from '@/lib/types';
import {
  computePeakResourceUsage,
  computeResourceNukiWindow,
  findClubroomOverlapsForLoan,
  findResourceOverlapsForClubroomBooking,
  validateResourceLoanCandidate,
} from '@/lib/resources/rules';

function makeLoan(overrides: Partial<ResourceLoan>): ResourceLoan {
  return {
    loan_id: 'LN-1',
    resource_type: 'chairs',
    resident_id: 'RES-1',
    apartment: '4ב',
    resident_name: 'דנה כהן',
    quantity: 10,
    kosher_tag: '',
    pickup_date: '2026-06-10',
    pickup_time: '10:00',
    return_date: '2026-06-11',
    return_time: '10:00',
    start_iso: '2026-06-10T07:00:00.000Z',
    end_iso: '2026-06-11T07:00:00.000Z',
    status: 'confirmed',
    notes: '',
    nuki_pickup_auth_id: '',
    nuki_pickup_code: '',
    nuki_pickup_status: 'not_required',
    nuki_return_auth_id: '',
    nuki_return_code: '',
    nuki_return_status: 'not_required',
    returned_at: '',
    returned_by: '',
    overdue_alert_sent: false,
    created_at: '2026-06-01T00:00:00.000Z',
    updated_at: '2026-06-01T00:00:00.000Z',
    admin_notes: '',
    ...overrides,
  };
}

function makeBooking(overrides: Partial<Booking>): Booking {
  return {
    booking_id: 'BK-1',
    resident_id: 'RES-2',
    apartment: '7ג',
    resident_name: 'עומר שפירא',
    date: '2026-06-10',
    start_time: '18:00',
    end_time: '21:00',
    start_iso: '2026-06-10T15:00:00.000Z',
    end_iso: '2026-06-10T18:00:00.000Z',
    event_title: 'יום הולדת',
    guests_count: 15,
    status: 'confirmed',
    nuki_auth_id: '',
    nuki_auth_type: 'keypad_pin',
    nuki_access_code: '',
    nuki_status: 'issued',
    before_photos_status: 'not_started',
    after_photos_status: 'not_started',
    post_booking_reminder_sent: false,
    overdue_alert_sent: false,
    created_at: '2026-06-01T00:00:00.000Z',
    updated_at: '2026-06-01T00:00:00.000Z',
    admin_notes: '',
    ...overrides,
  };
}

describe('Chair Lending & Fridge Use Pure Rules', () => {
  const now = new Date('2026-06-09T09:00:00.000Z');

  it('uses exact sweep-line peak math (non-naive) and treats adjacent [start, end) loans as non-overlapping', () => {
    // Loan A: 10:00-14:00 (15 chairs)
    // Loan B: 14:00-18:00 (15 chairs) -> adjacent boundary! Peak MUST be 15, NOT 30!
    const loans = [
      makeLoan({
        loan_id: 'LN-A',
        quantity: 15,
        start_iso: '2026-06-10T07:00:00.000Z',
        end_iso: '2026-06-10T11:00:00.000Z',
      }),
      makeLoan({
        loan_id: 'LN-B',
        quantity: 15,
        start_iso: '2026-06-10T11:00:00.000Z',
        end_iso: '2026-06-10T15:00:00.000Z',
      }),
    ];

    const peak = computePeakResourceUsage({
      resourceType: 'chairs',
      windowStartMs: Date.parse('2026-06-10T07:00:00.000Z'),
      windowEndMs: Date.parse('2026-06-10T15:00:00.000Z'),
      loans,
      bookings: [],
      settings: DEFAULT_SETTINGS,
      now,
    });
    expect(peak).toBe(15);
  });

  it('counts unreturned overdue chairs against current availability until marked returned', () => {
    const overdueLoan = makeLoan({
      loan_id: 'LN-OVERDUE',
      quantity: 12,
      start_iso: '2026-06-08T07:00:00.000Z',
      end_iso: '2026-06-09T06:00:00.000Z', // 3 hours before `now`!
      status: 'confirmed',
    });

    // Unreturned overdue chairs must hold stock for BOTH live (now) AND future windows until returned!
    const peakAtNow = computePeakResourceUsage({
      resourceType: 'chairs',
      windowStartMs: now.getTime(),
      windowEndMs: now.getTime() + 24 * 3600_000,
      loans: [overdueLoan],
      bookings: [],
      settings: DEFAULT_SETTINGS,
      now,
    });
    expect(peakAtNow).toBe(12);

    const peakInFuture = computePeakResourceUsage({
      resourceType: 'chairs',
      windowStartMs: now.getTime() + 2 * 3600_000,
      windowEndMs: now.getTime() + 26 * 3600_000,
      loans: [overdueLoan],
      bookings: [],
      settings: DEFAULT_SETTINGS,
      now,
    });
    expect(peakInFuture).toBe(12);

    // Once marked returned, it consumes 0
    const peakAfterReturn = computePeakResourceUsage({
      resourceType: 'chairs',
      windowStartMs: now.getTime(),
      windowEndMs: now.getTime() + 24 * 3600_000,
      loans: [{ ...overdueLoan, status: 'returned' }],
      bookings: [],
      settings: DEFAULT_SETTINGS,
      now,
    });
    expect(peakAfterReturn).toBe(0);
  });

  it('subtracts chairs_reserved_for_clubroom during overlapping Club Room events', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      chairs_total_inventory: 40,
      chairs_reserved_for_clubroom: 16,
      chairs_max_per_apartment: 15,
    };
    // 14 chairs already lent out + 16 reserved for Club Room = 30 used during event -> only 10 left!
    const existingLoans = [
      makeLoan({
        loan_id: 'LN-EX',
        apartment: '9ד',
        quantity: 14,
        start_iso: '2026-06-10T07:00:00.000Z',
        end_iso: '2026-06-11T07:00:00.000Z',
      }),
    ];
    const bookings = [makeBooking({})];

    const rejected = validateResourceLoanCandidate(
      {
        resource_type: 'chairs',
        quantity: 11,
        pickup_date: '2026-06-10',
        pickup_time: '12:00',
        return_date: '2026-06-11',
        return_time: '12:00',
        apartment: '4ב',
      },
      existingLoans,
      bookings,
      settings,
      now
    );
    expect(rejected.valid).toBe(false);
    expect(rejected.availableCapacity).toBe(10);

    const accepted = validateResourceLoanCandidate(
      {
        resource_type: 'chairs',
        quantity: 10,
        pickup_date: '2026-06-10',
        pickup_time: '12:00',
        return_date: '2026-06-11',
        return_time: '12:00',
        apartment: '4ב',
      },
      existingLoans,
      bookings,
      settings,
      now
    );
    expect(accepted.valid).toBe(true);
    expect(accepted.clubroomOverlaps).toHaveLength(1);
    expect(accepted.warnings?.length).toBeGreaterThan(0);
  });

  it('enforces fridge kosher tag, rules checkbox, and concurrent slot cap', () => {
    const missingRules = validateResourceLoanCandidate(
      {
        resource_type: 'fridge',
        quantity: 1,
        kosher_tag: 'dairy',
        pickup_date: '2026-06-10',
        pickup_time: '10:00',
        return_date: '2026-06-11',
        return_time: '10:00',
        accepted_fridge_rules: false,
        apartment: '4ב',
      },
      [],
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(missingRules.valid).toBe(false);

    const missingKosher = validateResourceLoanCandidate(
      {
        resource_type: 'fridge',
        quantity: 1,
        kosher_tag: '',
        pickup_date: '2026-06-10',
        pickup_time: '10:00',
        return_date: '2026-06-11',
        return_time: '10:00',
        accepted_fridge_rules: true,
        apartment: '4ב',
      },
      [],
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(missingKosher.valid).toBe(false);

    // Fill all 3 fridge slots
    const fullFridge = [1, 2, 3].map((n) =>
      makeLoan({
        loan_id: `LN-F-${n}`,
        resource_type: 'fridge',
        apartment: `${n}א`,
        quantity: 1,
        kosher_tag: 'pareve',
        start_iso: '2026-06-10T07:00:00.000Z',
        end_iso: '2026-06-11T07:00:00.000Z',
      })
    );

    const overCap = validateResourceLoanCandidate(
      {
        resource_type: 'fridge',
        quantity: 1,
        kosher_tag: 'pareve',
        pickup_date: '2026-06-10',
        pickup_time: '12:00',
        return_date: '2026-06-11',
        return_time: '12:00',
        accepted_fridge_rules: true,
        apartment: '4ב',
      },
      fullFridge,
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(overCap.valid).toBe(false);
    expect(overCap.availableCapacity).toBe(0);
  });

  it('blocks pickup/return inside another apartment Club Room booking window when Nuki resource access is ON, but allows same apartment', () => {
    const nukiOnSettings = {
      ...DEFAULT_SETTINGS,
      nuki_mode: 'keypad_pin' as const,
      resource_nuki_access_enabled: true,
      resource_nuki_window_minutes: 30,
    };
    const otherAptBooking = makeBooking({ apartment: '7ג' }); // 18:00-21:00 local

    const blocked = validateResourceLoanCandidate(
      {
        resource_type: 'chairs',
        quantity: 6,
        pickup_date: '2026-06-10',
        pickup_time: '19:00', // right inside 7ג's booking!
        return_date: '2026-06-11',
        return_time: '12:00',
        apartment: '4ב',
      },
      [],
      [otherAptBooking],
      nukiOnSettings,
      now
    );
    expect(blocked.valid).toBe(false);

    // Same apartment hosting the event is allowed!
    const sameAptAllowed = validateResourceLoanCandidate(
      {
        resource_type: 'chairs',
        quantity: 6,
        pickup_date: '2026-06-10',
        pickup_time: '19:00',
        return_date: '2026-06-11',
        return_time: '12:00',
        apartment: '7ג',
      },
      [],
      [otherAptBooking],
      nukiOnSettings,
      now
    );
    expect(sameAptAllowed.valid).toBe(true);
  });

  it('computes symmetric clamped Nuki resource windows and detects bidirectional overlaps', () => {
    const win = computeResourceNukiWindow('2026-06-10T10:00:00.000Z', 120); // clamped to 60m => +-30m
    expect(win.fromIso).toBe('2026-06-10T09:30:00.000Z');
    expect(win.untilIso).toBe('2026-06-10T10:30:00.000Z');

    const booking = makeBooking({}); // 15:00Z - 18:00Z
    const loan = makeLoan({
      start_iso: '2026-06-10T16:00:00.000Z',
      end_iso: '2026-06-11T10:00:00.000Z',
    });

    const loanOverlaps = findClubroomOverlapsForLoan({
      startIso: loan.start_iso,
      endIso: loan.end_iso,
      apartment: loan.apartment,
      bookings: [booking],
      settings: DEFAULT_SETTINGS,
    });
    expect(loanOverlaps).toHaveLength(1);
    expect(loanOverlaps[0].collidesPickup).toBe(true);
    expect(loanOverlaps[0].collidesReturn).toBe(false);

    const bookingOverlaps = findResourceOverlapsForClubroomBooking({
      bookingStartIso: booking.start_iso,
      bookingEndIso: booking.end_iso,
      bookingApartment: booking.apartment,
      loans: [loan],
      settings: DEFAULT_SETTINGS,
    });
    expect(bookingOverlaps).toHaveLength(1);
    expect(bookingOverlaps[0].collidesPickupWindow).toBe(true);
    expect(bookingOverlaps[0].collidesReturnWindow).toBe(false);
  });
});
