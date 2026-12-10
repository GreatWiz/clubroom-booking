import { SignJWT, jwtVerify } from 'jose';
import { cookies, headers } from 'next/headers';
import { getConfig } from '@/lib/config';
import type { Resident, ResidentRole } from '@/lib/types';

export const SESSION_COOKIE_NAME = 'clubroom_session';
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface SessionPayload {
  resident_id: string;
  role: ResidentRole;
  apartment: string;
  full_name: string;
  email: string;
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(getConfig().AUTH_SECRET);
}

export async function signSessionToken(resident: Resident): Promise<string> {
  return new SignJWT({
    resident_id: resident.resident_id,
    role: resident.role,
    apartment: resident.apartment,
    full_name: resident.full_name,
    email: resident.email,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(getSecretKey());
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getSecretKey(), { algorithms: ['HS256'] });
    if (typeof payload.resident_id !== 'string' || typeof payload.role !== 'string') {
      return null;
    }
    return {
      resident_id: payload.resident_id,
      role: payload.role as ResidentRole,
      apartment: String(payload.apartment ?? ''),
      full_name: String(payload.full_name ?? ''),
      email: String(payload.email ?? ''),
    };
  } catch {
    return null;
  }
}

export async function getSessionFromRequest(): Promise<SessionPayload | null> {
  const hdrs = await headers();
  const authHeader = hdrs.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    const verified = await verifySessionToken(bearer);
    if (verified) return verified;
  }
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  return verifySessionToken(token);
}

export function buildSessionCookie(token: string) {
  return {
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}
