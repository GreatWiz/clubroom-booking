import { describe, it, expect } from 'vitest';
import {
  bookingContinuesToNextDay,
  computePhotoCompletionStatus,
  formatBookingTimeRange,
  getCheckpointsForStage,
  localDateTimeToUtcIso,
  validateBookingCandidate,
} from '@/lib/bookings/rules';
import {
  DEFAULT_CHECKPOINTS,
  DEFAULT_SETTINGS,
  type Booking,
  type InspectionPhoto,
  type Resident,
} from '@/lib/types';

const resident: Resident = {
  resident_id: 'RES-001',
  full_name: 'Dana Cohen',
  apartment: '4B',
  email: 'dana@oakwood.house',
  phone_e164: '+972502222222',
  role: 'resident',
  status: 'active',
  preferred_channel: 'email',
  notes: '',
};

const admin: Resident = {
  ...resident,
  resident_id: 'RES-ADMIN',
  role: 'admin',
};

const now = new Date('2026-12-01T10:00:00.000Z');

function makeBooking(overrides: Partial<Booking> = {}): Booking {
  return {
    booking_id: 'BK-1',
    resident_id: 'RES-002',
    apartment: '7C',
    resident_name: 'Omer',
    date: '2026-12-10',
    start_time: '18:00',
    end_time: '20:00',
    start_iso: '2026-12-10T16:00:00.000Z',
    end_iso: '2026-12-10T18:00:00.000Z',
    event_title: 'Dinner',
    guests_count: 10,
    status: 'confirmed',
    nuki_auth_id: '',
    nuki_auth_type: 'keypad_pin',
    nuki_access_code: '482917',
    nuki_status: 'issued',
    before_photos_status: 'not_started',
    after_photos_status: 'not_started',
    post_booking_reminder_sent: false,
    overdue_alert_sent: false,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    admin_notes: '',
    ...overrides,
  };
}

describe('Booking validation & Photo Wizard rules', () => {
  it('accepts a valid free slot', () => {
    const res = validateBookingCandidate(
      {
        date: '2026-12-10',
        start_time: '14:00',
        end_time: '16:30',
        guests_count: 15,
        event_title: 'Birthday',
        accepted_rules: true,
      },
      resident,
      [makeBooking()],
      DEFAULT_SETTINGS,
      now
    );
    expect(res.valid).toBe(true);
    // Asia/Jerusalem is UTC+2 in December
    expect(res.startIso).toBe('2026-12-10T12:00:00.000Z');
  });

  it('enforces 2-hour minimum slot duration and accepts exact 2-hour slots', () => {
    const tooShort = validateBookingCandidate(
      {
        date: '2026-12-12',
        start_time: '14:00',
        end_time: '15:30',
        guests_count: 8,
        event_title: 'Short Meet',
        accepted_rules: true,
      },
      resident,
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(tooShort.valid).toBe(false);
    expect(tooShort.error).toContain('2');

    const exactMin = validateBookingCandidate(
      {
        date: '2026-12-12',
        start_time: '14:00',
        end_time: '16:00',
        guests_count: 8,
        event_title: 'Two Hour Meet',
        accepted_rules: true,
      },
      resident,
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(exactMin.valid).toBe(true);
  });

  it('allows up to 24-hour slots (both 00:00–24:00 and rolling overnight) and rejects >24h', () => {
    const fullDay = validateBookingCandidate(
      {
        date: '2026-12-14',
        start_time: '00:00',
        end_time: '24:00',
        guests_count: 20,
        event_title: 'Full Day Event',
        accepted_rules: true,
      },
      resident,
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(fullDay.valid).toBe(true);
    expect(fullDay.normalizedEndTime).toBe('00:00');
    expect(fullDay.resolvedEndDate).toBe('2026-12-15');
    expect(
      new Date(fullDay.endIso!).getTime() - new Date(fullDay.startIso!).getTime()
    ).toBe(24 * 60 * 60 * 1000);

    const rolling24h = validateBookingCandidate(
      {
        date: '2026-12-16',
        end_date: '2026-12-17',
        start_time: '18:00',
        end_time: '18:00',
        guests_count: 15,
        event_title: 'Shabbat Hosting',
        accepted_rules: true,
      },
      resident,
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(rolling24h.valid).toBe(true);
    expect(
      new Date(rolling24h.endIso!).getTime() - new Date(rolling24h.startIso!).getTime()
    ).toBe(24 * 60 * 60 * 1000);

    const over24h = validateBookingCandidate(
      {
        date: '2026-12-16',
        end_date: '2026-12-17',
        start_time: '18:00',
        end_time: '18:30',
        guests_count: 15,
        event_title: 'Too Long',
        accepted_rules: true,
      },
      resident,
      [],
      DEFAULT_SETTINGS,
      now
    );
    expect(over24h.valid).toBe(false);
    expect(over24h.error).toContain('24');
  });

  it('detects conflicts across midnight for overnight / 24h bookings', () => {
    const overnightExisting = makeBooking({
      date: '2026-12-16',
      start_time: '18:00',
      end_time: '18:00',
      start_iso: '2026-12-16T16:00:00.000Z',
      end_iso: '2026-12-17T16:00:00.000Z',
    });

    const nextDayOverlap = validateBookingCandidate(
      {
        date: '2026-12-17',
        start_time: '12:00',
        end_time: '15:00',
        guests_count: 10,
        event_title: 'Lunch',
        accepted_rules: true,
      },
      resident,
      [overnightExisting],
      DEFAULT_SETTINGS,
      now
    );
    expect(nextDayOverlap.valid).toBe(false);
    expect(nextDayOverlap.error).toContain('מתנגשות');

    const afterBuffer = validateBookingCandidate(
      {
        date: '2026-12-17',
        start_time: '18:30',
        end_time: '21:00',
        guests_count: 10,
        event_title: 'Evening',
        accepted_rules: true,
      },
      resident,
      [overnightExisting],
      DEFAULT_SETTINGS,
      now
    );
    expect(afterBuffer.valid).toBe(true);
  });

  it('formats same-day, midnight, and overnight booking ranges cleanly', () => {
    expect(
      formatBookingTimeRange({ start_time: '14:00', end_time: '18:00' })
    ).toBe('14:00–18:00');
    expect(
      formatBookingTimeRange({ start_time: '00:00', end_time: '00:00' })
    ).toBe('00:00–24:00');
    expect(
      bookingContinuesToNextDay({ start_time: '00:00', end_time: '00:00' })
    ).toBe(false);
    expect(
      bookingContinuesToNextDay({ start_time: '18:00', end_time: '18:00' })
    ).toBe(true);
    expect(
      formatBookingTimeRange({ start_time: '18:00', end_time: '18:00' })
    ).toBe('18:00–18:00 (+יום)');
  });

  it('rejects overlapping bookings including 15-minute turnover buffer', () => {
    const res = validateBookingCandidate(
      {
        date: '2026-12-10',
        start_time: '20:10', // within 15m buffer after 20:00
        end_time: '22:10',
        guests_count: 10,
        event_title: 'Late Hangout',
        accepted_rules: true,
      },
      resident,
      [makeBooking({ start_iso: '2026-12-10T16:00:00.000Z', end_iso: '2026-12-10T18:00:00.000Z' })],
      DEFAULT_SETTINGS,
      now
    );
    expect(res.valid).toBe(false);
    expect(res.error).toContain('מתנגשות');
  });

  it('enforces 1 ongoing order per apartment while allowing free slots within 2 days forward and admin override', () => {
    const ongoingFuture = makeBooking({
      booking_id: 'BK-A',
      apartment: '4B',
      date: '2026-12-15',
      start_iso: '2026-12-15T16:00:00.000Z',
      end_iso: '2026-12-15T18:00:00.000Z',
      status: 'confirmed',
    });

    // Advance booking (> 2 days from now = 2026-12-01T10:00Z) is blocked when apt already has 1 ongoing order
    const farCandidate = {
      date: '2026-12-20',
      start_time: '18:00',
      end_time: '20:00',
      guests_count: 10,
      event_title: 'Second Advance Booking',
      accepted_rules: true,
    };
    const blocked = validateBookingCandidate(farCandidate, resident, [ongoingFuture], DEFAULT_SETTINGS, now);
    expect(blocked.valid).toBe(false);
    expect(blocked.error).toContain('הזמנה פעילה');
    expect(blocked.error).toContain('2');

    // Admin bypasses the ongoing-order limit
    const adminAllowed = validateBookingCandidate(farCandidate, admin, [ongoingFuture], DEFAULT_SETTINGS, now);
    expect(adminAllowed.valid).toBe(true);

    // Within 2 days forward (2026-12-02 18:00 local = 16:00Z, ~30h from now), room is free -> allowed!
    const shortNoticeCandidate = {
      date: '2026-12-02',
      start_time: '18:00',
      end_time: '20:00',
      guests_count: 8,
      event_title: 'Short Notice Gathering',
      accepted_rules: true,
    };
    const shortNoticeOk = validateBookingCandidate(
      shortNoticeCandidate,
      resident,
      [ongoingFuture],
      DEFAULT_SETTINGS,
      now
    );
    expect(shortNoticeOk.valid).toBe(true);
    expect(shortNoticeOk.isShortNotice).toBe(true);

    // Still rejects overlapping bookings inside the 2-day window
    const occupiedTomorrow = makeBooking({
      booking_id: 'BK-OTHER',
      apartment: '9D',
      date: '2026-12-02',
      start_time: '18:00',
      end_time: '20:00',
      start_iso: '2026-12-02T16:00:00.000Z',
      end_iso: '2026-12-02T18:00:00.000Z',
    });
    const shortNoticeConflict = validateBookingCandidate(
      shortNoticeCandidate,
      resident,
      [ongoingFuture, occupiedTomorrow],
      DEFAULT_SETTINGS,
      now
    );
    expect(shortNoticeConflict.valid).toBe(false);
    expect(shortNoticeConflict.error).toContain('מתנגשות');

    // Disabling short_notice_window_days (0) blocks even near-term second orders
    const disabledWindow = validateBookingCandidate(
      shortNoticeCandidate,
      resident,
      [ongoingFuture],
      { ...DEFAULT_SETTINGS, short_notice_window_days: 0 },
      now
    );
    expect(disabledWindow.valid).toBe(false);
    expect(disabledWindow.error).toContain('הזמנה פעילה');

    // Completed, cancelled, or already-ended bookings do NOT count as ongoing
    const nonOngoing = [
      makeBooking({ booking_id: 'BK-DONE', apartment: '4B', status: 'completed', end_iso: '2026-11-28T18:00:00.000Z' }),
      makeBooking({ booking_id: 'BK-CANC', apartment: '4B', status: 'cancelled', end_iso: '2026-12-18T18:00:00.000Z' }),
      makeBooking({ booking_id: 'BK-PAST', apartment: '4B', status: 'confirmed', start_iso: '2026-12-01T06:00:00.000Z', end_iso: '2026-12-01T08:00:00.000Z' }),
    ];
    const afterFinished = validateBookingCandidate(farCandidate, resident, nonOngoing, DEFAULT_SETTINGS, now);
    expect(afterFinished.valid).toBe(true);
    expect(afterFinished.isShortNotice).toBe(false);
  });

  it('converts local timezone wall clock times accurately to UTC ISO', () => {
    // Asia/Jerusalem is UTC+2 in December
    const iso = localDateTimeToUtcIso('2026-12-15', '18:00', 'Asia/Jerusalem');
    expect(iso).toBe('2026-12-15T16:00:00.000Z');
  });

  it('computes Before and After Photo Wizard completion statuses accurately', () => {
    const beforeSteps = getCheckpointsForStage(DEFAULT_CHECKPOINTS, 'before');
    const afterSteps = getCheckpointsForStage(DEFAULT_CHECKPOINTS, 'after');
    expect(beforeSteps.length).toBe(2); // Kitchen + Main Room
    expect(afterSteps.length).toBe(4); // Kitchen + Main Room + Trash + AC

    const partialPhotos: InspectionPhoto[] = [
      {
        photo_id: 'PHO-1',
        booking_id: 'BK-1',
        checkpoint_id: 'CHK-KITCHEN',
        checkpoint_label: 'Kitchen & Sink',
        stage: 'before',
        storage_file_id: 'f1',
        uploaded_by: 'RES-001',
        uploaded_at: now.toISOString(),
        resident_note: '',
        admin_review_status: 'pending',
      },
    ];
    expect(computePhotoCompletionStatus(DEFAULT_CHECKPOINTS, [], 'before')).toBe('not_started');
    expect(computePhotoCompletionStatus(DEFAULT_CHECKPOINTS, partialPhotos, 'before')).toBe('partial');

    const completeBefore: InspectionPhoto[] = [
      ...partialPhotos,
      { ...partialPhotos[0], photo_id: 'PHO-2', checkpoint_id: 'CHK-MAIN-ROOM' },
    ];
    expect(computePhotoCompletionStatus(DEFAULT_CHECKPOINTS, completeBefore, 'before')).toBe('complete');
  });
});
