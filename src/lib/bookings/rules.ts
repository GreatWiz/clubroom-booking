import type {
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  PhotoCompletionStatus,
  PhotoStage,
  Resident,
} from '@/lib/types';

import { DEFAULT_TEXTS, formatText } from '@/lib/i18n/texts';

export interface CreateBookingCandidate {
  date: string; // YYYY-MM-DD (start date)
  end_date?: string; // YYYY-MM-DD (optional; defaults to date, or date+1 if end_time === '24:00')
  start_time: string; // HH:mm
  end_time: string; // HH:mm (or '24:00')
  guests_count: number;
  event_title: string;
  accepted_rules: boolean;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  startIso?: string;
  endIso?: string;
  normalizedEndTime?: string;
  resolvedEndDate?: string;
  isShortNotice?: boolean;
}

export function timeToMinutes(hhmm: string, allow24 = false): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return -1;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (allow24 && h === 24 && m === 0) return 1440;
  if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
  return h * 60 + m;
}

export function addDaysToYmd(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function diffYmdDays(startYmd: string, endYmd: string): number {
  const [sy, sm, sd] = startYmd.split('-').map(Number);
  const [ey, em, ed] = endYmd.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86_400_000);
}

export function is24HourSchedule(
  settings: Pick<BuildingSettings, 'open_hour' | 'close_hour'>
): boolean {
  const openMin = timeToMinutes(settings.open_hour, false);
  const closeMin = timeToMinutes(settings.close_hour, true);
  return openMin === 0 && (closeMin === 1440 || closeMin === 0);
}

export function formatHoursNumber(minutes: number): string {
  const hrs = minutes / 60;
  return Number.isInteger(hrs) ? String(hrs) : Number(hrs.toFixed(1)).toString();
}

export function bookingContinuesToNextDay(b: {
  start_time: string;
  end_time: string;
  start_iso?: string;
  end_iso?: string;
}): boolean {
  const startMin = timeToMinutes(b.start_time, false);
  const endMin = timeToMinutes(b.end_time, true);
  if (startMin < 0 || endMin <= 0 || endMin === 1440) return false;
  if (endMin <= startMin) return true;
  if (b.start_iso && b.end_iso) {
    const durMin = Math.round(
      (new Date(b.end_iso).getTime() - new Date(b.start_iso).getTime()) / 60_000
    );
    if (durMin >= 1440) return true;
  }
  return false;
}

export function getBookingEndDate(b: {
  date: string;
  start_time: string;
  end_time: string;
  start_iso?: string;
  end_iso?: string;
}): string {
  if (bookingContinuesToNextDay(b) || b.end_time === '00:00' || b.end_time === '24:00') {
    return addDaysToYmd(b.date, 1);
  }
  return b.date;
}

export function formatBookingTimeRange(
  b: {
    start_time: string;
    end_time: string;
    start_iso?: string;
    end_iso?: string;
  },
  nextDayLabel = '+יום'
): string {
  if (bookingContinuesToNextDay(b)) {
    return `${b.start_time}–${b.end_time} (${nextDayLabel})`;
  }
  if (b.end_time === '00:00' || b.end_time === '24:00') {
    return `${b.start_time}–24:00`;
  }
  return `${b.start_time}–${b.end_time}`;
}

/**
 * Converts a local building date (YYYY-MM-DD) + HH:mm into a UTC ISO-8601 string
 * respecting the configured IANA timezone (e.g. "Asia/Jerusalem", "Europe/Berlin", "UTC").
 */
export function localDateTimeToUtcIso(dateStr: string, timeStr: string, timeZone: string): string {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  // Start with a UTC guess equal to wall-clock components
  const guessMs = Date.UTC(y, mo - 1, d, h, mi, 0);

  if (!timeZone || timeZone === 'UTC') {
    return new Date(guessMs).toISOString();
  }

  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    const getOffsetMs = (ms: number): number => {
      const parts = formatter.formatToParts(new Date(ms));
      const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      const hr = map.hour === '24' ? 0 : Number(map.hour);
      const asUtc = Date.UTC(
        Number(map.year),
        Number(map.month) - 1,
        Number(map.day),
        hr,
        Number(map.minute),
        Number(map.second)
      );
      return asUtc - ms;
    };

    const offset1 = getOffsetMs(guessMs);
    const adjusted = guessMs - offset1;
    // Second pass handles DST boundaries cleanly
    const offset2 = getOffsetMs(adjusted);
    return new Date(guessMs - offset2).toISOString();
  } catch {
    return new Date(guessMs).toISOString();
  }
}

export function computeNukiAccessWindow(
  startIso: string,
  endIso: string,
  settings: BuildingSettings
): { allowedFromIso: string; allowedUntilIso: string } {
  const fromMs = new Date(startIso).getTime() - settings.buffer_before_minutes * 60_000;
  const untilMs = new Date(endIso).getTime() + settings.buffer_after_minutes * 60_000;
  return {
    allowedFromIso: new Date(fromMs).toISOString(),
    allowedUntilIso: new Date(untilMs).toISOString(),
  };
}

export function validateBookingCandidate(
  candidate: CreateBookingCandidate,
  resident: Resident,
  existingBookings: Booking[],
  settings: BuildingSettings,
  now = new Date(),
  texts: Record<string, string> = DEFAULT_TEXTS
): ValidationResult {
  if (!candidate.accepted_rules) {
    return { valid: false, error: formatText(texts, 'errors.acceptRules') };
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate.date)) {
    return { valid: false, error: formatText(texts, 'errors.invalidDate') };
  }
  if (candidate.end_date && !/^\d{4}-\d{2}-\d{2}$/.test(candidate.end_date)) {
    return { valid: false, error: formatText(texts, 'errors.invalidDate') };
  }

  const startMin = timeToMinutes(candidate.start_time, false);
  const rawEndMin = timeToMinutes(candidate.end_time, true);
  if (startMin < 0 || rawEndMin < 0) {
    return { valid: false, error: formatText(texts, 'errors.invalidTime') };
  }

  let resolvedEndDate = candidate.end_date || candidate.date;
  let normalizedEndTime = candidate.end_time;
  let endMin = rawEndMin;

  if (rawEndMin === 1440) {
    resolvedEndDate = addDaysToYmd(candidate.date, 1);
    normalizedEndTime = '00:00';
    endMin = 0;
  }

  const dayDiff = diffYmdDays(candidate.date, resolvedEndDate);
  const durationMin = dayDiff * 1440 + (endMin - startMin);

  if (dayDiff < 0 || durationMin <= 0) {
    return { valid: false, error: formatText(texts, 'errors.endBeforeStart') };
  }

  const openMin = timeToMinutes(settings.open_hour, false);
  const closeMin = timeToMinutes(settings.close_hour, true);
  const full24h = is24HourSchedule(settings);

  if (!full24h) {
    const endOffsetMin = dayDiff * 1440 + endMin;
    if (startMin < openMin || endOffsetMin > closeMin) {
      return {
        valid: false,
        error: formatText(texts, 'errors.outsideHours', {
          open: settings.open_hour,
          close: settings.close_hour,
        }),
      };
    }
  }

  if (durationMin < settings.min_duration_minutes) {
    return {
      valid: false,
      error: formatText(texts, 'errors.minDuration', {
        min: settings.min_duration_minutes,
        hours: formatHoursNumber(settings.min_duration_minutes),
      }),
    };
  }
  if (durationMin > settings.max_duration_minutes) {
    return {
      valid: false,
      error: formatText(texts, 'errors.maxDuration', {
        max: settings.max_duration_minutes,
        hours: formatHoursNumber(settings.max_duration_minutes),
      }),
    };
  }

  if (candidate.guests_count < 1 || candidate.guests_count > settings.max_guests) {
    return {
      valid: false,
      error: formatText(texts, 'errors.guestsRange', { max: settings.max_guests }),
    };
  }

  const startIso = localDateTimeToUtcIso(candidate.date, candidate.start_time, settings.timezone);
  const endIso = localDateTimeToUtcIso(resolvedEndDate, normalizedEndTime, settings.timezone);
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();

  if (startMs < now.getTime() - 5 * 60_000) {
    return { valid: false, error: formatText(texts, 'errors.pastTime') };
  }

  const maxAdvanceMs = settings.max_advance_days * 24 * 60 * 60 * 1000;
  if (startMs > now.getTime() + maxAdvanceMs) {
    return {
      valid: false,
      error: formatText(texts, 'errors.tooFarAhead', { days: settings.max_advance_days }),
    };
  }

  const bufferBeforeMs = settings.buffer_before_minutes * 60_000;
  const bufferAfterMs = settings.buffer_after_minutes * 60_000;
  const activeStatuses = new Set(['pending', 'confirmed']);

  for (const existing of existingBookings) {
    if (!activeStatuses.has(existing.status)) continue;
    const exStart = new Date(existing.start_iso).getTime();
    const exEnd = new Date(existing.end_iso).getTime();
    const overlaps = startMs - bufferBeforeMs < exEnd && endMs + bufferAfterMs > exStart;
    if (overlaps) {
      return {
        valid: false,
        error: formatText(texts, 'errors.conflict', {
          start: existing.start_time,
          end: existing.end_time,
          buffer: settings.buffer_before_minutes,
        }),
      };
    }
  }

  const isShortNotice = isWithinShortNoticeWindow(startIso, settings, now);

  if (resident.role !== 'admin' && !isShortNotice) {
    const activeCount = countOngoingApartmentBookings(resident.apartment, existingBookings, now);

    if (activeCount >= settings.max_active_bookings_per_apt) {
      const errorKey =
        settings.short_notice_window_days > 0
          ? 'errors.activeBookingLimit'
          : 'errors.activeBookingLimitNoWindow';
      return {
        valid: false,
        error: formatText(texts, errorKey, {
          apt: resident.apartment,
          limit: settings.max_active_bookings_per_apt,
          days: settings.short_notice_window_days,
        }),
      };
    }
  }

  return { valid: true, startIso, endIso, normalizedEndTime, resolvedEndDate, isShortNotice };
}

/**
 * Counts ongoing (active or upcoming) bookings for an apartment: status is
 * pending or confirmed AND the booking has not ended yet (`end_iso > now`).
 */
export function countOngoingApartmentBookings(
  apartment: string,
  existingBookings: Booking[],
  now = new Date()
): number {
  const target = apartment.trim().toLowerCase();
  const nowMs = now.getTime();
  return existingBookings.filter(
    (b) =>
      b.apartment.trim().toLowerCase() === target &&
      (b.status === 'confirmed' || b.status === 'pending') &&
      new Date(b.end_iso).getTime() > nowMs
  ).length;
}

/**
 * Returns true if the requested start time falls within the short-notice
 * window (`short_notice_window_days` forward from `now`), where any resident
 * may book a free room even if their apartment already holds an ongoing order.
 */
export function isWithinShortNoticeWindow(
  startIso: string,
  settings: Pick<BuildingSettings, 'short_notice_window_days'>,
  now = new Date()
): boolean {
  if (settings.short_notice_window_days <= 0) return false;
  const startMs = new Date(startIso).getTime();
  if (!Number.isFinite(startMs)) return false;
  const windowMs = settings.short_notice_window_days * 24 * 60 * 60 * 1000;
  return startMs <= now.getTime() + windowMs;
}

/**
 * Returns the first other active (pending/confirmed) booking that overlaps `target`
 * including buffers, or null. Used to re-check before approving a request (SEC-17).
 */
export function findOverlappingBooking(
  target: Pick<Booking, 'booking_id' | 'start_iso' | 'end_iso'>,
  existingBookings: Booking[],
  settings: Pick<BuildingSettings, 'buffer_before_minutes' | 'buffer_after_minutes'>,
  statuses: ReadonlyArray<Booking['status']> = ['pending', 'confirmed']
): Booking | null {
  const startMs = new Date(target.start_iso).getTime();
  const endMs = new Date(target.end_iso).getTime();
  const bufferBeforeMs = settings.buffer_before_minutes * 60_000;
  const bufferAfterMs = settings.buffer_after_minutes * 60_000;
  for (const existing of existingBookings) {
    if (existing.booking_id === target.booking_id) continue;
    if (!statuses.includes(existing.status)) continue;
    const exStart = new Date(existing.start_iso).getTime();
    const exEnd = new Date(existing.end_iso).getTime();
    if (startMs - bufferBeforeMs < exEnd && endMs + bufferAfterMs > exStart) return existing;
  }
  return null;
}

export function getCheckpointsForStage(
  checkpoints: PhotoCheckpoint[],
  stage: PhotoStage
): PhotoCheckpoint[] {
  return checkpoints
    .filter((c) => {
      if (!c.active) return false;
      if (stage === 'booking') return c.stage === 'booking';
      return c.stage === stage || c.stage === 'both';
    })
    .sort((a, b) => a.sort_order - b.sort_order);
}

export function computePhotoCompletionStatus(
  checkpoints: PhotoCheckpoint[],
  photos: InspectionPhoto[],
  stage: 'before' | 'after'
): PhotoCompletionStatus {
  const applicable = getCheckpointsForStage(checkpoints, stage);
  const required = applicable.filter((c) => c.required);
  if (applicable.length === 0) return 'complete';

  const uploadedCheckpointIds = new Set(
    photos.filter((p) => p.stage === stage).map((p) => p.checkpoint_id)
  );

  if (uploadedCheckpointIds.size === 0) return 'not_started';

  const allRequiredDone = required.every((c) => uploadedCheckpointIds.has(c.checkpoint_id));
  return allRequiredDone ? 'complete' : 'partial';
}
