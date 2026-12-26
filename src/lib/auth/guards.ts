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

/**
 * Active resident with Club Room entitlement required (401 if unauthenticated, 403 if disabled).
 * Admins always retain access; non-resident owners are blocked unless clubroom_enabled is true
 * or building policy enables allow_non_resident_owner_clubroom.
 */
export async function requireClubroomAccess(
  unauthMessage = 'Unauthorized',
  forbiddenMessage = 'Club room access is disabled for this account'
): Promise<AuthContext | NextResponse> {
  const ctx = await getAuthContext();
  if (!ctx) return NextResponse.json({ error: unauthMessage }, { status: 401 });
  if (ctx.isAdmin) return ctx;
  const repo = getRepository();
  const enabled = ctx.resident.clubroom_enabled;
  if (enabled === false) {
    const settings = await repo.getSettings();
    if (
      !(
        ctx.resident.occupancy_role === 'non_resident_owner' &&
        settings.allow_non_resident_owner_clubroom
      )
    ) {
      return NextResponse.json({ error: forbiddenMessage }, { status: 403 });
    }
  }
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

/**
 * Resolves the caller's active membership for a target apartment (supporting multi-apartment owners
 * whose email matches multiple active Resident rows). Admins always pass with their primary record.
 */
export async function resolveApartmentMembership(
  auth: AuthContext,
  targetApartment: string
): Promise<Resident | null> {
  const apt = targetApartment.trim();
  if (auth.isAdmin) return auth.resident;
  if (auth.resident.apartment === apt) return auth.resident;
  const repo = getRepository();
  const linked = repo.findResidentsByIdentifier
    ? (await repo.findResidentsByIdentifier(auth.resident.email)).filter(
        (r) => r.status === 'active'
      )
    : [];
  return linked.find((r) => r.apartment === apt) ?? null;
}
