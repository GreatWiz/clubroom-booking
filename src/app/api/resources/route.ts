import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getAuthContext,
  isErrorResponse,
  requireClubroomAccess,
  resolveApartmentMembership,
} from '@/lib/auth/guards';
import { LIMITS, checkLimit, consume } from '@/lib/security/rate-limit';
import { serverText } from '@/lib/i18n/server-texts';
import { getRepository } from '@/lib/sheets/repository';
import { SHEET_TABS } from '@/lib/sheets/schema';
import { getBookingEndDate } from '@/lib/bookings/rules';
import {
  computePeakResourceUsage,
  isLoanActive,
  isLoanOverdue,
} from '@/lib/resources/rules';
import { createResourceLoanForResident } from '@/lib/resources/service';
import type { PublicCalendarEvent, PublicResourceLoanEvent, ResourceLoan } from '@/lib/types';

const createLoanSchema = z.object({
  resource_type: z.enum(['chairs', 'fridge']),
  quantity: z.coerce.number().int().min(1).max(200).default(1),
  kosher_tag: z.enum(['', 'pareve', 'dairy', 'meat', 'sealed_drinks']).default(''),
  pickup_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  pickup_time: z.string().regex(/^\d{2}:\d{2}$/),
  return_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  return_time: z.string().regex(/^\d{2}:\d{2}$/),
  notes: z.string().max(250).default(''),
  accepted_fridge_rules: z.boolean().optional(),
  apartment: z.string().max(20).optional(),
});

function sanitizeMyLoanForResident(
  loan: ResourceLoan,
  showLivePins: boolean,
  isAdmin: boolean
): ResourceLoan {
  const showPins = showLivePins && isLoanActive(loan);
  return {
    ...loan,
    nuki_pickup_code: showPins ? loan.nuki_pickup_code : '',
    nuki_return_code: showPins ? loan.nuki_return_code : '',
    admin_notes: isAdmin ? loan.admin_notes : '',
  };
}

export async function GET() {
  const auth = await getAuthContext();
  const viewerId = auth?.resident.resident_id;
  const viewerApt = auth?.resident.apartment.trim().toLowerCase();
  const isAdmin = Boolean(auth?.isAdmin);
  const repo = getRepository();

  await repo.prefetchTabs?.([
    SHEET_TABS.SETTINGS,
    SHEET_TABS.BOOKINGS,
    SHEET_TABS.RESOURCE_LOANS,
  ]);
  const [settings, allLoans, allBookings] = await Promise.all([
    repo.getSettings(),
    repo.listResourceLoans(),
    repo.listBookings(),
  ]);

  const callerEligible = Boolean(
    auth &&
      auth.resident.status === 'active' &&
      (isAdmin ||
        auth.resident.clubroom_enabled !== false ||
        (auth.resident.occupancy_role === 'non_resident_owner' &&
          settings.allow_non_resident_owner_clubroom))
  );

  const now = new Date();
  const nowMs = now.getTime();
  const next24hMs = nowMs + 24 * 60 * 60 * 1000;

  // Anonymized active loans feed (zero neighbor PII, zero notes, zero Nuki PINs)
  const activeLoans: PublicResourceLoanEvent[] = allLoans
    .filter((l) => isLoanActive(l))
    .map((l) => {
      const isMine = Boolean(
        viewerId &&
          (l.resident_id === viewerId ||
            (callerEligible && viewerApt && l.apartment.trim().toLowerCase() === viewerApt))
      );
      const showApt = isMine || isAdmin || settings.show_apartment_on_calendar;
      return {
        loan_id: l.loan_id,
        resource_type: l.resource_type,
        quantity: l.quantity,
        kosher_tag: l.kosher_tag,
        pickup_date: l.pickup_date,
        pickup_time: l.pickup_time,
        return_date: l.return_date,
        return_time: l.return_time,
        start_iso: l.start_iso,
        end_iso: l.end_iso,
        status: l.status,
        overdue: isLoanOverdue(l, now),
        apartment: showApt ? l.apartment : undefined,
        is_mine: isMine,
      };
    });

  // Anonymized upcoming Club Room bookings so residents see exact pickup/return collision windows
  const clubroomBusy: PublicCalendarEvent[] = allBookings
    .filter((b) => (b.status === 'confirmed' || b.status === 'pending') && Date.parse(b.end_iso) > nowMs)
    .map((b) => {
      const isMine = Boolean(viewerId && b.resident_id === viewerId);
      const showApt = isMine || isAdmin || settings.show_apartment_on_calendar;
      return {
        booking_id: b.booking_id,
        date: b.date,
        end_date: getBookingEndDate(b),
        start_time: b.start_time,
        end_time: b.end_time,
        start_iso: b.start_iso,
        end_iso: b.end_iso,
        status: b.status,
        label: isMine ? `ההזמנה שלך (דירה ${b.apartment})` : showApt ? `שמור · דירה ${b.apartment}` : 'אירוע במועדון',
        is_mine: isMine,
        apartment: showApt ? b.apartment : undefined,
      };
    });

  const myLoans =
    auth && viewerId
      ? allLoans
          .filter(
            (l) =>
              l.resident_id === viewerId ||
              (callerEligible && viewerApt && l.apartment.trim().toLowerCase() === viewerApt)
          )
          .sort((a, b) => b.start_iso.localeCompare(a.start_iso))
          .map((l) => sanitizeMyLoanForResident(l, callerEligible, isAdmin))
      : [];

  const chairsUsedNow = computePeakResourceUsage({
    resourceType: 'chairs',
    windowStartMs: nowMs,
    windowEndMs: next24hMs,
    loans: allLoans,
    bookings: allBookings,
    settings,
    now,
  });
  const fridgeUsedNow = computePeakResourceUsage({
    resourceType: 'fridge',
    windowStartMs: nowMs,
    windowEndMs: next24hMs,
    loans: allLoans,
    bookings: allBookings,
    settings,
    now,
  });

  return NextResponse.json(
    {
      settings: {
        module_resources_enabled: settings.module_resources_enabled,
        chairs_total_inventory: settings.chairs_total_inventory,
        chairs_reserved_for_clubroom: settings.chairs_reserved_for_clubroom,
        chairs_max_per_apartment: settings.chairs_max_per_apartment,
        chairs_max_loan_hours: settings.chairs_max_loan_hours,
        fridge_max_concurrent_slots: settings.fridge_max_concurrent_slots,
        fridge_max_loan_hours: settings.fridge_max_loan_hours,
        resource_nuki_access_enabled:
          settings.resource_nuki_access_enabled && settings.nuki_mode === 'keypad_pin',
        resource_nuki_window_minutes: settings.resource_nuki_window_minutes,
        resource_handover_instructions: settings.resource_handover_instructions,
        buffer_before_minutes: settings.buffer_before_minutes,
        buffer_after_minutes: settings.buffer_after_minutes,
        max_advance_days: settings.max_advance_days,
        timezone: settings.timezone,
      },
      availability: {
        chairsAvailableNow: Math.max(0, settings.chairs_total_inventory - chairsUsedNow),
        chairsTotal: settings.chairs_total_inventory,
        fridgeAvailableNow: Math.max(0, settings.fridge_max_concurrent_slots - fridgeUsedNow),
        fridgeTotal: settings.fridge_max_concurrent_slots,
      },
      activeLoans,
      clubroomBusy,
      myLoans,
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const auth = await requireClubroomAccess(
    'יש להתחבר כדי לשאול כיסאות או לשריין שימוש במקרר.',
    await serverText('errors.clubroomDisabled')
  );
  if (isErrorResponse(auth)) return auth;

  try {
    const json = await req.json();
    const parsed = createLoanSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'פרטי הבקשה אינם תקינים.' },
        { status: 400 }
      );
    }

    // Resolve apartment cleanly for multi-apartment owners (never trust arbitrary apartments)
    const membership = parsed.data.apartment
      ? await resolveApartmentMembership(auth, parsed.data.apartment)
      : auth.resident;
    if (!membership) {
      return NextResponse.json({ error: 'אין הרשאה להגיש בקשה עבור דירה זו.' }, { status: 403 });
    }
    const settings = await getRepository().getSettings();
    const memberEligible =
      auth.isAdmin ||
      membership.clubroom_enabled !== false ||
      (membership.occupancy_role === 'non_resident_owner' &&
        settings.allow_non_resident_owner_clubroom);
    if (!memberEligible) {
      return NextResponse.json(
        { error: await serverText('errors.clubroomDisabled') },
        { status: 403 }
      );
    }

    const aptRateKey = `loan:create:apt:${membership.apartment.trim().toLowerCase()}`;
    if (!auth.isAdmin) {
      const lim = await checkLimit(aptRateKey, LIMITS.loanCreateAptDay);
      if (!lim.allowed) {
        return NextResponse.json(
          { error: 'חרגת ממספר בקשות הציוד/המקרר היומי לדירה. נסה שוב מאוחר יותר.' },
          { status: 429, headers: { 'Retry-After': String(lim.retryAfterSeconds) } }
        );
      }
    }

    const result = await createResourceLoanForResident(membership, {
      ...parsed.data,
      apartment: membership.apartment,
    });

    const projectedOverlaps = (result.clubroomOverlaps ?? []).map((o) => ({
      ...o,
      apartment:
        o.sameApartment || auth.isAdmin || settings.show_apartment_on_calendar
          ? o.apartment
          : undefined,
    }));

    if (result.error || !result.loan) {
      return NextResponse.json(
        {
          error: result.error || 'לא ניתן להשלים את הבקשה.',
          clubroomOverlaps: projectedOverlaps,
        },
        { status: result.statusCode ?? 409 }
      );
    }

    if (!auth.isAdmin) {
      await consume(aptRateKey, LIMITS.loanCreateAptDay);
    }

    return NextResponse.json(
      {
        ok: true,
        loan: sanitizeMyLoanForResident(result.loan, memberEligible, auth.isAdmin),
        warnings: result.warnings ?? [],
        clubroomOverlaps: projectedOverlaps,
      },
      { status: 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'שגיאת שרת' },
      { status: 500 }
    );
  }
}
