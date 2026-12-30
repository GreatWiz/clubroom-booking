import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { getAuthContext } from '@/lib/auth/guards';
import { runScheduledSync } from '@/lib/bookings/service';
import { runRegistryLifecycleSync } from '@/lib/registry/service';
import { runResourceLoansSync } from '@/lib/resources/service';
import { withDistributedLock } from '@/lib/security/rate-limit';

function hasValidCronSecret(req: NextRequest): boolean {
  const secret = getConfig().CRON_SECRET;
  const auth = req.headers.get('authorization') || '';
  if (!secret || !auth.startsWith('Bearer ')) return false;
  const given = crypto.createHash('sha256').update(auth.slice(7).trim()).digest();
  const expected = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(given, expected);
}

/** Browsers send Sec-Fetch-Site; reject cross-site requests that ride on the admin cookie. */
function isSameOriginRequest(req: NextRequest): boolean {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.get('origin');
  if (origin) {
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    try {
      if (!host || new URL(origin).host !== host) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function runAllSync() {
  return withDistributedLock('cron:sync', async () => {
    const errors: string[] = [];
    let bookings = {
      scheduledInvitesIssued: 0,
      postBookingRemindersSent: 0,
      overduePhotosFlagged: 0,
      expiredNukiCleanedUp: 0,
      bookingsCompleted: 0,
    };
    let registry = {
      leaseWarningsSent: 0,
      proofsPurged: 0,
    };
    let resources = {
      nukiIssued: 0,
      nukiCleanedUp: 0,
      overdueAlertsSent: 0,
    };

    try {
      bookings = await runScheduledSync();
    } catch (err) {
      errors.push(`bookings: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      registry = await runRegistryLifecycleSync();
    } catch (err) {
      errors.push(`registry: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      resources = await runResourceLoansSync();
    } catch (err) {
      errors.push(`resources: ${err instanceof Error ? err.message : String(err)}`);
    }

    return {
      ok: errors.length === 0,
      summary: {
        ...bookings,
        ...registry,
        resourceNukiIssued: resources.nukiIssued,
        resourceNukiCleanedUp: resources.nukiCleanedUp,
        resourceOverdueAlertsSent: resources.overdueAlertsSent,
      },
      ...(errors.length > 0 ? { errors } : {}),
    };
  });
}

/** Vercel Cron: GET with `Authorization: Bearer $CRON_SECRET` only (no cookie auth on GET — SEC-14). */
export async function GET(req: NextRequest) {
  if (!hasValidCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const result = await runAllSync();
  return NextResponse.json(result, { status: result.ok ? 200 : 207 });
}

/** Manual "run sync now" from the committee console: POST + active admin + same origin, or the cron secret. */
export async function POST(req: NextRequest) {
  if (!hasValidCronSecret(req)) {
    if (!isSameOriginRequest(req)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const auth = await getAuthContext();
    if (!auth?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }
  const result = await runAllSync();
  return NextResponse.json(result, { status: result.ok ? 200 : 207 });
}
