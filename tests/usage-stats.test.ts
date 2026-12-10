import { describe, it, expect } from 'vitest';
import {
  buildApartmentStatsSheetRows,
  computeUsageStats,
  computeUsageStatsBundle,
  csvSafeCell,
  formatStatsAsCsv,
  isBookingShortNotice,
  isLateCancellation,
} from '@/lib/stats/usage-stats';
import {
  DEFAULT_SETTINGS,
  type AuditLogEntry,
  type Booking,
  type InspectionPhoto,
  type Resident,
} from '@/lib/types';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const residents: Resident[] = [
  {
    resident_id: 'RES-1',
    full_name: 'Dana Cohen',
    apartment: '4B',
    email: 'dana@test.house',
    phone_e164: '+972501111111',
    role: 'resident',
    status: 'active',
    preferred_channel: 'email',
    notes: '',
  },
  {
    resident_id: 'RES-2',
    full_name: 'Omer Shapira',
    apartment: '7C',
    email: 'omer@test.house',
    phone_e164: '+972502222222',
    role: 'resident',
    status: 'active',
    preferred_channel: 'email',
    notes: '',
  },
  {
    resident_id: 'RES-3',
    full_name: 'Noa Barak',
    apartment: '9D',
    email: 'noa@test.house',
    phone_e164: '+972503333333',
    role: 'resident',
    status: 'active',
    preferred_channel: 'email',
    notes: '',
  },
];

function mkBooking(overrides: Partial<Booking> & { booking_id: string; apartment: string }): Booking {
  const start = new Date(NOW.getTime() - 2 * DAY);
  const end = new Date(start.getTime() + 3 * HOUR);
  return {
    resident_id: 'RES-1',
    resident_name: 'Dana Cohen',
    date: start.toISOString().slice(0, 10),
    start_time: '16:00',
    end_time: '19:00',
    start_iso: start.toISOString(),
    end_iso: end.toISOString(),
    event_title: 'Event',
    guests_count: 10,
    status: 'completed',
    nuki_auth_id: '',
    nuki_auth_type: 'keypad_pin',
    nuki_access_code: '',
    nuki_status: 'cleaned_up',
    before_photos_status: 'complete',
    after_photos_status: 'complete',
    post_booking_reminder_sent: true,
    overdue_alert_sent: false,
    created_at: new Date(start.getTime() - 5 * DAY).toISOString(),
    updated_at: end.toISOString(),
    admin_notes: '',
    ...overrides,
  };
}

describe('Usage & abuse monitoring stats', () => {
  it('detects short-notice bookings and late cancellations accurately', () => {
    const start = new Date(NOW.getTime() + 30 * HOUR).toISOString();
    expect(isBookingShortNotice({ created_at: NOW.toISOString(), start_iso: start }, 2)).toBe(true);
    expect(isBookingShortNotice({ created_at: NOW.toISOString(), start_iso: start }, 1)).toBe(false);

    const lateCancel = mkBooking({
      booking_id: 'BK-LATE',
      apartment: '7C',
      status: 'cancelled',
      start_iso: new Date(NOW.getTime() + 10 * HOUR).toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(isLateCancellation(lateCancel)).toBe(true);

    const earlyCancel = mkBooking({
      booking_id: 'BK-EARLY',
      apartment: '7C',
      status: 'cancelled',
      start_iso: new Date(NOW.getTime() + 5 * DAY).toISOString(),
      updated_at: NOW.toISOString(),
    });
    expect(isLateCancellation(earlyCancel)).toBe(false);
  });

  it('aggregates apartment orders, cancellations, short-notice hoarding, photo issues, and sorts flagged first', () => {
    const bookings: Booking[] = [
      // Apt 7C: 3 cancellations (2 of them late <24h) + 1 active -> should trigger frequent + late cancellation flags
      mkBooking({
        booking_id: 'BK-C1',
        apartment: '7C',
        resident_id: 'RES-2',
        resident_name: 'Omer Shapira',
        status: 'cancelled',
        start_iso: new Date(NOW.getTime() - 3 * DAY).toISOString(),
        end_iso: new Date(NOW.getTime() - 3 * DAY + 2 * HOUR).toISOString(),
        created_at: new Date(NOW.getTime() - 10 * DAY).toISOString(),
        updated_at: new Date(NOW.getTime() - 3 * DAY - 5 * HOUR).toISOString(), // 5h before -> late
      }),
      mkBooking({
        booking_id: 'BK-C2',
        apartment: '7C',
        resident_id: 'RES-2',
        resident_name: 'Omer Shapira',
        status: 'cancelled',
        start_iso: new Date(NOW.getTime() - 1 * DAY).toISOString(),
        end_iso: new Date(NOW.getTime() - 1 * DAY + 2 * HOUR).toISOString(),
        created_at: new Date(NOW.getTime() - 8 * DAY).toISOString(),
        updated_at: new Date(NOW.getTime() - 1 * DAY - 12 * HOUR).toISOString(), // 12h before -> late
      }),
      mkBooking({
        booking_id: 'BK-C3',
        apartment: '7C',
        resident_id: 'RES-2',
        resident_name: 'Omer Shapira',
        status: 'cancelled',
        start_iso: new Date(NOW.getTime() + 10 * DAY).toISOString(),
        end_iso: new Date(NOW.getTime() + 10 * DAY + 2 * HOUR).toISOString(),
        created_at: new Date(NOW.getTime() - 2 * DAY).toISOString(),
        updated_at: new Date(NOW.getTime() - 1 * DAY).toISOString(), // early cancel
      }),
      // Apt 4B: 4 short-notice completed bookings in 30d + 1 active + 1 overdue photo -> short_notice_heavy + high_usage + photo_issues
      ...Array.from({ length: 4 }, (_, i) => {
        const st = new Date(NOW.getTime() - (i + 2) * DAY);
        return mkBooking({
          booking_id: `BK-SN-${i}`,
          apartment: '4B',
          start_iso: st.toISOString(),
          end_iso: new Date(st.getTime() + 4 * HOUR).toISOString(),
          created_at: new Date(st.getTime() - 12 * HOUR).toISOString(), // booked 12h before -> short notice
          after_photos_status: i === 0 ? 'overdue' : 'complete',
        });
      }),
      mkBooking({
        booking_id: 'BK-ACTIVE-4B',
        apartment: '4B',
        status: 'confirmed',
        start_iso: new Date(NOW.getTime() + 5 * DAY).toISOString(),
        end_iso: new Date(NOW.getTime() + 5 * DAY + 3 * HOUR).toISOString(),
        created_at: new Date(NOW.getTime() - 1 * DAY).toISOString(),
      }),
      // Old booking 60 days ago for 9D -> only visible in 90d / allTime, not 30d
      mkBooking({
        booking_id: 'BK-OLD-9D',
        apartment: '9D',
        resident_id: 'RES-3',
        resident_name: 'Noa Barak',
        start_iso: new Date(NOW.getTime() - 60 * DAY).toISOString(),
        end_iso: new Date(NOW.getTime() - 60 * DAY + 2 * HOUR).toISOString(),
        created_at: new Date(NOW.getTime() - 65 * DAY).toISOString(),
        updated_at: new Date(NOW.getTime() - 60 * DAY).toISOString(),
      }),
    ];

    const photos: InspectionPhoto[] = [
      {
        photo_id: 'PHO-1',
        booking_id: 'BK-SN-1',
        checkpoint_id: 'CHK-KITCHEN',
        checkpoint_label: 'Kitchen',
        stage: 'after',
        storage_file_id: 'f1',
        uploaded_by: 'RES-1',
        uploaded_at: NOW.toISOString(),
        resident_note: '',
        admin_review_status: 'issue_flagged',
      },
    ];

    const auditLogs: AuditLogEntry[] = [
      {
        timestamp: new Date(NOW.getTime() - 3 * DAY - 5 * HOUR).toISOString(),
        actor_id: 'RES-2',
        action: 'BOOKING_CANCELLED',
        booking_id: 'BK-C1',
        status: 'ok',
        details: 'late=yes',
      },
    ];

    const bundle = computeUsageStatsBundle({
      bookings,
      residents,
      photos,
      auditLogs,
      settings: DEFAULT_SETTINGS,
      now: NOW,
    });

    const d30 = bundle.last30d;
    expect(d30.summary.totalBookings).toBe(8);
    expect(d30.summary.activeNow).toBe(1);
    expect(d30.summary.cancelled).toBe(3);
    expect(d30.summary.lateCancellations).toBe(2);
    expect(d30.summary.shortNoticeBookings).toBe(4);
    expect(d30.summary.flaggedApartmentsCount).toBe(2);

    const apt4B = d30.apartments.find((a) => a.apartment === '4B')!;
    expect(apt4B.activeBookings).toBe(1);
    expect(apt4B.shortNoticeBookings).toBe(4);
    expect(apt4B.totalHours).toBe(19);
    expect(apt4B.overduePhotos).toBe(1);
    expect(apt4B.flaggedPhotos).toBe(1);
    expect(apt4B.abuseSignals).toEqual(
      expect.arrayContaining(['short_notice_heavy', 'high_usage', 'photo_issues'])
    );

    const apt7C = d30.apartments.find((a) => a.apartment === '7C')!;
    expect(apt7C.cancelled).toBe(3);
    expect(apt7C.lateCancellations).toBe(2);
    expect(apt7C.cancellationRatePct).toBe(100);
    expect(apt7C.abuseSignals).toEqual(
      expect.arrayContaining(['frequent_cancellations', 'late_cancellations'])
    );

    // 9D had 0 bookings in 30d, but 1 booking in 90d
    expect(d30.apartments.find((a) => a.apartment === '9D')!.totalBookings).toBe(0);
    expect(bundle.last90d.apartments.find((a) => a.apartment === '9D')!.totalBookings).toBe(1);
    // Clean apartment (9D) is sorted after flagged apartments
    expect(d30.apartments[d30.apartments.length - 1].apartment).toBe('9D');

    // Sheet row export includes both 30d and all-time metrics
    const sheetRows = buildApartmentStatsSheetRows(bundle);
    const row7C = sheetRows.find((r) => r.apartment === '7C')!;
    expect(row7C.cancellations_30d).toBe(3);
    expect(row7C.late_cancellations_30d).toBe(2);
    expect(row7C.abuse_flags).toContain('frequent_cancellations');
  });

  it('neutralizes CSV formula injection and includes UTF-8 BOM', () => {
    expect(csvSafeCell('=CMD()')).toBe("'=CMD()");
    expect(csvSafeCell('+1234')).toBe("'+1234");
    expect(csvSafeCell('-1+2')).toBe("'-1+2");
    expect(csvSafeCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvSafeCell('hello, "world"')).toBe('"hello, ""world"""');

    const report = computeUsageStats({
      bookings: [],
      residents: [{ ...residents[0], full_name: '=HYPERLINK("http://evil")' }],
      photos: [],
      settings: DEFAULT_SETTINGS,
      now: NOW,
      windowDays: 30,
    });
    const csv = formatStatsAsCsv(report);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=HYPERLINK");
  });
});
