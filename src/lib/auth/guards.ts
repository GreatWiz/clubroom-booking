import { NextResponse } from 'next/server';
import { getSessionFromRequest, type SessionPayload } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import type { Resident } from '@/lib/types';

/**
 * Authorization guards. The JWT only proves *who* the caller is; role and status are always
 * re-read from the Residents sheet (cached ~15 s), so suspending or demoting someone in the
 * committee console takes effect immediately for every API — not after the 30-day cookie
 * expires. Security review: SEC-02, SEC-08.
 */
export interface AuthContext {
  session: SessionPayload;
  resident: Resident;
  isAdmin: boolean;
}

/** Returns the caller's fresh resident record when signed in and active, else null. */
export async function getAuthContext(): Promise<AuthContext | null> {
  const session = await getSessionFromRequest();
  if (!session) return null;
  const resident = await getRepository().findResidentById(session.resident_id);
  if (!resident || resident.status !== 'active') return null;
  return { session, resident, isAdmin: resident.role === 'admin' };
}

/** Active resident required (401 otherwise). */
export async function requireResident(
  message = 'Unauthorized'
): Promise<AuthContext | NextResponse> {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: message }, { status: 401 });
  return ctx;
}

/** Active committee admin required (403 otherwise). */
export async function requireAdmin(
  message = 'Admin access required'
): Promise<AuthContext | NextResponse> {
  const ctx = await getAuthContext();
  if (!ctx || !ctx.isAdmin) return NextResponse.json({ error: message }, { status: 403 });
  return ctx;
}

export function isErrorResponse(value: AuthContext | NextResponse): value is NextResponse {
  return value instanceof NextResponse;
}
