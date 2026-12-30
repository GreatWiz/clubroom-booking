import crypto from 'crypto';
import { getRepository } from '@/lib/sheets/repository';
import { getNukiClient } from '@/lib/nuki/client';
import { getPhotoStorage } from '@/lib/storage/adapter';
import {
  computeNukiAccessWindow,
  computePhotoCompletionStatus,
  findOverlappingBooking,
  getCheckpointsForStage,
  validateBookingCandidate,
  type CreateBookingCandidate,
} from '@/lib/bookings/rules';
import {
  sendAdminAlertNotification,
  sendAdminPhotosReadyNotification,
  sendBookingCancelledNotification,
  sendBookingConfirmedNotification,
  sendBookingPendingNotification,
  sendPostBookingReminderNotification,
} from '@/lib/notifications/router';
import {
  parseAccessGates,
  type Booking,
  type InspectionPhoto,
  type PhotoStage,
  type Resident,
} from '@/lib/types';
import { getAccessHardwareAdapter } from '@/lib/access/palgate';
import { withDistributedLock } from '@/lib/security/rate-limit';
import {
  LATE_CANCELLATION_HOURS,
  buildApartmentStatsSheetRows,
  computeUsageStatsBundle,
} from '@/lib/stats/usage-stats';

/** Best-effort refresh of the persisted ApartmentStats summary tab. Never throws. */
export async function syncApartmentStats(now = new Date()): Promise<void> {
  try {
    const repo = getRepository();
    const [settings, residents, bookings, photos, auditLogs] = await Promise.all([
      repo.getSettings(),
      repo.listResidents(),
      repo.listBookings(),
      repo.listPhotos(),
      repo.listAuditLogs(200),
    ]);
    const bundle = computeUsageStatsBundle({
      bookings,
      residents,
      photos,
      auditLogs,
      settings,
      now,
    });
    await repo.saveApartmentStats(buildApartmentStatsSheetRows(bundle));
  } catch {
    // Non-fatal: live stats are still computed on demand in /api/admin/overview.
  }
}

import { withBookingLock } from '@/lib/bookings/lock';
import {
  handleResidentSuspendedResources,
  revokeCollidingResourcePinsForBooking,
} from '@/lib/resources/service';

/** Photos may be uploaded until this long after the booking ends (SEC-12). */
const PHOTO_UPLOAD_GRACE_MS = 48 * 60 * 60 * 1000;

function generateBookingId(date: string): string {
  const compact = date.replace(/-/g, '');
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `BK-${compact}-${suffix}`;
}

import { formatText, mergeTexts } from '@/lib/i18n/texts';

export async function createBookingForResident(
  resident: Resident,
  candidate: CreateBookingCandidate
): Promise<{ booking?: Booking; error?: string }> {
  const repo = getRepository();
  const lockedResult = await withBookingLock(async () => {
    const [settings, existingBookings, customTexts] = await Promise.all([
      repo.getSettings(),
      // Fresh read inside the lock: never validate against a stale per-instance cache.
      repo.listBookings({ fresh: true }),
      repo.getTexts(),
    ]);

    const validation = validateBookingCandidate(
      candidate,
      resident,
      existingBookings,
      settings,
      new Date(),
      mergeTexts(customTexts)
    );
    if (!validation.valid || !validation.startIso || !validation.endIso) {
      return { error: validation.error || 'Booking validation failed.' };
    }

    const nowIso = new Date().toISOString();
    const initialStatus = settings.require_admin_approval ? 'pending' : 'confirmed';
    const bookingId = generateBookingId(candidate.date);

    let nukiAuthId = '';
    let nukiAuthType: Booking['nuki_auth_type'] =
      settings.nuki_mode === 'disabled' ? 'none' : settings.nuki_mode;
    let nukiAccessCode = '';
    let nukiStatus: Booking['nuki_status'] =
      settings.nuki_mode === 'disabled' ? 'not_required' : 'scheduled';

    if (initialStatus === 'confirmed' && settings.nuki_mode !== 'disabled') {
      const window = computeNukiAccessWindow(validation.startIso, validation.endIso, settings);
      try {
        const provisioned = await getNukiClient().provisionAccess({
          mode: settings.nuki_mode,
          apartment: resident.apartment,
          residentName: resident.full_name,
          residentEmail: resident.email,
          date: candidate.date,
          startTime: candidate.start_time,
          allowedFromIso: window.allowedFromIso,
          allowedUntilIso: window.allowedUntilIso,
        });
        nukiAuthId = provisioned.authId;
        nukiAuthType = provisioned.authType;
        nukiAccessCode = provisioned.accessCode;
        nukiStatus = provisioned.status;
      } catch (err) {
        nukiStatus = 'failed';
        await repo.appendAudit({
          timestamp: nowIso,
          actor_id: resident.resident_id,
          action: 'NUKI_PROVISION_FAILED',
          booking_id: bookingId,
          status: 'error',
          details: String(err),
        });
      }
    }

    const booking: Booking = {
      booking_id: bookingId,
      resident_id: resident.resident_id,
      apartment: resident.apartment,
      resident_name: resident.full_name,
      date: candidate.date,
      start_time: candidate.start_time,
      end_time: validation.normalizedEndTime || candidate.end_time,
      start_iso: validation.startIso,
      end_iso: validation.endIso,
      event_title: candidate.event_title.trim().slice(0, 80),
      guests_count: candidate.guests_count,
      status: initialStatus,
      nuki_auth_id: nukiAuthId,
      nuki_auth_type: nukiAuthType,
      nuki_access_code: nukiAccessCode,
      nuki_status: nukiStatus,
      before_photos_status: 'not_started',
      after_photos_status: 'not_started',
      post_booking_reminder_sent: false,
      overdue_alert_sent: false,
      created_at: nowIso,
      updated_at: nowIso,
      admin_notes: '',
    };

    await repo.createBooking(booking);

    // Bidirectional single-door security: revoke any OTHER apartment's colliding chair/fridge Nuki PINs
    let collisionNotifyCallbacks: Array<() => Promise<void>> = [];
    if (booking.status === 'confirmed') {
      try {
        const collision = await revokeCollidingResourcePinsForBooking(
          booking,
          settings,
          resident.resident_id,
          new Date(nowIso)
        );
        collisionNotifyCallbacks = collision.notifyCallbacks;
      } catch (err) {
        await repo.appendAudit({
          timestamp: nowIso,
          actor_id: resident.resident_id,
          action: 'RESOURCE_COLLISION_CHECK_FAILED',
          booking_id: booking.booking_id,
          status: 'error',
          details: String(err),
        });
      }
    }

    await repo.appendAudit({
      timestamp: nowIso,
      actor_id: resident.resident_id,
      action: 'BOOKING_CREATED',
      booking_id: booking.booking_id,
      status: 'ok',
      details: `${booking.date} ${booking.start_time}-${booking.end_time} (${booking.status}, nuki=${booking.nuki_status}, short_notice=${validation.isShortNotice ? 'yes' : 'no'})`,
    });
    await syncApartmentStats();

    return { booking, settings, collisionNotifyCallbacks };
  });

  // Note: `createBookingForResident` wraps the inner locked result so emails run outside the lock!
  if (lockedResult.error || !lockedResult.booking || !lockedResult.settings) {
    return { error: lockedResult.error };
  }
  const { booking, settings, collisionNotifyCallbacks = [] } = lockedResult;

  for (const cb of collisionNotifyCallbacks) {
    try {
      await cb();
    } catch {
      // non-fatal
    }
  }
  if (booking.status === 'confirmed') {
    await sendBookingConfirmedNotification(resident, booking, settings);
    if (booking.nuki_status === 'failed') {
      const residents = await repo.listResidents();
      const admins = residents.filter((r) => r.role === 'admin');
      await sendAdminAlertNotification(
        admins,
        `Nuki Key Failed for ${booking.booking_id}`,
        `Booking for Apt ${booking.apartment} (${booking.date} ${booking.start_time}-${booking.end_time}) was confirmed, but Nuki key provisioning failed. Open the Admin Dashboard to retry.`,
        settings
      );
    }
  } else {
    await sendBookingPendingNotification(resident, booking, settings);
    const residents = await repo.listResidents();
    const admins = residents.filter((r) => r.role === 'admin');
    await sendAdminAlertNotification(
      admins,
      `New Approval Request: Apt ${booking.apartment} (${booking.date})`,
      `${resident.full_name} (Apt ${resident.apartment}) requested the Club Room on ${booking.date} from ${booking.start_time} to ${booking.end_time}.`,
      settings
    );
  }

  return { booking };
}

export async function approveOrRejectBooking(
  admin: Resident,
  bookingId: string,
  decision: 'approve' | 'reject',
  adminNotes = ''
): Promise<Booking> {
  if (admin.role !== 'admin') throw new Error('Forbidden');
  const repo = getRepository();

  const locked = await withBookingLock(async () => {
    const [allBookings, settings] = await Promise.all([
      repo.listBookings({ fresh: true }),
      repo.getSettings(),
    ]);
    const booking = allBookings.find((b) => b.booking_id === bookingId);
    if (!booking) throw new Error('Booking not found');
    // Only pending requests can be decided (no approving cancelled/rejected bookings — SEC-17).
    if (booking.status !== 'pending') throw new Error('Booking is not pending approval');
    const owner = await repo.findResidentById(booking.resident_id);

    if (decision === 'reject') {
      let nukiStatus = booking.nuki_status;
      if (booking.nuki_auth_id) {
        try {
          await getNukiClient().revokeAccess(booking.nuki_auth_id);
          nukiStatus = 'revoked';
        } catch (err) {
          // Keep the real status so cron cleanup retries; never claim "revoked" when it isn't (SEC-09).
          await repo.appendAudit({
            timestamp: new Date().toISOString(),
            actor_id: admin.resident_id,
            action: 'NUKI_REVOKE_FAILED',
            booking_id: bookingId,
            status: 'error',
            details: String(err),
          });
        }
      }
      const updated = await repo.updateBooking(bookingId, {
        status: 'rejected',
        nuki_status: nukiStatus,
        admin_notes: adminNotes,
      });
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: admin.resident_id,
        action: 'BOOKING_REJECTED',
        booking_id: bookingId,
        status: 'ok',
        details: adminNotes || 'Rejected by committee',
      });
      await syncApartmentStats();
      return {
        decision: 'reject' as const,
        updated,
        owner,
        settings,
        collisionNotifyCallbacks: [] as Array<() => Promise<void>>,
      };
    }

    // Approve -> re-check overlap against confirmed bookings, then provision Nuki key
    const clash = findOverlappingBooking(booking, allBookings, settings, ['confirmed']);
    if (clash) {
      throw new Error(
        `Cannot approve: overlaps confirmed booking ${clash.booking_id} (${clash.date} ${clash.start_time}-${clash.end_time})`
      );
    }
    let patch: Partial<Booking> = { status: 'confirmed', admin_notes: adminNotes };
    if (settings.nuki_mode !== 'disabled') {
      const window = computeNukiAccessWindow(booking.start_iso, booking.end_iso, settings);
      try {
        const res = await getNukiClient().provisionAccess({
          mode: settings.nuki_mode,
          apartment: booking.apartment,
          residentName: booking.resident_name,
          residentEmail: owner?.email ?? '',
          date: booking.date,
          startTime: booking.start_time,
          allowedFromIso: window.allowedFromIso,
          allowedUntilIso: window.allowedUntilIso,
        });
        patch = {
          ...patch,
          nuki_auth_id: res.authId,
          nuki_auth_type: res.authType,
          nuki_access_code: res.accessCode,
          nuki_status: res.status,
        };
      } catch (err) {
        patch = { ...patch, nuki_status: 'failed' };
        await repo.appendAudit({
          timestamp: new Date().toISOString(),
          actor_id: admin.resident_id,
          action: 'NUKI_PROVISION_FAILED',
          booking_id: bookingId,
          status: 'error',
          details: String(err),
        });
      }
    }

    const updated = await repo.updateBooking(bookingId, patch);
    let collisionNotifyCallbacks: Array<() => Promise<void>> = [];
    try {
      const collision = await revokeCollidingResourcePinsForBooking(
        updated,
        settings,
        admin.resident_id
      );
      collisionNotifyCallbacks = collision.notifyCallbacks;
    } catch (err) {
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: admin.resident_id,
        action: 'RESOURCE_COLLISION_CHECK_FAILED',
        booking_id: bookingId,
        status: 'error',
        details: String(err),
      });
    }
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: admin.resident_id,
      action: 'BOOKING_APPROVED',
      booking_id: bookingId,
      status: 'ok',
      details: `Approved (nuki=${updated.nuki_status})`,
    });
    await syncApartmentStats();
    return {
      decision: 'approve' as const,
      updated,
      owner,
      settings,
      collisionNotifyCallbacks,
    };
  });

  // Fire outbound notifications strictly AFTER releasing `'booking'` lock
  for (const cb of locked.collisionNotifyCallbacks) {
    try {
      await cb();
    } catch {
      // non-fatal
    }
  }
  if (locked.owner) {
    if (locked.decision === 'reject') {
      await sendBookingCancelledNotification(
        locked.owner,
        locked.updated,
        locked.settings,
        adminNotes || 'Request declined'
      );
    } else {
      await sendBookingConfirmedNotification(locked.owner, locked.updated, locked.settings);
    }
  }
  return locked.updated;
}

export async function cancelBooking(
  actor: Resident,
  bookingId: string
): Promise<Booking> {
  const repo = getRepository();
  const [booking, settings] = await Promise.all([
    repo.findBookingById(bookingId),
    repo.getSettings(),
  ]);
  if (!booking) throw new Error('Booking not found');
  if (actor.role !== 'admin' && booking.resident_id !== actor.resident_id) {
    throw new Error('Forbidden');
  }
  if (booking.status !== 'pending' && booking.status !== 'confirmed') {
    throw new Error('Booking cannot be cancelled in its current status');
  }

  let nukiStatus = booking.nuki_status;
  if (booking.nuki_auth_id && booking.nuki_status === 'issued') {
    try {
      await getNukiClient().revokeAccess(booking.nuki_auth_id);
      nukiStatus = 'revoked';
    } catch (err) {
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: actor.resident_id,
        action: 'NUKI_REVOKE_FAILED',
        booking_id: bookingId,
        status: 'error',
        details: String(err),
      });
    }
  }

  const cancelNow = new Date();
  const hoursBefore = Math.round(
    ((new Date(booking.start_iso).getTime() - cancelNow.getTime()) / 3_600_000) * 10
  ) / 10;
  const isLate = hoursBefore <= LATE_CANCELLATION_HOURS;

  const updated = await repo.updateBooking(bookingId, {
    status: 'cancelled',
    nuki_status: nukiStatus,
  });

  await repo.appendAudit({
    timestamp: cancelNow.toISOString(),
    actor_id: actor.resident_id,
    action: 'BOOKING_CANCELLED',
    booking_id: bookingId,
    status: 'ok',
    details: `Cancelled by ${actor.full_name} (role=${actor.role}, hours_before=${hoursBefore}, late=${isLate ? 'yes' : 'no'})`,
  });
  await syncApartmentStats(cancelNow);

  const owner = await repo.findResidentById(booking.resident_id);
  if (owner) {
    await sendBookingCancelledNotification(owner, updated, settings);
  }
  return updated;
}

export async function retryNukiKey(admin: Resident, bookingId: string): Promise<Booking> {
  if (admin.role !== 'admin') throw new Error('Forbidden');
  const repo = getRepository();
  const [booking, settings] = await Promise.all([
    repo.findBookingById(bookingId),
    repo.getSettings(),
  ]);
  if (!booking) throw new Error('Booking not found');
  if (booking.status !== 'confirmed') throw new Error('Only confirmed bookings can get a new key');
  if (new Date(booking.end_iso).getTime() < Date.now()) throw new Error('Booking has already ended');
  const owner = await repo.findResidentById(booking.resident_id);
  const window = computeNukiAccessWindow(booking.start_iso, booking.end_iso, settings);

  // Revoke the previous authorization first so a retry never leaves two valid PINs (SEC-09).
  if (booking.nuki_auth_id && booking.nuki_status === 'issued') {
    await getNukiClient().revokeAccess(booking.nuki_auth_id);
  }

  const res = await getNukiClient().provisionAccess({
    mode: settings.nuki_mode,
    apartment: booking.apartment,
    residentName: booking.resident_name,
    residentEmail: owner?.email ?? '',
    date: booking.date,
    startTime: booking.start_time,
    allowedFromIso: window.allowedFromIso,
    allowedUntilIso: window.allowedUntilIso,
  });

  const updated = await repo.updateBooking(bookingId, {
    nuki_auth_id: res.authId,
    nuki_auth_type: res.authType,
    nuki_access_code: res.accessCode,
    nuki_status: res.status,
  });

  await repo.appendAudit({
    timestamp: new Date().toISOString(),
    actor_id: admin.resident_id,
    action: 'NUKI_RETRY_OK',
    booking_id: bookingId,
    status: 'ok',
    details: `Mode=${res.authType}, status=${res.status}`,
  });

  if (owner) {
    await sendBookingConfirmedNotification(owner, updated, settings);
  }
  return updated;
}

/**
 * Revokes / queues revocation for all active or approved PalGate & Door Intercom credentials
 * belonging to a resident via the configured AccessHardwareAdapter.
 */
export async function revokeResidentAccessCredentials(
  admin: Resident,
  residentId: string,
  reason = 'השעיית / ניתוק דייר'
): Promise<number> {
  if (admin.role !== 'admin') throw new Error('Forbidden');
  const repo = getRepository();
  const [settings, creds, apartments] = await Promise.all([
    repo.getSettings(),
    repo.listAccessCredentials({ residentId }, { fresh: true }),
    repo.listApartments({ fresh: true }),
  ]);
  const hardware = getAccessHardwareAdapter();
  const gateById = new Map(parseAccessGates(settings.access_gates_json).map((g) => [g.gate_id, g]));
  const aptById = new Map(apartments.map((a) => [a.apartment_id, a]));
  const nowIso = new Date().toISOString();

  let revokedCount = 0;
  for (const cred of creds) {
    if (cred.status === 'active' || cred.status === 'approved_to_provision') {
      const revokeRes = await hardware.revokeCredential(
        cred,
        aptById.get(cred.apartment) ?? null,
        gateById.get(cred.gate_id) ?? null
      );
      await repo.upsertAccessCredential({
        ...cred,
        status: revokeRes.status,
        revoked_at: revokeRes.status === 'revoked' ? nowIso : cred.revoked_at,
        notes: `${reason} (${nowIso.slice(0, 10)})`,
      });
      revokedCount++;
    }
  }
  return revokedCount;
}

/**
 * Called when a resident is suspended/removed: cancels their upcoming bookings, revokes any
 * Nuki door PINs, and queues their PalGate/intercom credentials for revocation (SEC-08).
 * Returns the number of cancelled bookings.
 */
export async function suspendResidentAccess(
  admin: Resident,
  residentId: string,
  options?: { skipCredentials?: boolean; reason?: string }
): Promise<number> {
  if (admin.role !== 'admin') throw new Error('Forbidden');
  const repo = getRepository();
  const now = Date.now();
  const bookings = await repo.listBookings({ fresh: true });
  const upcoming = bookings.filter(
    (b) =>
      b.resident_id === residentId &&
      (b.status === 'pending' || b.status === 'confirmed') &&
      new Date(b.end_iso).getTime() > now
  );
  let cancelled = 0;
  for (const b of upcoming) {
    try {
      await cancelBooking(admin, b.booking_id);
      cancelled++;
    } catch (err) {
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: admin.resident_id,
        action: 'SUSPEND_CANCEL_FAILED',
        booking_id: b.booking_id,
        status: 'error',
        details: String(err),
      });
    }
  }
  let revokedCreds = 0;
  if (!options?.skipCredentials) {
    try {
      revokedCreds = await revokeResidentAccessCredentials(
        admin,
        residentId,
        options?.reason || 'השעיית / ניתוק דייר'
      );
    } catch (err) {
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: admin.resident_id,
        action: 'SUSPEND_CREDENTIAL_REVOKE_FAILED',
        booking_id: residentId,
        status: 'error',
        details: String(err),
      });
    }
  }
  let cancelledFutureLoans = 0;
  let unreturnedHoldLoans = 0;
  try {
    const resCascade = await handleResidentSuspendedResources(
      admin,
      residentId,
      options?.reason || 'השעיית / ניתוק דייר'
    );
    cancelledFutureLoans = resCascade.cancelledFutureLoans;
    unreturnedHoldLoans = resCascade.unreturnedHoldLoans;
  } catch (err) {
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: admin.resident_id,
      action: 'SUSPEND_RESOURCE_REVOKE_FAILED',
      booking_id: residentId,
      status: 'error',
      details: String(err),
    });
  }
  await repo.appendAudit({
    timestamp: new Date().toISOString(),
    actor_id: admin.resident_id,
    action: 'RESIDENT_ACCESS_SUSPENDED',
    booking_id: '',
    status: unreturnedHoldLoans > 0 ? 'warn' : 'ok',
    details: `${residentId}: cancelled ${cancelled} upcoming booking(s), queued ${revokedCreds} PalGate/intercom credential(s) for revocation, cancelled ${cancelledFutureLoans} future resource loan(s), flagged ${unreturnedHoldLoans} unreturned resource loan(s)`,
  });
  return cancelled;
}

export async function saveWizardPhoto(params: {
  actor: Resident;
  bookingId: string;
  checkpointId: string;
  stage: PhotoStage;
  residentNote: string;
  buffer: Buffer;
  mimeType: string;
}): Promise<{ photo: InspectionPhoto; booking: Booking }> {
  const repo = getRepository();
  const [booking, checkpoints] = await Promise.all([
    repo.findBookingById(params.bookingId),
    repo.listCheckpoints(),
  ]);
  if (!booking) throw new Error('Booking not found');
  if (params.actor.role !== 'admin' && booking.resident_id !== params.actor.resident_id) {
    throw new Error('Forbidden');
  }
  if (params.actor.role !== 'admin') {
    const uploadAllowed =
      ['pending', 'confirmed', 'completed'].includes(booking.status) &&
      Date.now() <= new Date(booking.end_iso).getTime() + PHOTO_UPLOAD_GRACE_MS;
    if (!uploadAllowed) {
      throw new Error(formatText(mergeTexts(await repo.getTexts()), 'errors.photoWindowClosed'));
    }
  }

  const stageCheckpoints = getCheckpointsForStage(checkpoints, params.stage);
  const checkpoint = stageCheckpoints.find((c) => c.checkpoint_id === params.checkpointId);
  if (!checkpoint) {
    throw new Error(`Invalid checkpoint ${params.checkpointId} for stage ${params.stage}`);
  }

  const ext = params.mimeType === 'image/png' ? 'png' : 'jpg';
  const fileName = `${params.stage}_${params.checkpointId}_${Date.now()}.${ext}`;
  const stored = await getPhotoStorage().savePhoto({
    bookingId: booking.booking_id,
    apartment: booking.apartment,
    monthFolder: booking.date.slice(0, 7),
    fileName,
    mimeType: params.mimeType,
    buffer: params.buffer,
  });

  const photo: InspectionPhoto = {
    photo_id: `PHO-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    booking_id: booking.booking_id,
    checkpoint_id: checkpoint.checkpoint_id,
    checkpoint_label: checkpoint.label,
    stage: params.stage,
    storage_file_id: stored.storageFileId,
    uploaded_by: params.actor.resident_id,
    uploaded_at: new Date().toISOString(),
    resident_note: params.residentNote.trim().slice(0, 300),
    admin_review_status: 'pending',
  };

  const { updatedBooking, stageJustCompleted, stagePhotoCount } = await withDistributedLock(
    `photo:${booking.booking_id}`,
    async () => {
      const freshBookings = await repo.listBookings({ fresh: true });
      const freshBooking = freshBookings.find((b) => b.booking_id === booking.booking_id) ?? booking;
      const prevBeforeStatus = freshBooking.before_photos_status;
      const prevAfterStatus = freshBooking.after_photos_status;
      const prevStagePhotos =
        params.stage === 'booking'
          ? (await repo.listPhotos(booking.booking_id, { fresh: true })).filter(
              (p) => p.stage === 'booking'
            )
          : [];

      await repo.upsertPhoto(photo);

      const bookingPhotos = await repo.listPhotos(booking.booking_id, { fresh: true });
      const patch: Partial<Booking> = {};
      if (params.stage === 'before') {
        patch.before_photos_status = computePhotoCompletionStatus(checkpoints, bookingPhotos, 'before');
      } else if (params.stage === 'after') {
        patch.after_photos_status = computePhotoCompletionStatus(checkpoints, bookingPhotos, 'after');
      }

      const nextBooking =
        Object.keys(patch).length > 0
          ? await repo.updateBooking(booking.booking_id, patch)
          : freshBooking;

      let bookingStageJustCompleted = false;
      if (params.stage === 'booking') {
        const requiredBookingChks = getCheckpointsForStage(checkpoints, 'booking').filter(
          (c) => c.required
        );
        const prevSet = new Set(prevStagePhotos.map((p) => p.checkpoint_id));
        const nextSet = new Set(
          bookingPhotos.filter((p) => p.stage === 'booking').map((p) => p.checkpoint_id)
        );
        bookingStageJustCompleted =
          requiredBookingChks.length > 0
            ? requiredBookingChks.every((c) => nextSet.has(c.checkpoint_id)) &&
              !requiredBookingChks.every((c) => prevSet.has(c.checkpoint_id))
            : prevStagePhotos.length === 0 && nextSet.size > 0;
      }

      const completedNow =
        (params.stage === 'before' &&
          patch.before_photos_status === 'complete' &&
          prevBeforeStatus !== 'complete') ||
        (params.stage === 'after' &&
          patch.after_photos_status === 'complete' &&
          prevAfterStatus !== 'complete') ||
        bookingStageJustCompleted;

      return {
        updatedBooking: nextBooking,
        stageJustCompleted: completedNow,
        stagePhotoCount: bookingPhotos.filter((p) => p.stage === params.stage).length,
      };
    }
  );

  await repo.appendAudit({
    timestamp: new Date().toISOString(),
    actor_id: params.actor.resident_id,
    action: 'PHOTO_UPLOADED',
    booking_id: booking.booking_id,
    status: 'ok',
    details: `${params.stage}/${checkpoint.checkpoint_id} (${photo.photo_id})`,
  });

  // Notify committee admins to review the photos once a stage reaches completion (isolated so email failure never fails photo upload)
  if (stageJustCompleted) {
    try {
      const [settings, residents] = await Promise.all([repo.getSettings(), repo.listResidents()]);
      const admins = residents.filter((r) => r.role === 'admin' && r.status === 'active');
      await sendAdminPhotosReadyNotification(
        admins,
        updatedBooking,
        params.stage,
        stagePhotoCount,
        settings
      );
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: params.actor.resident_id,
        action: 'ADMIN_NOTIFIED_PHOTOS_READY',
        booking_id: booking.booking_id,
        status: 'ok',
        details: `Notified committee to review ${params.stage} photos (${stagePhotoCount} photo(s))`,
      });
    } catch (err) {
      await repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: params.actor.resident_id,
        action: 'ADMIN_NOTIFY_PHOTOS_FAILED',
        booking_id: booking.booking_id,
        status: 'warn',
        details: String(err),
      });
    }
  }

  return { photo, booking: updatedBooking };
}

export interface CronSyncSummary {
  scheduledInvitesIssued: number;
  postBookingRemindersSent: number;
  overduePhotosFlagged: number;
  expiredNukiCleanedUp: number;
  bookingsCompleted: number;
}

export async function runScheduledSync(now = new Date()): Promise<CronSyncSummary> {
  const repo = getRepository();
  const [settings, bookings, residents] = await Promise.all([
    repo.getSettings(),
    repo.listBookings({ fresh: true }),
    repo.listResidents({ fresh: true }),
  ]);
  const admins = residents.filter((r) => r.role === 'admin');
  const residentById = new Map(residents.map((r) => [r.resident_id, r]));
  const nuki = getNukiClient();

  const summary: CronSyncSummary = {
    scheduledInvitesIssued: 0,
    postBookingRemindersSent: 0,
    overduePhotosFlagged: 0,
    expiredNukiCleanedUp: 0,
    bookingsCompleted: 0,
  };

  for (const booking of bookings) {
    const startMs = new Date(booking.start_iso).getTime();
    const endMs = new Date(booking.end_iso).getTime();
    const owner = residentById.get(booking.resident_id);

    // 1. Issue scheduled Nuki App Invites within 36h of start
    if (
      booking.status === 'confirmed' &&
      booking.nuki_status === 'scheduled' &&
      settings.nuki_mode !== 'disabled' &&
      startMs - now.getTime() <= 36 * 60 * 60 * 1000 &&
      endMs > now.getTime()
    ) {
      const window = computeNukiAccessWindow(booking.start_iso, booking.end_iso, settings);
      try {
        const res = await nuki.provisionAccess(
          {
            mode: settings.nuki_mode,
            apartment: booking.apartment,
            residentName: booking.resident_name,
            residentEmail: owner?.email ?? '',
            date: booking.date,
            startTime: booking.start_time,
            allowedFromIso: window.allowedFromIso,
            allowedUntilIso: window.allowedUntilIso,
          },
          now
        );
        const updated = await repo.updateBooking(booking.booking_id, {
          nuki_auth_id: res.authId,
          nuki_auth_type: res.authType,
          nuki_access_code: res.accessCode,
          nuki_status: res.status,
        });
        if (owner && res.status === 'issued') {
          await sendBookingConfirmedNotification(owner, updated, settings);
          summary.scheduledInvitesIssued++;
        }
      } catch (err) {
        await repo.updateBooking(booking.booking_id, { nuki_status: 'failed' });
        await repo.appendAudit({
          timestamp: now.toISOString(),
          actor_id: 'CRON',
          action: 'SCHEDULED_NUKI_FAILED',
          booking_id: booking.booking_id,
          status: 'error',
          details: String(err),
        });
      }
    }

    // 2. Post-Booking Reminder (sent at booking end + post_booking_reminder_minutes)
    const reminderTriggerMs = endMs + settings.post_booking_reminder_minutes * 60_000;
    if (
      (booking.status === 'confirmed' || booking.status === 'completed') &&
      !booking.post_booking_reminder_sent &&
      booking.after_photos_status !== 'complete' &&
      now.getTime() >= reminderTriggerMs &&
      now.getTime() <= endMs + 24 * 60 * 60 * 1000
    ) {
      if (owner) {
        await sendPostBookingReminderNotification(owner, booking, settings);
      }
      await repo.updateBooking(booking.booking_id, { post_booking_reminder_sent: true });
      await repo.appendAudit({
        timestamp: now.toISOString(),
        actor_id: 'CRON',
        action: 'POST_BOOKING_REMINDER_SENT',
        booking_id: booking.booking_id,
        status: 'ok',
        details: `Sent check-out photo wizard reminder to Apt ${booking.apartment}`,
      });
      summary.postBookingRemindersSent++;
    }

    // 3. Mark finished confirmed bookings as completed
    if (booking.status === 'confirmed' && now.getTime() > endMs + settings.buffer_after_minutes * 60_000) {
      await repo.updateBooking(booking.booking_id, { status: 'completed' });
      summary.bookingsCompleted++;
    }

    // 4. Flag overdue After photos & notify committee admins
    const overdueMs = endMs + settings.photo_overdue_minutes * 60_000;
    if (
      (booking.status === 'confirmed' || booking.status === 'completed') &&
      booking.after_photos_status !== 'complete' &&
      !booking.overdue_alert_sent &&
      now.getTime() >= overdueMs
    ) {
      await repo.updateBooking(booking.booking_id, {
        after_photos_status: 'overdue',
        overdue_alert_sent: true,
      });
      await sendAdminAlertNotification(
        admins,
        `Overdue Check-Out Photos: Apt ${booking.apartment} (${booking.date})`,
        `Resident ${booking.resident_name} (Apt ${booking.apartment}) has not completed the Check-Out Photo Wizard for booking ${booking.booking_id} (${booking.date} ${booking.start_time}-${booking.end_time}).`,
        settings
      );
      summary.overduePhotosFlagged++;
    }

    // 5. Cleanup expired Nuki authorizations >24h after booking end
    if (
      booking.nuki_auth_id &&
      booking.nuki_status === 'issued' &&
      now.getTime() > endMs + 24 * 60 * 60 * 1000
    ) {
      try {
        await nuki.revokeAccess(booking.nuki_auth_id);
        await repo.updateBooking(booking.booking_id, { nuki_status: 'cleaned_up' });
        summary.expiredNukiCleanedUp++;
      } catch (err) {
        await repo.appendAudit({
          timestamp: now.toISOString(),
          actor_id: 'CRON',
          action: 'NUKI_CLEANUP_FAILED',
          booking_id: booking.booking_id,
          status: 'error',
          details: String(err),
        });
      }
    }
  }

  await syncApartmentStats(now);
  return summary;
}
