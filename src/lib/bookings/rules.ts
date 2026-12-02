import type {
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  PhotoCompletionStatus,
  PhotoStage,
  Resident,
} from '@/lib/types';

export interface CreateBookingCandidate {
  date: string; // YYYY-MM-DD
  start_time: string; // HH:mm
  end_time: string; // HH:mm
  guests_count: number;
  event_title: string;
  accepted_rules: boolean;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
  startIso?: string;
  endIso?: string;
}

export function timeToMinutes(hhmm: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return -1;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
  return h * 60 + m;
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
  now = new Date()
): ValidationResult {
  if (!candidate.accepted_rules) {
    return { valid: false, error: 'Please accept the club room house rules before booking.' };
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate.date)) {
    return { valid: false, error: 'Invalid date format (expected YYYY-MM-DD).' };
  }

  const startMin = timeToMinutes(candidate.start_time);
  const endMin = timeToMinutes(candidate.end_time);
  if (startMin < 0 || endMin < 0) {
    return { valid: false, error: 'Invalid start or end time.' };
  }
  if (endMin <= startMin) {
    return { valid: false, error: 'End time must be after start time.' };
  }

  const openMin = timeToMinutes(settings.open_hour);
  const closeMin = timeToMinutes(settings.close_hour);
  if (startMin < openMin || endMin > closeMin) {
    return {
      valid: false,
      error: `Club room bookings must be between ${settings.open_hour} and ${settings.close_hour}.`,
    };
  }

  const durationMin = endMin - startMin;
  if (durationMin < settings.min_duration_minutes) {
    return {
      valid: false,
      error: `Minimum booking duration is ${settings.min_duration_minutes} minutes.`,
    };
  }
  if (durationMin > settings.max_duration_minutes) {
    return {
      valid: false,
      error: `Maximum booking duration is ${settings.max_duration_minutes} minutes (${Math.round(
        settings.max_duration_minutes / 60
      )} hours).`,
    };
  }

  if (candidate.guests_count < 1 || candidate.guests_count > settings.max_guests) {
    return {
      valid: false,
      error: `Guest count must be between 1 and ${settings.max_guests}.`,
    };
  }

  const startIso = localDateTimeToUtcIso(candidate.date, candidate.start_time, settings.timezone);
  const endIso = localDateTimeToUtcIso(candidate.date, candidate.end_time, settings.timezone);
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();

  if (startMs < now.getTime() - 5 * 60_000) {
    return { valid: false, error: 'Cannot book a time slot in the past.' };
  }

  const maxAdvanceMs = settings.max_advance_days * 24 * 60 * 60 * 1000;
  if (startMs > now.getTime() + maxAdvanceMs) {
    return {
      valid: false,
      error: `Bookings can be made up to ${settings.max_advance_days} days in advance.`,
    };
  }

  // Overlap check including cleanup buffer between bookings
  const bufferBeforeMs = settings.buffer_before_minutes * 60_000;
  const bufferAfterMs = settings.buffer_after_minutes * 60_000;
  const activeStatuses = new Set(['pending', 'confirmed']);

  for (const existing of existingBookings) {
    if (!activeStatuses.has(existing.status)) continue;
    const exStart = new Date(existing.start_iso).getTime();
    const exEnd = new Date(existing.end_iso).getTime();
    // Candidate occupies [startMs - bufferBeforeMs, endMs + bufferAfterMs] vs existing [exStart, exEnd]
    const overlaps = startMs - bufferBeforeMs < exEnd && endMs + bufferAfterMs > exStart;
    if (overlaps) {
      return {
        valid: false,
        error: `This time conflicts with an existing booking (${existing.start_time}–${existing.end_time}, including ${settings.buffer_before_minutes}/${settings.buffer_after_minutes}m turnover buffer).`,
      };
    }
  }

  // Monthly apartment fair-use quota (admins can override)
  if (resident.role !== 'admin') {
    const targetMonth = candidate.date.slice(0, 7); // YYYY-MM
    const monthlyCount = existingBookings.filter(
      (b) =>
        b.apartment.toLowerCase() === resident.apartment.toLowerCase() &&
        b.date.slice(0, 7) === targetMonth &&
        (b.status === 'confirmed' || b.status === 'pending' || b.status === 'completed')
    ).length;

    if (monthlyCount >= settings.max_bookings_per_apt_month) {
      return {
        valid: false,
        error: `Apartment ${resident.apartment} has reached the limit of ${settings.max_bookings_per_apt_month} bookings for ${targetMonth}.`,
      };
    }
  }

  return { valid: true, startIso, endIso };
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
