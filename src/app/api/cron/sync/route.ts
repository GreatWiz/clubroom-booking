import { NextRequest, NextResponse } from 'next/server';
import { getConfig } from '@/lib/config';
import { getSessionFromRequest } from '@/lib/auth/session';
import { runScheduledSync } from '@/lib/bookings/service';

async function isAuthorized(req: NextRequest): Promise<boolean> {
  const secret = getConfig().CRON_SECRET;
  const auth = req.headers.get('authorization');
  if (secret && auth === `Bearer ${secret}`) return true;

  const session = await getSessionFromRequest();
  return Boolean(session && session.role === 'admin');
}

export async function GET(req: NextRequest) {
  if (!(await isAuthorized(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const summary = await runScheduledSync();
  return NextResponse.json({ ok: true, summary });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
