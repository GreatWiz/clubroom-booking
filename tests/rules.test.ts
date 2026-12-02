import { describe, it, expect } from 'vitest';
import {
  computePhotoCompletionStatus,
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
    start_iso: '2026-12-10T18:00:00.000Z',
    end_iso: '2026-12-10T20:00:00.000Z',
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

  it('rejects overlapping bookings including 15-minute turnover buffer', () => {
    const res = validateBookingCandidate(
      {
        date: '2026-12-10',
        start_time: '20:10', // within 15m buffer after 20:00
        end_time: '22:00',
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

  it('enforces monthly apartment quota for residents while allowing admin override', () => {
    const twoInDec = [
      makeBooking({ booking_id: 'BK-A', apartment: '4B', date: '2026-12-03', start_iso: '2026-12-03T16:00:00.000Z', end_iso: '2026-12-03T18:00:00.000Z' }),
      makeBooking({ booking_id: 'BK-B', apartment: '4B', date: '2026-12-07', start_iso: '2026-12-07T16:00:00.000Z', end_iso: '2026-12-07T18:00:00.000Z' }),
    ];
    const candidate = {
      date: '2026-12-20',
      start_time: '18:00',
      end_time: '20:00',
      guests_count: 10,
      event_title: 'Third Party',
      accepted_rules: true,
    };

    const residentResult = validateBookingCandidate(candidate, resident, twoInDec, DEFAULT_SETTINGS, now);
    expect(residentResult.valid).toBe(false);
    expect(residentResult.error).toContain('מכסה החודשית');

    const adminResult = validateBookingCandidate(candidate, admin, twoInDec, DEFAULT_SETTINGS, now);
    expect(adminResult.valid).toBe(true);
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
