import type {
  AbuseSignalCode,
  ApartmentStatsSheetRow,
  ApartmentUsageStat,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  BuildingUsageSummary,
  InspectionPhoto,
  Resident,
  UsageStatsBundle,
  UsageStatsReport,
} from '@/lib/types';

export const LATE_CANCELLATION_HOURS = 24;

export interface ComputeUsageStatsInput {
  bookings: Booking[];
  residents: Resident[];
  photos: InspectionPhoto[];
  auditLogs?: AuditLogEntry[];
  settings: Pick<BuildingSettings, 'short_notice_window_days'>;
  now?: Date;
  windowDays: number | null;
}

export const ABUSE_SIGNAL_LABELS_HE: Record<AbuseSignalCode, string> = {
  frequent_cancellations: 'ביטולים תכופים',
  late_cancellations: 'ביטולים ברגע האחרון (<24 ש׳)',
  short_notice_heavy: 'שימוש חוזר בהתראה קצרה',
  high_usage: 'שימוש אינטנסיבי',
  photo_issues: 'חריגות צילום',
};

function parseMs(iso: string | undefined): number {
  if (!iso) return NaN;
  return new Date(iso).getTime();
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function isBookingShortNotice(
  booking: Pick<Booking, 'created_at' | 'start_iso'>,
  shortNoticeWindowDays: number
): boolean {
  if (shortNoticeWindowDays <= 0) return false;
  const createdMs = parseMs(booking.created_at);
  const startMs = parseMs(booking.start_iso);
  if (!Number.isFinite(createdMs) || !Number.isFinite(startMs)) return false;
  const windowMs = shortNoticeWindowDays * 24 * 60 * 60 * 1000;
  return startMs - createdMs <= windowMs;
}

export function isLateCancellation(
  booking: Pick<Booking, 'status' | 'start_iso' | 'updated_at'>,
  cancelledAtIso?: string
): boolean {
  if (booking.status !== 'cancelled') return false;
  const startMs = parseMs(booking.start_iso);
  const cancelMs = parseMs(cancelledAtIso || booking.updated_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(cancelMs)) return false;
  return startMs - cancelMs <= LATE_CANCELLATION_HOURS * 60 * 60 * 1000;
}

export function computeUsageStats(input: ComputeUsageStatsInput): UsageStatsReport {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const cutoffMs =
    input.windowDays !== null ? nowMs - input.windowDays * 24 * 60 * 60 * 1000 : null;

  // Map latest BOOKING_CANCELLED timestamp per booking from audit logs (more accurate than updated_at if touched later)
  const cancelTimeByBooking = new Map<string, string>();
  for (const log of input.auditLogs ?? []) {
    if (log.action === 'BOOKING_CANCELLED' && log.booking_id) {
      const prev = cancelTimeByBooking.get(log.booking_id);
      if (!prev || log.timestamp > prev) {
        cancelTimeByBooking.set(log.booking_id, log.timestamp);
      }
    }
  }

  // Flagged photo counts per booking
  const flaggedPhotosByBooking = new Map<string, number>();
  for (const photo of input.photos) {
    if (photo.admin_review_status === 'issue_flagged') {
      flaggedPhotosByBooking.set(
        photo.booking_id,
        (flaggedPhotosByBooking.get(photo.booking_id) ?? 0) + 1
      );
    }
  }

  // Filter bookings falling into the requested window (created or cancelled within window)
  const inWindowBookings = input.bookings.filter((b) => {
    if (cutoffMs === null) return true;
    const createdMs = parseMs(b.created_at);
    const startMs = parseMs(b.start_iso);
    const cancelMs =
      b.status === 'cancelled'
        ? parseMs(cancelTimeByBooking.get(b.booking_id) || b.updated_at)
        : NaN;
    const activityMs = Math.max(
      Number.isFinite(createdMs) ? createdMs : -Infinity,
      Number.isFinite(cancelMs) ? cancelMs : -Infinity,
      Number.isFinite(startMs) && startMs <= nowMs ? startMs : -Infinity
    );
    return activityMs >= cutoffMs;
  });

  // Seed apartment buckets with all known residents so quiet apartments are visible too
  const aptMap = new Map<
    string,
    {
      displayApt: string;
      residentNames: Set<string>;
      activeBookings: number;
      totalBookings: number;
      confirmedOrCompleted: number;
      cancelled: number;
      lateCancellations: number;
      rejected: number;
      shortNoticeBookings: number;
      totalHours: number;
      overduePhotos: number;
      flaggedPhotos: number;
      lastBookingAt: string | null;
    }
  >();

  const ensureBucket = (rawApt: string) => {
    const key = rawApt.trim().toLowerCase() || 'unknown';
    let bucket = aptMap.get(key);
    if (!bucket) {
      bucket = {
        displayApt: rawApt.trim() || '—',
        residentNames: new Set<string>(),
        activeBookings: 0,
        totalBookings: 0,
        confirmedOrCompleted: 0,
        cancelled: 0,
        lateCancellations: 0,
        rejected: 0,
        shortNoticeBookings: 0,
        totalHours: 0,
        overduePhotos: 0,
        flaggedPhotos: 0,
        lastBookingAt: null,
      };
      aptMap.set(key, bucket);
    }
    return bucket;
  };

  for (const r of input.residents) {
    const bucket = ensureBucket(r.apartment);
    if (r.full_name) bucket.residentNames.add(r.full_name);
  }

  // Ongoing bookings count is always current (regardless of time window)
  let totalActiveNow = 0;
  for (const b of input.bookings) {
    const isOngoing =
      (b.status === 'confirmed' || b.status === 'pending') && parseMs(b.end_iso) > nowMs;
    if (isOngoing) {
      totalActiveNow += 1;
      const bucket = ensureBucket(b.apartment);
      bucket.activeBookings += 1;
      if (b.resident_name) bucket.residentNames.add(b.resident_name);
    }
  }

  for (const b of inWindowBookings) {
    const bucket = ensureBucket(b.apartment);
    if (b.resident_name) bucket.residentNames.add(b.resident_name);
    bucket.totalBookings += 1;

    if (!bucket.lastBookingAt || b.created_at > bucket.lastBookingAt) {
      bucket.lastBookingAt = b.created_at;
    }

    if (b.status === 'confirmed' || b.status === 'completed' || b.status === 'pending') {
      bucket.confirmedOrCompleted += 1;
      const startMs = parseMs(b.start_iso);
      const endMs = parseMs(b.end_iso);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        bucket.totalHours += (endMs - startMs) / 3_600_000;
      }
    } else if (b.status === 'cancelled') {
      bucket.cancelled += 1;
      if (isLateCancellation(b, cancelTimeByBooking.get(b.booking_id))) {
        bucket.lateCancellations += 1;
      }
    } else if (b.status === 'rejected') {
      bucket.rejected += 1;
    }

    if (isBookingShortNotice(b, input.settings.short_notice_window_days)) {
      bucket.shortNoticeBookings += 1;
    }

    if (b.after_photos_status === 'overdue') {
      bucket.overduePhotos += 1;
    }
    bucket.flaggedPhotos += flaggedPhotosByBooking.get(b.booking_id) ?? 0;
  }

  const shortNoticeThreshold =
    input.windowDays === 30 ? 4 : input.windowDays === 90 ? 8 : 10;
  const highUsageBookingsThreshold =
    input.windowDays === 30 ? 5 : input.windowDays === 90 ? 12 : 20;
  const highUsageHoursThreshold =
    input.windowDays === 30 ? 48 : input.windowDays === 90 ? 120 : 200;

  const apartments: ApartmentUsageStat[] = [];
  for (const bucket of aptMap.values()) {
    const cancellationRatePct =
      bucket.totalBookings > 0
        ? Math.round((bucket.cancelled / bucket.totalBookings) * 100)
        : 0;
    const roundedHours = round1(bucket.totalHours);

    const abuseSignals: AbuseSignalCode[] = [];
    if (
      bucket.cancelled >= 3 ||
      (bucket.cancelled >= 2 && cancellationRatePct >= 50)
    ) {
      abuseSignals.push('frequent_cancellations');
    }
    if (bucket.lateCancellations >= 2) {
      abuseSignals.push('late_cancellations');
    }
    if (bucket.shortNoticeBookings >= shortNoticeThreshold) {
      abuseSignals.push('short_notice_heavy');
    }
    if (
      bucket.confirmedOrCompleted >= highUsageBookingsThreshold ||
      roundedHours >= highUsageHoursThreshold
    ) {
      abuseSignals.push('high_usage');
    }
    if (bucket.overduePhotos >= 1 || bucket.flaggedPhotos >= 1) {
      abuseSignals.push('photo_issues');
    }

    apartments.push({
      apartment: bucket.displayApt,
      residentNames: Array.from(bucket.residentNames),
      activeBookings: bucket.activeBookings,
      totalBookings: bucket.totalBookings,
      confirmedOrCompleted: bucket.confirmedOrCompleted,
      cancelled: bucket.cancelled,
      lateCancellations: bucket.lateCancellations,
      rejected: bucket.rejected,
      shortNoticeBookings: bucket.shortNoticeBookings,
      totalHours: roundedHours,
      overduePhotos: bucket.overduePhotos,
      flaggedPhotos: bucket.flaggedPhotos,
      cancellationRatePct,
      lastBookingAt: bucket.lastBookingAt,
      abuseSignals,
    });
  }

  // Flagged apartments first, then busiest, then most cancellations
  apartments.sort((a, b) => {
    if (a.abuseSignals.length !== b.abuseSignals.length) {
      return b.abuseSignals.length - a.abuseSignals.length;
    }
    if (a.totalBookings !== b.totalBookings) return b.totalBookings - a.totalBookings;
    if (a.cancelled !== b.cancelled) return b.cancelled - a.cancelled;
    return a.apartment.localeCompare(b.apartment, 'he');
  });

  const totalBookings = apartments.reduce((s, a) => s + a.totalBookings, 0);
  const confirmedOrCompleted = apartments.reduce((s, a) => s + a.confirmedOrCompleted, 0);
  const cancelled = apartments.reduce((s, a) => s + a.cancelled, 0);
  const lateCancellations = apartments.reduce((s, a) => s + a.lateCancellations, 0);
  const rejected = apartments.reduce((s, a) => s + a.rejected, 0);
  const shortNoticeBookings = apartments.reduce((s, a) => s + a.shortNoticeBookings, 0);
  const totalHoursBooked = round1(apartments.reduce((s, a) => s + a.totalHours, 0));
  const overduePhotos = apartments.reduce((s, a) => s + a.overduePhotos, 0);
  const flaggedPhotos = apartments.reduce((s, a) => s + a.flaggedPhotos, 0);
  const flaggedApartmentsCount = apartments.filter((a) => a.abuseSignals.length > 0).length;

  const summary: BuildingUsageSummary = {
    windowDays: input.windowDays,
    totalBookings,
    activeNow: totalActiveNow,
    confirmedOrCompleted,
    cancelled,
    lateCancellations,
    rejected,
    shortNoticeBookings,
    totalHoursBooked,
    overduePhotos,
    flaggedPhotos,
    cancellationRatePct: totalBookings > 0 ? Math.round((cancelled / totalBookings) * 100) : 0,
    flaggedApartmentsCount,
  };

  return {
    generatedAt: now.toISOString(),
    summary,
    apartments,
  };
}

export function computeUsageStatsBundle(
  input: Omit<ComputeUsageStatsInput, 'windowDays'>
): UsageStatsBundle {
  return {
    last30d: computeUsageStats({ ...input, windowDays: 30 }),
    last90d: computeUsageStats({ ...input, windowDays: 90 }),
    allTime: computeUsageStats({ ...input, windowDays: null }),
  };
}

export function buildApartmentStatsSheetRows(
  bundle: UsageStatsBundle
): ApartmentStatsSheetRow[] {
  const map30 = new Map(
    bundle.last30d.apartments.map((a) => [a.apartment.toLowerCase(), a])
  );
  const updatedAt = bundle.allTime.generatedAt;
  return bundle.allTime.apartments.map((all) => {
    const d30 = map30.get(all.apartment.toLowerCase());
    const combinedFlags = Array.from(
      new Set([...(d30?.abuseSignals ?? []), ...all.abuseSignals])
    );
    return {
      apartment: all.apartment,
      residents: all.residentNames.join(', '),
      active_now: all.activeBookings,
      bookings_30d: d30?.totalBookings ?? 0,
      cancellations_30d: d30?.cancelled ?? 0,
      late_cancellations_30d: d30?.lateCancellations ?? 0,
      short_notice_30d: d30?.shortNoticeBookings ?? 0,
      hours_30d: d30?.totalHours ?? 0,
      total_bookings: all.totalBookings,
      total_cancellations: all.cancelled,
      total_late_cancellations: all.lateCancellations,
      total_short_notice: all.shortNoticeBookings,
      total_hours: all.totalHours,
      overdue_photos: all.overduePhotos,
      flagged_photos: all.flaggedPhotos,
      abuse_flags: combinedFlags.join('; '),
      updated_at: updatedAt,
    };
  });
}

/** Formula-safe CSV cell serializer (prevents Excel/Sheets formula injection — SEC-16). */
export function csvSafeCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function formatStatsAsCsv(report: UsageStatsReport): string {
  const header = [
    'דירה',
    'דיירים',
    'פעילות כרגע',
    'סה״כ הזמנות',
    'מאושרות/הסתיימו',
    'ביטולים',
    'ביטולים ברגע האחרון',
    'שיעור ביטול (%)',
    'הזמנות התראה קצרה',
    'שעות שימוש',
    'צילומים באיחור',
    'צילומים עם בעיה',
    'התראות חריגה',
  ];
  const lines = [header.map(csvSafeCell).join(',')];
  for (const a of report.apartments) {
    lines.push(
      [
        a.apartment,
        a.residentNames.join(' / '),
        a.activeBookings,
        a.totalBookings,
        a.confirmedOrCompleted,
        a.cancelled,
        a.lateCancellations,
        a.cancellationRatePct,
        a.shortNoticeBookings,
        a.totalHours,
        a.overduePhotos,
        a.flaggedPhotos,
        a.abuseSignals.map((code) => ABUSE_SIGNAL_LABELS_HE[code]).join('; '),
      ]
        .map(csvSafeCell)
        .join(',')
    );
  }
  // UTF-8 BOM so Hebrew renders properly when opened in Excel
  return '\uFEFF' + lines.join('\r\n');
}
