import { NextRequest, NextResponse, after } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getConfig } from '@/lib/config';
import { getRepository } from '@/lib/sheets/repository';
import { consume, LIMITS } from '@/lib/security/rate-limit';
import { getPalGateClient } from '@/lib/access/palgate-client';
import { executePalGateSync, previewPalGateSync } from '@/lib/access/palgate-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function tooManyRequests(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { error: `יותר מדי בקשות סנכרון. נא להמתין ${retryAfterSeconds} שניות ולנסות שוב.` },
    {
      status: 429,
      headers: { ...NO_STORE, 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
    }
  );
}

const applySyncSchema = z.object({
  planToken: z.string().min(10).max(2048),
  gateId: z.string().trim().max(40).optional(),
});

/** Same-origin CSRF check for cookie-authenticated admin POST requests (mirrors cron/sync). */
function isSameOriginRequest(req: NextRequest): boolean {
  const secFetchSite = req.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }
  const origin = req.headers.get('origin');
  const host =
    req.headers.get('x-forwarded-host')?.split(',')[0].trim() || req.headers.get('host');
  if (origin) {
    if (!host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * GET /api/admin/palgate/sync
 * Admin-only, read-only PalGate Preview & Device Discovery (never mutates PalGate or Sheets).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const rl = await consume(`palgate:preview:${auth.resident.resident_id}`, LIMITS.palgatePreviewMinute);
  if (!rl.allowed) return tooManyRequests(rl.retryAfterSeconds);

  const gateId = req.nextUrl.searchParams.get('gateId') || 'all';
  const includeDevices = req.nextUrl.searchParams.get('includeDevices') !== '0';

  const cfg = getConfig();
  const repo = getRepository();
  const client = getPalGateClient(cfg);

  try {
    const preview = await previewPalGateSync({
      repo,
      client,
      actor: auth.resident,
      gateFilterId: gateId,
      includeDevices,
    });
    return NextResponse.json(preview, { status: 200, headers: NO_STORE });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'טעינת תצוגה מקדימה מול PalGate נכשלה.';
    return NextResponse.json({ error: msg }, { status: 502, headers: NO_STORE });
  }
}

/**
 * POST /api/admin/palgate/sync
 * Admin-only, explicit two-phase Apply using signed single-use planToken from GET preview.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  if (!isSameOriginRequest(req)) {
    return NextResponse.json(
      { error: 'בקשה ממקור לא מורשה נחסמה (CSRF).' },
      { status: 403, headers: NO_STORE }
    );
  }

  const rl = await consume(`palgate:sync:${auth.resident.resident_id}`, LIMITS.palgateSyncHour);
  if (!rl.allowed) return tooManyRequests(rl.retryAfterSeconds);

  const body = await req.json().catch(() => null);
  const parsed = applySyncSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'יש להריץ תצוגה מקדימה לפני אישור הסנכרון.' },
      { status: 400, headers: NO_STORE }
    );
  }

  const cfg = getConfig();
  const repo = getRepository();
  const client = getPalGateClient(cfg);

  try {
    const { deliverNotifications, ...result } = await executePalGateSync({
      repo,
      client,
      actor: auth.resident,
      planToken: parsed.data.planToken,
      gateFilterId: parsed.data.gateId || 'all',
      deferNotifications: true,
    });
    if (deliverNotifications) {
      after(async () => {
        await deliverNotifications();
      });
    }
    return NextResponse.json(result, { status: result.statusCode, headers: NO_STORE });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'שגיאה בביצוע סנכרון PalGate.';
    return NextResponse.json({ ok: false, error: msg }, { status: 502, headers: NO_STORE });
  }
}
