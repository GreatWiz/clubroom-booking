import { computeNukiAccessWindow, localDateTimeToUtcIso } from '@/lib/bookings/rules';
import type {
  Booking,
  BuildingSettings,
  FridgeKosherTag,
  ResourceLoan,
  ResourceType,
} from '@/lib/types';

export interface ResourceLoanCandidate {
  resource_type: ResourceType;
  quantity: number;
  kosher_tag?: FridgeKosherTag;
  pickup_date: string; // YYYY-MM-DD
  pickup_time: string; // HH:mm
  return_date: string; // YYYY-MM-DD
  return_time: string; // HH:mm
  notes?: string;
  accepted_fridge_rules?: boolean;
  apartment: string;
  isAdmin?: boolean;
  clubroomEnabled?: boolean;
}

export interface ClubroomOverlapInfo {
  booking_id: string;
  apartment: string;
  date: string;
  start_time: string;
  end_time: string;
  start_iso: string;
  end_iso: string;
  sameApartment: boolean;
  collidesPickup: boolean;
  collidesReturn: boolean;
}

export interface ResourceOverlapInfo {
  loan_id: string;
  resource_type: ResourceType;
  apartment: string;
  quantity: number;
  kosher_tag: FridgeKosherTag;
  pickup_date: string;
  pickup_time: string;
  return_date: string;
  return_time: string;
  start_iso: string;
  end_iso: string;
  sameApartment: boolean;
  collidesPickupWindow: boolean;
  collidesReturnWindow: boolean;
}

export interface ResourceValidationResult {
  valid: boolean;
  error?: string;
  start_iso?: string;
  end_iso?: string;
  peakUsedBefore?: number;
  availableCapacity?: number;
  clubroomOverlaps?: ClubroomOverlapInfo[];
  warnings?: string[];
}

export const ACTIVE_LOAN_STATUSES = new Set<ResourceLoan['status']>(['pending', 'confirmed']);
const ACTIVE_BOOKING_STATUSES = new Set<Booking['status']>(['pending', 'confirmed']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isLoanActive(loan: ResourceLoan): boolean {
  return ACTIVE_LOAN_STATUSES.has(loan.status);
}

/** An active loan past its scheduled return time that has not been marked returned/cancelled. */
export function isLoanOverdue(loan: ResourceLoan, now = new Date()): boolean {
  if (!isLoanActive(loan)) return false;
  const endMs = Date.parse(loan.end_iso);
  return Number.isFinite(endMs) && endMs < now.getTime();
}

/** Clamps Nuki resource window length to 15..60 minutes (default 30) and returns symmetric [from, until] around anchor. */
export function computeResourceNukiWindow(
  anchorIso: string,
  windowMinutes: number
): { fromIso: string; untilIso: string; fromMs: number; untilMs: number } {
  const clamped = Math.min(60, Math.max(15, Math.round(windowMinutes || 30)));
  const halfMs = Math.floor((clamped / 2) * 60 * 1000);
  const anchorMs = Date.parse(anchorIso);
  const fromMs = anchorMs - halfMs;
  const untilMs = anchorMs + halfMs;
  return {
    fromIso: new Date(fromMs).toISOString(),
    untilIso: new Date(untilMs).toISOString(),
    fromMs,
    untilMs,
  };
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Computes exact peak usage of `resourceType` inside `[windowStartMs, windowEndMs)` using
 * an O(N log N) sweep-line algorithm (NEVER naive overlap sum!).
 *
 * Key invariants:
 * - Half-open `[start, end)`: `-delta` sorted BEFORE `+delta` at equal timestamps so adjacent loans don't double-count.
 * - Unreturned overdue loans (`end_iso < now` while still `confirmed`/`pending`) are extended to `max(endMs, nowMs)`
 *   so physically unreturned chairs/fridge items continue occupying capacity until returned!
 * - For `chairs`, any active Club Room booking overlapping `[windowStartMs, windowEndMs)` also reserves
 *   `settings.chairs_reserved_for_clubroom` during its booking window (capped to once even if overlapping bookings exist).
 */
export function computePeakResourceUsage(params: {
  resourceType: ResourceType;
  windowStartMs: number;
  windowEndMs: number;
  loans: ResourceLoan[];
  bookings?: Booking[];
  settings: BuildingSettings;
  now?: Date;
  excludeLoanId?: string;
}): number {
  const nowMs = (params.now ?? new Date()).getTime();
  const events: Array<{ time: number; delta: number }> = [];

  for (const loan of params.loans) {
    if (loan.resource_type !== params.resourceType) continue;
    if (!isLoanActive(loan)) continue;
    if (params.excludeLoanId && loan.loan_id === params.excludeLoanId) continue;

    const sMs = Date.parse(loan.start_iso);
    const rawEndMs = Date.parse(loan.end_iso);
    if (!Number.isFinite(sMs) || !Number.isFinite(rawEndMs)) continue;

    // Unreturned overdue loans physically hold chairs/fridge space across any future window until marked returned
    const effectiveEndMs = rawEndMs < nowMs ? Math.max(nowMs, params.windowEndMs) : rawEndMs;
    if (!intervalsOverlap(sMs, effectiveEndMs, params.windowStartMs, params.windowEndMs)) {
      continue;
    }

    const clippedStart = Math.max(sMs, params.windowStartMs);
    const clippedEnd = Math.min(effectiveEndMs, params.windowEndMs);
    if (clippedStart >= clippedEnd) continue;

    const qty = params.resourceType === 'fridge' ? 1 : Math.max(1, loan.quantity);
    events.push({ time: clippedStart, delta: +qty });
    events.push({ time: clippedEnd, delta: -qty });
  }

  // Reserve clubroom chairs during active Club Room bookings (merged intervals so we never double-subtract)
  if (
    params.resourceType === 'chairs' &&
    params.settings.chairs_reserved_for_clubroom > 0 &&
    params.bookings &&
    params.bookings.length > 0
  ) {
    const clubIntervals: Array<[number, number]> = [];
    for (const b of params.bookings) {
      if (!ACTIVE_BOOKING_STATUSES.has(b.status)) continue;
      const bStart = Date.parse(b.start_iso);
      const bEnd = Date.parse(b.end_iso);
      if (!Number.isFinite(bStart) || !Number.isFinite(bEnd)) continue;
      if (!intervalsOverlap(bStart, bEnd, params.windowStartMs, params.windowEndMs)) continue;
      const cs = Math.max(bStart, params.windowStartMs);
      const ce = Math.min(bEnd, params.windowEndMs);
      if (cs < ce) clubIntervals.push([cs, ce]);
    }
    clubIntervals.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const iv of clubIntervals) {
      const prev = merged[merged.length - 1];
      if (prev && iv[0] <= prev[1]) {
        prev[1] = Math.max(prev[1], iv[1]);
      } else {
        merged.push([iv[0], iv[1]]);
      }
    }
    for (const [msStart, msEnd] of merged) {
      events.push({ time: msStart, delta: +params.settings.chairs_reserved_for_clubroom });
      events.push({ time: msEnd, delta: -params.settings.chairs_reserved_for_clubroom });
    }
  }

  // Sort by timestamp ascending; at equal timestamps process removals (-delta) BEFORE additions (+delta)
  events.sort((a, b) => (a.time !== b.time ? a.time - b.time : a.delta - b.delta));

  let current = 0;
  let peak = 0;
  for (const ev of events) {
    current += ev.delta;
    if (current > peak) peak = current;
  }
  return peak;
}

/**
 * Finds active Club Room bookings overlapping a loan's full span, and flags whether
 * the loan's pickup or return Nuki access windows collide with each booking's Nuki window (+ buffers).
 */
export function findClubroomOverlapsForLoan(params: {
  startIso: string;
  endIso: string;
  apartment: string;
  bookings: Booking[];
  settings: BuildingSettings;
}): ClubroomOverlapInfo[] {
  const loanStartMs = Date.parse(params.startIso);
  const loanEndMs = Date.parse(params.endIso);
  const pickupWin = computeResourceNukiWindow(params.startIso, params.settings.resource_nuki_window_minutes);
  const returnWin = computeResourceNukiWindow(params.endIso, params.settings.resource_nuki_window_minutes);
  const aptNorm = params.apartment.trim().toLowerCase();

  const overlaps: ClubroomOverlapInfo[] = [];
  for (const b of params.bookings) {
    if (!ACTIVE_BOOKING_STATUSES.has(b.status)) continue;
    const bWin = computeNukiAccessWindow(b.start_iso, b.end_iso, params.settings);
    const bWinStart = Date.parse(bWin.allowedFromIso);
    const bWinEnd = Date.parse(bWin.allowedUntilIso);
    if (!Number.isFinite(bWinStart) || !Number.isFinite(bWinEnd)) continue;

    const collidesPickup = intervalsOverlap(pickupWin.fromMs, pickupWin.untilMs, bWinStart, bWinEnd);
    const collidesReturn = intervalsOverlap(returnWin.fromMs, returnWin.untilMs, bWinStart, bWinEnd);
    const overlapsSpan = intervalsOverlap(loanStartMs, loanEndMs, bWinStart, bWinEnd);

    if (overlapsSpan || collidesPickup || collidesReturn) {
      overlaps.push({
        booking_id: b.booking_id,
        apartment: b.apartment,
        date: b.date,
        start_time: b.start_time,
        end_time: b.end_time,
        start_iso: b.start_iso,
        end_iso: b.end_iso,
        sameApartment: b.apartment.trim().toLowerCase() === aptNorm,
        collidesPickup,
        collidesReturn,
      });
    }
  }
  return overlaps;
}

/**
 * Reverse direction: finds active chair/fridge loans overlapping a Club Room booking window
 * (used for coordination banners in `/clubroom` AND revoking colliding resource Nuki PINs on booking creation).
 */
export function findResourceOverlapsForClubroomBooking(params: {
  bookingStartIso: string;
  bookingEndIso: string;
  bookingApartment: string;
  loans: ResourceLoan[];
  settings: BuildingSettings;
  now?: Date;
}): ResourceOverlapInfo[] {
  const nowMs = (params.now ?? new Date()).getTime();
  const bWin = computeNukiAccessWindow(
    params.bookingStartIso,
    params.bookingEndIso,
    params.settings
  );
  const bWinStart = Date.parse(bWin.allowedFromIso);
  const bWinEnd = Date.parse(bWin.allowedUntilIso);
  const aptNorm = params.bookingApartment.trim().toLowerCase();

  const overlaps: ResourceOverlapInfo[] = [];
  for (const loan of params.loans) {
    if (!isLoanActive(loan)) continue;
    const lStart = Date.parse(loan.start_iso);
    const lEnd = Math.max(Date.parse(loan.end_iso), nowMs);
    if (!Number.isFinite(lStart) || !Number.isFinite(lEnd)) continue;

    const pickupWin = computeResourceNukiWindow(loan.start_iso, params.settings.resource_nuki_window_minutes);
    const returnWin = computeResourceNukiWindow(loan.end_iso, params.settings.resource_nuki_window_minutes);
    const collidesPickupWindow = intervalsOverlap(pickupWin.fromMs, pickupWin.untilMs, bWinStart, bWinEnd);
    const collidesReturnWindow = intervalsOverlap(returnWin.fromMs, returnWin.untilMs, bWinStart, bWinEnd);
    const overlapsSpan = intervalsOverlap(lStart, lEnd, bWinStart, bWinEnd);

    if (overlapsSpan || collidesPickupWindow || collidesReturnWindow) {
      overlaps.push({
        loan_id: loan.loan_id,
        resource_type: loan.resource_type,
        apartment: loan.apartment,
        quantity: loan.quantity,
        kosher_tag: loan.kosher_tag,
        pickup_date: loan.pickup_date,
        pickup_time: loan.pickup_time,
        return_date: loan.return_date,
        return_time: loan.return_time,
        start_iso: loan.start_iso,
        end_iso: loan.end_iso,
        sameApartment: loan.apartment.trim().toLowerCase() === aptNorm,
        collidesPickupWindow,
        collidesReturnWindow,
      });
    }
  }
  return overlaps;
}

/**
 * Pure validator for new chair lending or fridge use reservations (shared by server & static demo).
 */
export function validateResourceLoanCandidate(
  candidate: ResourceLoanCandidate,
  existingLoans: ResourceLoan[],
  existingBookings: Booking[],
  settings: BuildingSettings,
  now = new Date()
): ResourceValidationResult {
  if (!settings.module_resources_enabled && !candidate.isAdmin) {
    return { valid: false, error: 'מודול השאלת הכיסאות והמקרר מושבת כעת על ידי ועד הבית.' };
  }
  if (candidate.clubroomEnabled === false && !candidate.isAdmin) {
    return {
      valid: false,
      error: 'השאלת כיסאות ושימוש במקרר מיועדים לדיירים הגרים בבניין (בעל/ת נכס משכיר/ה אינו זכאי/ת).',
    };
  }
  if (candidate.resource_type !== 'chairs' && candidate.resource_type !== 'fridge') {
    return { valid: false, error: 'סוג משאב לא תקין.' };
  }
  if (!DATE_RE.test(candidate.pickup_date) || !DATE_RE.test(candidate.return_date)) {
    return { valid: false, error: 'פורמט תאריך לא תקין (YYYY-MM-DD).' };
  }
  if (!TIME_RE.test(candidate.pickup_time) || !TIME_RE.test(candidate.return_time)) {
    return { valid: false, error: 'פורמט שעה לא תקין (HH:mm).' };
  }

  // Quantity checks
  if (!Number.isInteger(candidate.quantity) || candidate.quantity < 1) {
    return { valid: false, error: 'הכמות חייבת להיות מספר שלם חיובי.' };
  }
  const totalCapacity =
    candidate.resource_type === 'chairs'
      ? Math.max(0, settings.chairs_total_inventory)
      : Math.max(0, settings.fridge_max_concurrent_slots);

  if (totalCapacity <= 0) {
    return {
      valid: false,
      error:
        candidate.resource_type === 'chairs'
          ? 'השאלת כיסאות אינה זמינה כעת (מלאי 0).'
          : 'השימוש במקרר אינו זמין כעת (מכסה 0).',
    };
  }

  if (candidate.resource_type === 'fridge') {
    if (candidate.quantity !== 1) {
      return { valid: false, error: 'ניתן לשריין מקום אחד במקרר בכל בקשה.' };
    }
    if (!candidate.kosher_tag) {
      return { valid: false, error: 'יש לבחור סוג כשרות/תכולה (פרווה, חלבי, בשרי או שתייה סגורה).' };
    }
    if (!candidate.accepted_fridge_rules) {
      return {
        valid: false,
        error: 'יש לאשר אריזה אטומה, סימון מספר דירה ופינוי המקרר בזמן.',
      };
    }
  } else {
    const maxPerApt = Math.min(settings.chairs_max_per_apartment, totalCapacity);
    if (!candidate.isAdmin && candidate.quantity > maxPerApt) {
      return {
        valid: false,
        error: `ניתן לשאול עד ${maxPerApt} כיסאות לדירה (ביקשת ${candidate.quantity}).`,
      };
    }
    if (candidate.quantity > totalCapacity) {
      return {
        valid: false,
        error: `הכמות המבוקשת (${candidate.quantity}) עולה על מלאי הכיסאות בבניין (${totalCapacity}).`,
      };
    }
  }

  // Timezone-safe UTC conversion
  const startIso = localDateTimeToUtcIso(candidate.pickup_date, candidate.pickup_time, settings.timezone);
  const endIso = localDateTimeToUtcIso(candidate.return_date, candidate.return_time, settings.timezone);
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const nowMs = now.getTime();

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { valid: false, error: 'מועד ההחזרה/הפינוי חייב להיות מאוחר ממועד האיסוף/ההפקדה.' };
  }
  if (startMs < nowMs - 5 * 60 * 1000) {
    return { valid: false, error: 'לא ניתן להזמין מועד שכבר עבר.' };
  }

  const maxHours =
    candidate.resource_type === 'chairs'
      ? Math.max(1, settings.chairs_max_loan_hours)
      : Math.max(1, settings.fridge_max_loan_hours);
  const durationHours = (endMs - startMs) / (60 * 60 * 1000);
  if (!candidate.isAdmin && durationHours > maxHours) {
    return {
      valid: false,
      error:
        candidate.resource_type === 'chairs'
          ? `משך השאלת כיסאות מוגבל לעד ${maxHours} שעות.`
          : `משך השימוש במקרר מוגבל לעד ${maxHours} שעות.`,
    };
  }

  const maxAdvanceMs = Math.max(1, settings.max_advance_days) * 24 * 60 * 60 * 1000;
  if (!candidate.isAdmin && startMs > nowMs + maxAdvanceMs) {
    return {
      valid: false,
      error: `ניתן לשריין עד ${settings.max_advance_days} ימים מראש.`,
    };
  }

  // Per-apartment concurrent active cap (1 active chair loan & 1 active fridge slot per apartment)
  const aptNorm = candidate.apartment.trim().toLowerCase();
  if (!candidate.isAdmin) {
    const activeSameType = existingLoans.filter(
      (l) =>
        l.resource_type === candidate.resource_type &&
        isLoanActive(l) &&
        l.apartment.trim().toLowerCase() === aptNorm
    );
    if (activeSameType.length >= 1) {
      return {
        valid: false,
        error:
          candidate.resource_type === 'chairs'
            ? 'לדירה שלך כבר קיימת השאלת כיסאות פעילה. יש לסמן אותה כהוחזרה (או לבטל) לפני בקשה חדשה.'
            : 'לדירה שלך כבר קיים שריון מקרר פעיל. יש לסמן פינוי (או לבטל) לפני בקשה חדשה.',
      };
    }
  }

  // Sweep-line peak inventory / slot availability check
  const peakUsedBefore = computePeakResourceUsage({
    resourceType: candidate.resource_type,
    windowStartMs: startMs,
    windowEndMs: endMs,
    loans: existingLoans,
    bookings: existingBookings,
    settings,
    now,
  });
  const availableCapacity = Math.max(0, totalCapacity - peakUsedBefore);
  if (candidate.quantity > availableCapacity) {
    return {
      valid: false,
      error:
        candidate.resource_type === 'chairs'
          ? `אין מספיק כיסאות פנויים בטווח שבחרת (זמינים ${availableCapacity} מתוך ${totalCapacity}, לאחר התחשבות בהשאלות פעילות ובאירועי מועדון).`
          : `כל ${totalCapacity} המקומות במקרר תפוסים בטווח שבחרת.`,
      peakUsedBefore,
      availableCapacity,
    };
  }

  // Bidirectional Club Room overlap & Nuki door mutual-exclusion check
  const clubroomOverlaps = findClubroomOverlapsForLoan({
    startIso,
    endIso,
    apartment: candidate.apartment,
    bookings: existingBookings,
    settings,
  });

  const otherAptCollisions = clubroomOverlaps.filter(
    (o) => !o.sameApartment && (o.collidesPickup || o.collidesReturn)
  );
  const warnings: string[] = [];

  const nukiDoorActive =
    settings.resource_nuki_access_enabled && settings.nuki_mode === 'keypad_pin';

  if (otherAptCollisions.length > 0) {
    const first = otherAptCollisions[0];
    const which =
      first.collidesPickup && first.collidesReturn
        ? 'האיסוף וההחזרה'
        : first.collidesPickup
          ? candidate.resource_type === 'fridge'
            ? 'ההפקדה במקרר'
            : 'איסוף הכיסאות'
          : candidate.resource_type === 'fridge'
            ? 'פינוי המקרר'
            : 'החזרת הכיסאות';

    if (nukiDoorActive) {
      return {
        valid: false,
        error: `שעת ${which} חופפת לאירוע פרטי במועדון הדיירים (${first.date} ${first.start_time}–${first.end_time}). לא ניתן להנפיק קוד כניסה בזמן אירוע של דייר אחר — בחרו שעה לפני או אחרי האירוע.`,
        clubroomOverlaps,
      };
    }

    warnings.push(
      `לתשומת לבך: שעת ${which} חופפת לאירוע במועדון הדיירים (${first.date} ${first.start_time}–${first.end_time}). אנא תאמו איסוף/החזרה לפני או אחרי האירוע כדי לא להפריע.`
    );
  } else if (clubroomOverlaps.some((o) => !o.sameApartment)) {
    warnings.push(
      candidate.resource_type === 'fridge'
        ? 'במהלך הטווח מתקיים אירוע במועדון הדיירים — אנא ארזו היטב וסמנו את הפריטים במספר הדירה.'
        : 'במהלך הטווח מתקיים אירוע במועדון הדיירים (מלאי הכיסאות כבר שומר כיסאות לאירוע).'
    );
  }

  return {
    valid: true,
    start_iso: startIso,
    end_iso: endIso,
    peakUsedBefore,
    availableCapacity,
    clubroomOverlaps,
    warnings,
  };
}
