import crypto from 'crypto';
import { getRepository } from '@/lib/sheets/repository';
import { getNukiClient } from '@/lib/nuki/client';
import type { NukiAuthPurpose } from '@/lib/nuki/pin';
import { withBookingLock } from '@/lib/bookings/lock';
import {
  computeResourceNukiWindow,
  findClubroomOverlapsForLoan,
  findResourceOverlapsForClubroomBooking,
  isLoanActive,
  validateResourceLoanCandidate,
  type ClubroomOverlapInfo,
} from '@/lib/resources/rules';
import {
  sendResourceLoanCommitteeNotification,
  sendResourceLoanConfirmationEmail,
  sendResourceLoanNukiIssuedEmail,
  sendResourceLoanOverdueEmail,
  sendResourceLoanPinRevokedDueToBookingEmail,
} from '@/lib/notifications/resources';
import type {
  Booking,
  BuildingSettings,
  FridgeKosherTag,
  NukiStatus,
  Resident,
  ResourceLoan,
  ResourceType,
} from '@/lib/types';

const JIT_PROVISION_LEAD_MS = 36 * 60 * 60 * 1000; // Issue Nuki PINs within 36h of pickup/return window
const NUKI_EXPIRED_CLEANUP_MS = 2 * 60 * 60 * 1000; // Clean up expired loan PINs 2h after window ends
const OVERDUE_ALERT_GRACE_MS = 2 * 60 * 60 * 1000; // Alert 2h after return_iso if still unreturned

function generateLoanId(date: string): string {
  const compact = date.replace(/-/g, '');
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `LN-${compact}-${suffix}`;
}

function nukiPurposeFor(resourceType: ResourceType, which: 'pickup' | 'return'): NukiAuthPurpose {
  if (resourceType === 'chairs') {
    return which === 'pickup' ? 'chairs_pickup' : 'chairs_return';
  }
  return which === 'pickup' ? 'fridge_dropoff' : 'fridge_pickup';
}

export interface CreateResourceLoanInput {
  resource_type: ResourceType;
  quantity: number;
  kosher_tag?: FridgeKosherTag;
  pickup_date: string;
  pickup_time: string;
  return_date: string;
  return_time: string;
  notes?: string;
  accepted_fridge_rules?: boolean;
  apartment?: string;
}

export interface CreateResourceLoanResult {
  loan?: ResourceLoan;
  error?: string;
  statusCode?: number;
  warnings?: string[];
  clubroomOverlaps?: ClubroomOverlapInfo[];
}

export interface ResourceCronSummary {
  nukiIssued: number;
  nukiCleanedUp: number;
  overdueAlertsSent: number;
}

async function revokeLoanWindowNuki(
  loan: ResourceLoan,
  which: 'pickup' | 'return',
  actorId: string
): Promise<{ status: NukiStatus; authId: string; code: string; failed: boolean }> {
  const authId = which === 'pickup' ? loan.nuki_pickup_auth_id : loan.nuki_return_auth_id;
  const status = which === 'pickup' ? loan.nuki_pickup_status : loan.nuki_return_status;
  const code = which === 'pickup' ? loan.nuki_pickup_code : loan.nuki_return_code;

  if (status === 'scheduled') {
    return { status: 'revoked', authId: '', code: '', failed: false };
  }
  if (status !== 'issued' || !authId) {
    return { status, authId, code, failed: false };
  }

  try {
    await getNukiClient().revokeAccess(authId);
    return { status: 'revoked', authId, code: '', failed: false };
  } catch (err) {
    const repo = getRepository();
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: actorId,
      action: 'RESOURCE_NUKI_REVOKE_FAILED',
      booking_id: loan.loan_id,
      status: 'error',
      details: `${which} auth=${authId}: ${String(err)}`,
    });
    // SEC-09: keep real status ('issued') so cron retries revocation
    return { status: 'issued', authId, code, failed: true };
  }
}

async function provisionLoanWindowNuki(params: {
  loan: ResourceLoan;
  resident: Resident;
  which: 'pickup' | 'return';
  settings: BuildingSettings;
  now: Date;
  skipIfCoveredBySameAptBooking: boolean;
}): Promise<{ authId: string; code: string; status: NukiStatus }> {
  const { loan, resident, which, settings, now, skipIfCoveredBySameAptBooking } = params;
  if (!settings.resource_nuki_access_enabled || settings.nuki_mode !== 'keypad_pin') {
    return { authId: '', code: '', status: 'not_required' };
  }
  if (skipIfCoveredBySameAptBooking) {
    return { authId: '', code: '', status: 'not_required' };
  }

  const anchorIso = which === 'pickup' ? loan.start_iso : loan.end_iso;
  const win = computeResourceNukiWindow(anchorIso, settings.resource_nuki_window_minutes);

  // JIT scheduling: only issue synchronously when within 36h of window start (avoids Nuki slot exhaustion & Vercel 10s timeouts)
  if (win.fromMs - now.getTime() > JIT_PROVISION_LEAD_MS) {
    return { authId: '', code: '', status: 'scheduled' };
  }

  const date = which === 'pickup' ? loan.pickup_date : loan.return_date;
  const time = which === 'pickup' ? loan.pickup_time : loan.return_time;
  try {
    const res = await getNukiClient().provisionAccess(
      {
        mode: 'keypad_pin',
        apartment: loan.apartment,
        residentName: resident.full_name,
        residentEmail: resident.email,
        date,
        startTime: time,
        allowedFromIso: win.fromIso,
        allowedUntilIso: win.untilIso,
        purpose: nukiPurposeFor(loan.resource_type, which),
      },
      now
    );
    return { authId: res.authId, code: res.accessCode, status: res.status };
  } catch (err) {
    const repo = getRepository();
    await repo.appendAudit({
      timestamp: now.toISOString(),
      actor_id: resident.resident_id,
      action: 'RESOURCE_NUKI_PROVISION_FAILED',
      booking_id: loan.loan_id,
      status: 'error',
      details: `${which}: ${String(err)}`,
    });
    return { authId: '', code: '', status: 'failed' };
  }
}

export async function createResourceLoanForResident(
  resident: Resident,
  input: CreateResourceLoanInput,
  now = new Date()
): Promise<CreateResourceLoanResult> {
  const repo = getRepository();
  const targetApartment = (input.apartment || resident.apartment).trim();

  const lockedResult = await withBookingLock(async () => {
    const [settings, existingLoans, existingBookings] = await Promise.all([
      repo.getSettings(),
      repo.listResourceLoans({ fresh: true }),
      repo.listBookings({ fresh: true }),
    ]);

    const validation = validateResourceLoanCandidate(
      {
        resource_type: input.resource_type,
        quantity: input.resource_type === 'fridge' ? 1 : input.quantity,
        kosher_tag: input.resource_type === 'fridge' ? input.kosher_tag : '',
        pickup_date: input.pickup_date,
        pickup_time: input.pickup_time,
        return_date: input.return_date,
        return_time: input.return_time,
        notes: input.notes,
        accepted_fridge_rules: input.accepted_fridge_rules,
        apartment: targetApartment,
        isAdmin: resident.role === 'admin',
        clubroomEnabled:
          resident.role === 'admin' ||
          resident.clubroom_enabled !== false ||
          (resident.occupancy_role === 'non_resident_owner' &&
            settings.allow_non_resident_owner_clubroom),
      },
      existingLoans,
      existingBookings,
      settings,
      now
    );

    if (!validation.valid || !validation.start_iso || !validation.end_iso) {
      return {
        error: validation.error || 'בקשה לא תקינה.',
        statusCode: 409,
        clubroomOverlaps: validation.clubroomOverlaps,
      };
    }

    const nowIso = now.toISOString();
    const loan: ResourceLoan = {
      loan_id: generateLoanId(input.pickup_date),
      resource_type: input.resource_type,
      resident_id: resident.resident_id,
      apartment: targetApartment,
      resident_name: resident.full_name,
      quantity: input.resource_type === 'fridge' ? 1 : input.quantity,
      kosher_tag: input.resource_type === 'fridge' ? input.kosher_tag ?? 'pareve' : '',
      pickup_date: input.pickup_date,
      pickup_time: input.pickup_time,
      return_date: input.return_date,
      return_time: input.return_time,
      start_iso: validation.start_iso,
      end_iso: validation.end_iso,
      status: 'confirmed',
      notes: (input.notes ?? '').trim().slice(0, 250),
      admin_notes: '',
      nuki_pickup_auth_id: '',
      nuki_pickup_code: '',
      nuki_pickup_status: 'not_required',
      nuki_return_auth_id: '',
      nuki_return_code: '',
      nuki_return_status: 'not_required',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const sameAptPickupCovered = Boolean(
      validation.clubroomOverlaps?.some((o) => o.sameApartment && o.collidesPickup)
    );
    const sameAptReturnCovered = Boolean(
      validation.clubroomOverlaps?.some((o) => o.sameApartment && o.collidesReturn)
    );

    // Provision sequentially (never Promise.all) so live Nuki PIN codes never collide
    const pickupNuki = await provisionLoanWindowNuki({
      loan,
      resident,
      which: 'pickup',
      settings,
      now,
      skipIfCoveredBySameAptBooking: sameAptPickupCovered,
    });
    const returnNuki = await provisionLoanWindowNuki({
      loan,
      resident,
      which: 'return',
      settings,
      now,
      skipIfCoveredBySameAptBooking: sameAptReturnCovered,
    });

    loan.nuki_pickup_auth_id = pickupNuki.authId;
    loan.nuki_pickup_code = pickupNuki.code;
    loan.nuki_pickup_status = pickupNuki.status;
    loan.nuki_return_auth_id = returnNuki.authId;
    loan.nuki_return_code = returnNuki.code;
    loan.nuki_return_status = returnNuki.status;

    await repo.createResourceLoan(loan);
    await repo.appendAudit({
      timestamp: nowIso,
      actor_id: resident.resident_id,
      action: 'RESOURCE_RESERVED',
      booking_id: loan.loan_id,
      status: 'ok',
      details: `type=${loan.resource_type} qty=${loan.quantity} apt=${loan.apartment} overlapClubroom=${
        (validation.clubroomOverlaps?.length ?? 0) > 0 ? 'yes' : 'no'
      } nukiPickup=${loan.nuki_pickup_status} nukiReturn=${loan.nuki_return_status}`,
    });

    return {
      loan,
      settings,
      warnings: validation.warnings ?? [],
      clubroomOverlaps: validation.clubroomOverlaps ?? [],
    };
  });

  if (lockedResult.error || !lockedResult.loan || !lockedResult.settings) {
    return {
      error: lockedResult.error,
      statusCode: lockedResult.statusCode ?? 400,
      clubroomOverlaps: lockedResult.clubroomOverlaps,
    };
  }

  // Send notifications outside the distributed lock so SMTP/Resend latency never holds the lock
  try {
    await sendResourceLoanConfirmationEmail(
      resident,
      lockedResult.loan,
      lockedResult.settings,
      lockedResult.warnings
    );
    const admins = (await repo.listResidents()).filter((r) => r.role === 'admin');
    await sendResourceLoanCommitteeNotification(
      admins,
      'שריון חדש של ציוד / מקרר',
      lockedResult.loan,
      (lockedResult.warnings ?? []).join(' '),
      lockedResult.settings
    );
  } catch {
    // Non-fatal: reservation is already persisted
  }

  return {
    loan: lockedResult.loan,
    warnings: lockedResult.warnings,
    clubroomOverlaps: lockedResult.clubroomOverlaps,
  };
}

export async function cancelResourceLoan(
  actor: Resident,
  loanId: string,
  reason = ''
): Promise<{ loan?: ResourceLoan; error?: string; statusCode?: number }> {
  const repo = getRepository();
  const res = await withBookingLock(async () => {
    const [settings, loans] = await Promise.all([
      repo.getSettings(),
      repo.listResourceLoans({ fresh: true }),
    ]);
    const loan = loans.find((l) => l.loan_id === loanId);
    if (!loan) return { error: 'הבקשה לא נמצאה.', statusCode: 404 };

    const isOwnerApt =
      actor.role === 'admin' ||
      loan.resident_id === actor.resident_id ||
      loan.apartment.trim().toLowerCase() === actor.apartment.trim().toLowerCase();
    if (!isOwnerApt) return { error: 'אין הרשאה לבטל בקשה של דירה אחרת.', statusCode: 403 };
    if (!isLoanActive(loan)) return { error: 'ניתן לבטל רק בקשה פעילה.', statusCode: 409 };

    const pRev = await revokeLoanWindowNuki(loan, 'pickup', actor.resident_id);
    const rRev = await revokeLoanWindowNuki(loan, 'return', actor.resident_id);

    const updated = await repo.updateResourceLoan(loanId, {
      status: 'cancelled',
      nuki_pickup_status: pRev.status,
      nuki_pickup_code: pRev.code,
      nuki_return_status: rRev.status,
      nuki_return_code: rRev.code,
      admin_notes: reason ? [loan.admin_notes, reason].filter(Boolean).join(' | ') : loan.admin_notes,
    });

    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: actor.resident_id,
      action: 'RESOURCE_CANCELLED',
      booking_id: loanId,
      status: pRev.failed || rRev.failed ? 'warn' : 'ok',
      details: `type=${loan.resource_type} qty=${loan.quantity} role=${actor.role}`,
    });

    return { loan: updated, settings };
  });

  if (res.loan && res.settings) {
    try {
      const admins = (await repo.listResidents()).filter((r) => r.role === 'admin');
      await sendResourceLoanCommitteeNotification(
        admins,
        'בוטלה בקשת ציוד / מקרר',
        res.loan,
        reason ? `סיבה: ${reason}` : '',
        res.settings
      );
    } catch {
      // non-fatal
    }
  }
  return { loan: res.loan, error: res.error, statusCode: res.statusCode };
}

export async function markResourceLoanReturned(
  actor: Resident,
  loanId: string,
  returnNote = ''
): Promise<{ loan?: ResourceLoan; error?: string; statusCode?: number }> {
  const repo = getRepository();
  const res = await withBookingLock(async () => {
    const [settings, loans] = await Promise.all([
      repo.getSettings(),
      repo.listResourceLoans({ fresh: true }),
    ]);
    const loan = loans.find((l) => l.loan_id === loanId);
    if (!loan) return { error: 'הבקשה לא נמצאה.', statusCode: 404 };

    const isAllowed =
      actor.role === 'admin' ||
      loan.resident_id === actor.resident_id ||
      loan.apartment.trim().toLowerCase() === actor.apartment.trim().toLowerCase();
    if (!isAllowed) return { error: 'אין הרשאה לעדכן בקשה של דירה אחרת.', statusCode: 403 };
    if (!isLoanActive(loan)) return { error: 'הבקשה כבר הוחזרה או בוטלה.', statusCode: 409 };

    // Immediately revoke any active/scheduled Nuki door access once returned
    const pRev = await revokeLoanWindowNuki(loan, 'pickup', actor.resident_id);
    const rRev = await revokeLoanWindowNuki(loan, 'return', actor.resident_id);

    const nowIso = new Date().toISOString();
    const cleanedNote = returnNote.trim().slice(0, 250);
    const updated = await repo.updateResourceLoan(loanId, {
      status: 'returned',
      returned_at: nowIso,
      returned_by: actor.resident_id,
      nuki_pickup_status: pRev.status,
      nuki_pickup_code: pRev.code,
      nuki_return_status: rRev.status,
      nuki_return_code: rRev.code,
      admin_notes: cleanedNote
        ? [loan.admin_notes, `הערת החזרה (${actor.full_name}): ${cleanedNote}`]
            .filter(Boolean)
            .join(' | ')
        : loan.admin_notes,
    });

    await repo.appendAudit({
      timestamp: nowIso,
      actor_id: actor.resident_id,
      action: 'RESOURCE_RETURNED',
      booking_id: loanId,
      status: pRev.failed || rRev.failed ? 'warn' : 'ok',
      details: `type=${loan.resource_type} qty=${loan.quantity} by=${actor.role}${cleanedNote ? ` note=${cleanedNote}` : ''}`,
    });

    return { loan: updated, settings };
  });

  if (res.loan && res.settings) {
    try {
      const admins = (await repo.listResidents()).filter((r) => r.role === 'admin');
      await sendResourceLoanCommitteeNotification(
        admins,
        res.loan.resource_type === 'fridge' ? 'המקרר סומן כפנוי' : 'כיסאות סומנו כהוחזרו',
        res.loan,
        returnNote ? `הערת החזרה: ${returnNote}` : `סומן ע״י ${actor.full_name}`,
        res.settings
      );
    } catch {
      // non-fatal
    }
  }
  return { loan: res.loan, error: res.error, statusCode: res.statusCode };
}

/**
 * Bidirectional single-door security guard (called inside the `'booking'` lock whenever
 * a Club Room booking is created/approved):
 * Immediately revokes any OTHER apartment's issued/scheduled pickup or return Nuki PIN
 * that collides with the new Club Room booking's Nuki window.
 * Returns deferred notification callbacks to run AFTER releasing the lock.
 */
export async function revokeCollidingResourcePinsForBooking(
  booking: Booking,
  settings: BuildingSettings,
  actorId: string,
  now = new Date()
): Promise<{
  revokedLoanIds: string[];
  overlappingLoansCount: number;
  notifyCallbacks: Array<() => Promise<void>>;
}> {
  const repo = getRepository();
  const loans = await repo.listResourceLoans({ fresh: true });
  const overlaps = findResourceOverlapsForClubroomBooking({
    bookingStartIso: booking.start_iso,
    bookingEndIso: booking.end_iso,
    bookingApartment: booking.apartment,
    loans,
    settings,
    now,
  });

  const revokedLoanIds: string[] = [];
  const notifyCallbacks: Array<() => Promise<void>> = [];

  for (const ov of overlaps) {
    if (ov.sameApartment) continue;
    if (!ov.collidesPickupWindow && !ov.collidesReturnWindow) continue;
    const loan = loans.find((l) => l.loan_id === ov.loan_id);
    if (!loan) continue;

    const revokedWindows: Array<'pickup' | 'return'> = [];
    const failedWindows: Array<'pickup' | 'return'> = [];
    const patch: Partial<ResourceLoan> = {};

    if (
      ov.collidesPickupWindow &&
      (loan.nuki_pickup_status === 'issued' || loan.nuki_pickup_status === 'scheduled')
    ) {
      const rev = await revokeLoanWindowNuki(loan, 'pickup', actorId);
      patch.nuki_pickup_status = rev.status;
      patch.nuki_pickup_code = rev.code;
      if (rev.failed) failedWindows.push('pickup');
      else revokedWindows.push('pickup');
    }
    if (
      ov.collidesReturnWindow &&
      (loan.nuki_return_status === 'issued' || loan.nuki_return_status === 'scheduled')
    ) {
      const rev = await revokeLoanWindowNuki(loan, 'return', actorId);
      patch.nuki_return_status = rev.status;
      patch.nuki_return_code = rev.code;
      if (rev.failed) failedWindows.push('return');
      else revokedWindows.push('return');
    }

    if (revokedWindows.length > 0 || failedWindows.length > 0) {
      const updated = await repo.updateResourceLoan(loan.loan_id, patch);
      if (revokedWindows.length > 0) {
        revokedLoanIds.push(loan.loan_id);
      }
      await repo.appendAudit({
        timestamp: now.toISOString(),
        actor_id: actorId,
        action:
          failedWindows.length > 0
            ? 'RESOURCE_NUKI_COLLISION_REVOKE_FAILED'
            : 'RESOURCE_NUKI_REVOKED_COLLISION',
        booking_id: loan.loan_id,
        status: failedWindows.length > 0 ? 'error' : 'warn',
        details: `Collided with Club Room booking ${booking.booking_id} (revoked=[${revokedWindows.join(',')}], failed=[${failedWindows.join(',')}])`,
      });
      notifyCallbacks.push(async () => {
        const [borrower, allResidents] = await Promise.all([
          repo.findResidentById(updated.resident_id),
          repo.listResidents(),
        ]);
        const admins = allResidents.filter((r) => r.role === 'admin');
        if (revokedWindows.length > 0) {
          await sendResourceLoanPinRevokedDueToBookingEmail(
            borrower,
            admins,
            updated,
            revokedWindows,
            booking.date,
            `${booking.start_time}–${booking.end_time}`,
            settings
          );
        }
        if (failedWindows.length > 0) {
          await sendResourceLoanCommitteeNotification(
            admins,
            'שגיאה בביטול קוד Nuki מתנגש לציוד — ניסיון חוזר ממתין',
            updated,
            `ביטול קוד Nuki בחלון (${failedWindows.join(', ')}) נכשל עקב תקלת תקשורת עם המנעול וייעשה ניסיון חוזר אוטומטי בסנכרון הקרוב.`,
            settings
          );
        }
      });
    }
  }

  return {
    revokedLoanIds,
    overlappingLoansCount: overlaps.filter((o) => !o.sameApartment).length,
    notifyCallbacks,
  };
}

/**
 * Suspension & offboarding cascade (called from `suspendResidentAccess`):
 * - Future uncollected loans (`start_iso > now`): cancel + revoke all Nuki PINs + release inventory.
 * - Already-started/overdue loans (`start_iso <= now`): revoke ALL Nuki door PINs immediately,
 *   but KEEP the loan open so missing physical chairs/fridge items aren't silently restored to stock!
 */
export async function handleResidentSuspendedResources(
  admin: Resident,
  residentId: string,
  reason = 'השעיית / ניתוק דייר',
  now = new Date()
): Promise<{ cancelledFutureLoans: number; unreturnedHoldLoans: number }> {
  if (admin.role !== 'admin') throw new Error('Forbidden');
  const repo = getRepository();

  const outcome = await withBookingLock(async () => {
    const nowMs = now.getTime();
    const [settings, loans] = await Promise.all([
      repo.getSettings(),
      repo.listResourceLoans({ fresh: true }),
    ]);
    const residentLoans = loans.filter((l) => l.resident_id === residentId && isLoanActive(l));

    let cancelledFutureLoans = 0;
    let unreturnedHoldLoans = 0;
    const holdLoansToNotify: ResourceLoan[] = [];

    for (const loan of residentLoans) {
      const pRev = await revokeLoanWindowNuki(loan, 'pickup', admin.resident_id);
      const rRev = await revokeLoanWindowNuki(loan, 'return', admin.resident_id);
      const startMs = Date.parse(loan.start_iso);

      if (Number.isFinite(startMs) && startMs > nowMs) {
        await repo.updateResourceLoan(loan.loan_id, {
          status: 'cancelled',
          nuki_pickup_status: pRev.status,
          nuki_pickup_code: pRev.code,
          nuki_return_status: rRev.status,
          nuki_return_code: rRev.code,
          admin_notes: [loan.admin_notes, `בוטל אוטומטית (${reason})`].filter(Boolean).join(' | '),
        });
        cancelledFutureLoans++;
      } else {
        const updated = await repo.updateResourceLoan(loan.loan_id, {
          nuki_pickup_status: pRev.status,
          nuki_pickup_code: pRev.code,
          nuki_return_status: rRev.status,
          nuki_return_code: rRev.code,
          admin_notes: [
            loan.admin_notes,
            `דייר הושעה/עזב (${reason}) — גישת Nuki בוטלה; נדרש איסוף ציוד ידני ע״י ועד הבית`,
          ]
            .filter(Boolean)
            .join(' | '),
        });
        unreturnedHoldLoans++;
        holdLoansToNotify.push(updated);
        await repo.appendAudit({
          timestamp: now.toISOString(),
          actor_id: admin.resident_id,
          action: 'RESOURCE_OFFBOARD_HOLD',
          booking_id: loan.loan_id,
          status: 'warn',
          details: `Resident ${residentId} suspended/offboarded with unreturned ${loan.resource_type} (qty=${loan.quantity}); Nuki revoked`,
        });
      }
    }

    return { cancelledFutureLoans, unreturnedHoldLoans, holdLoansToNotify, settings };
  });

  if (outcome.holdLoansToNotify.length > 0) {
    const admins = (await repo.listResidents()).filter((r) => r.role === 'admin');
    for (const updated of outcome.holdLoansToNotify) {
      try {
        await sendResourceLoanCommitteeNotification(
          admins,
          'התראת ועד: ציוד שטרם הוחזר לדייר מושעה/עוזב',
          updated,
          'גישת Nuki בוטלה מיידית. ההשאלה נותרה פתוחה למעקב איסוף ידני.',
          outcome.settings
        );
      } catch {
        // non-fatal
      }
    }
  }

  return {
    cancelledFutureLoans: outcome.cancelledFutureLoans,
    unreturnedHoldLoans: outcome.unreturnedHoldLoans,
  };
}

/**
 * Isolated cron lifecycle sync for ResourceLoans:
 * 1. JIT Nuki PIN provisioning within 36h (inside shared `'booking'` lock with fresh overlap re-check!)
 * 2. Aggressive Nuki PIN cleanup (> 2h post-window), missed-schedule settlement, AND immediate retry of
 *    failed revocations on terminal, inactive-borrower, or Club-Room-colliding active loans!
 * 3. Deduped overdue alerts (> 2h past return_iso) — only marks `overdue_alert_sent: true` if email delivered.
 */
export async function runResourceLoansSync(now = new Date()): Promise<ResourceCronSummary> {
  const repo = getRepository();
  const [settings, loans, bookings, residents] = await Promise.all([
    repo.getSettings(),
    repo.listResourceLoans({ fresh: true }),
    repo.listBookings({ fresh: true }),
    repo.listResidents({ fresh: true }),
  ]);

  const residentMap = new Map(residents.map((r) => [r.resident_id, r]));
  const admins = residents.filter((r) => r.role === 'admin');
  const nowMs = now.getTime();

  let nukiIssued = 0;
  let nukiCleanedUp = 0;
  let overdueAlertsSent = 0;

  for (const loan of loans) {
    try {
      const borrower = residentMap.get(loan.resident_id) ?? null;
      const borrowerActive = Boolean(borrower && borrower.status === 'active');
      const borrowerEligible = Boolean(
        borrower &&
          borrowerActive &&
          (borrower.role === 'admin' ||
            borrower.clubroom_enabled !== false ||
            (borrower.occupancy_role === 'non_resident_owner' &&
              settings.allow_non_resident_owner_clubroom))
      );
      const isTerminal = !isLoanActive(loan);

      // 1. Settle missed/terminal scheduled windows & JIT-provision upcoming windows within 36h
      for (const which of ['pickup', 'return'] as const) {
        const curStatus =
          which === 'pickup' ? loan.nuki_pickup_status : loan.nuki_return_status;
        if (curStatus !== 'scheduled') continue;

        const anchorIso = which === 'pickup' ? loan.start_iso : loan.end_iso;
        const win = computeResourceNukiWindow(anchorIso, settings.resource_nuki_window_minutes);

        // Close out missed or terminal scheduled windows so yearly archive never hangs on non-terminal status
        if (isTerminal || !borrowerEligible || win.untilMs < nowMs) {
          const nextStatus = win.untilMs < nowMs && !isTerminal ? 'cleaned_up' : 'revoked';
          await repo.updateResourceLoan(
            loan.loan_id,
            which === 'pickup'
              ? { nuki_pickup_status: nextStatus, nuki_pickup_code: '' }
              : { nuki_return_status: nextStatus, nuki_return_code: '' }
          );
          if (which === 'pickup') loan.nuki_pickup_status = nextStatus;
          else loan.nuki_return_status = nextStatus;
          continue;
        }

        if (
          !settings.resource_nuki_access_enabled ||
          settings.nuki_mode !== 'keypad_pin' ||
          win.fromMs - nowMs > JIT_PROVISION_LEAD_MS
        ) {
          continue;
        }

        // Acquire shared `'booking'` lock (`cron:sync -> booking` hierarchy) for fresh overlap re-check + JIT issue
        const jitResult = await withBookingLock(async () => {
          const [freshLoans, freshBookings] = await Promise.all([
            repo.listResourceLoans({ fresh: true }),
            repo.listBookings({ fresh: true }),
          ]);
          const freshLoan = freshLoans.find((l) => l.loan_id === loan.loan_id);
          if (!freshLoan || !isLoanActive(freshLoan)) return null;
          const freshStatus =
            which === 'pickup' ? freshLoan.nuki_pickup_status : freshLoan.nuki_return_status;
          if (freshStatus !== 'scheduled') return null;

          const freshOverlaps = findClubroomOverlapsForLoan({
            startIso: freshLoan.start_iso,
            endIso: freshLoan.end_iso,
            apartment: freshLoan.apartment,
            bookings: freshBookings,
            settings,
          });
          const collidesOther = freshOverlaps.some(
            (o) => !o.sameApartment && (which === 'pickup' ? o.collidesPickup : o.collidesReturn)
          );
          if (collidesOther) {
            await repo.updateResourceLoan(
              freshLoan.loan_id,
              which === 'pickup'
                ? { nuki_pickup_status: 'revoked', nuki_pickup_code: '' }
                : { nuki_return_status: 'revoked', nuki_return_code: '' }
            );
            await repo.appendAudit({
              timestamp: now.toISOString(),
              actor_id: 'SYSTEM',
              action: 'RESOURCE_NUKI_REVOKED_COLLISION',
              booking_id: freshLoan.loan_id,
              status: 'warn',
              details: `JIT skipped ${which} PIN due to Club Room booking overlap`,
            });
            return { issued: false as const };
          }

          const sameAptCovered = freshOverlaps.some(
            (o) => o.sameApartment && (which === 'pickup' ? o.collidesPickup : o.collidesReturn)
          );
          const res = await provisionLoanWindowNuki({
            loan: freshLoan,
            resident: borrower!,
            which,
            settings,
            now,
            skipIfCoveredBySameAptBooking: sameAptCovered,
          });
          const updated = await repo.updateResourceLoan(
            freshLoan.loan_id,
            which === 'pickup'
              ? {
                  nuki_pickup_auth_id: res.authId,
                  nuki_pickup_code: res.code,
                  nuki_pickup_status: res.status,
                }
              : {
                  nuki_return_auth_id: res.authId,
                  nuki_return_code: res.code,
                  nuki_return_status: res.status,
                }
          );
          if (res.status === 'issued' && res.code) {
            await repo.appendAudit({
              timestamp: now.toISOString(),
              actor_id: 'SYSTEM',
              action: 'RESOURCE_NUKI_ISSUED',
              booking_id: freshLoan.loan_id,
              status: 'ok',
              details: `JIT issued ${which} PIN`,
            });
            return { issued: true as const, updated, code: res.code };
          }
          return { issued: false as const };
        });

        if (jitResult?.issued) {
          nukiIssued++;
          await sendResourceLoanNukiIssuedEmail(
            borrower!,
            jitResult.updated,
            which,
            jitResult.code,
            settings
          );
        }
      }

      // 2. Cleanup expired Nuki PINs (> 2h post-window) OR immediately retry revocation on
      //    terminal loans, suspended/inactive borrowers, or active Club Room booking collisions!
      const overlapsForCleanup = isTerminal
        ? []
        : findClubroomOverlapsForLoan({
            startIso: loan.start_iso,
            endIso: loan.end_iso,
            apartment: loan.apartment,
            bookings,
            settings,
          });
      for (const which of ['pickup', 'return'] as const) {
        const st = which === 'pickup' ? loan.nuki_pickup_status : loan.nuki_return_status;
        const authId = which === 'pickup' ? loan.nuki_pickup_auth_id : loan.nuki_return_auth_id;
        if (st !== 'issued' || !authId) continue;

        const collidesOtherBooking = overlapsForCleanup.some(
          (o) => !o.sameApartment && (which === 'pickup' ? o.collidesPickup : o.collidesReturn)
        );
        const mustRevokeNow = isTerminal || !borrowerEligible || collidesOtherBooking;

        const anchorIso = which === 'pickup' ? loan.start_iso : loan.end_iso;
        const win = computeResourceNukiWindow(anchorIso, settings.resource_nuki_window_minutes);
        if (!mustRevokeNow && nowMs < win.untilMs + NUKI_EXPIRED_CLEANUP_MS) continue;

        try {
          await getNukiClient().revokeAccess(authId);
          await repo.updateResourceLoan(
            loan.loan_id,
            which === 'pickup'
              ? { nuki_pickup_status: mustRevokeNow ? 'revoked' : 'cleaned_up', nuki_pickup_code: '' }
              : { nuki_return_status: mustRevokeNow ? 'revoked' : 'cleaned_up', nuki_return_code: '' }
          );
          nukiCleanedUp++;
        } catch (err) {
          await repo.appendAudit({
            timestamp: now.toISOString(),
            actor_id: 'SYSTEM',
            action: 'RESOURCE_NUKI_CLEANUP_FAILED',
            booking_id: loan.loan_id,
            status: 'error',
            details: `${which} auth=${authId}: ${String(err)}`,
          });
        }
      }

      // 3. Deduped overdue alerts (> 2h past end_iso, still active)
      if (!isTerminal && !loan.overdue_alert_sent) {
        const endMs = Date.parse(loan.end_iso);
        if (Number.isFinite(endMs) && nowMs >= endMs + OVERDUE_ALERT_GRACE_MS) {
          const sent = await sendResourceLoanOverdueEmail(borrower, admins, loan, settings);
          if (sent) {
            await repo.updateResourceLoan(loan.loan_id, { overdue_alert_sent: true });
            await repo.appendAudit({
              timestamp: now.toISOString(),
              actor_id: 'SYSTEM',
              action: 'RESOURCE_OVERDUE_FLAGGED',
              booking_id: loan.loan_id,
              status: 'warn',
              details: `type=${loan.resource_type} qty=${loan.quantity} apt=${loan.apartment}`,
            });
            overdueAlertsSent++;
          }
        }
      }
    } catch (err) {
      await repo.appendAudit({
        timestamp: now.toISOString(),
        actor_id: 'SYSTEM',
        action: 'RESOURCE_SYNC_ERROR',
        booking_id: loan.loan_id,
        status: 'error',
        details: String(err),
      });
    }
  }

  return { nukiIssued, nukiCleanedUp, overdueAlertsSent };
}
