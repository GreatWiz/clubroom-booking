import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { SHEET_TABS } from '@/lib/sheets/schema';
import { parseAccessGates, type AccessGate, type Apartment } from '@/lib/types';

export async function GET() {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const repo = getRepository();
  await repo.prefetchTabs?.([
    SHEET_TABS.SETTINGS,
    SHEET_TABS.APARTMENTS,
    SHEET_TABS.RESIDENTS,
    SHEET_TABS.REGISTRATION_REQUESTS,
    SHEET_TABS.ACCESS_CREDENTIALS,
  ]);
  const [settings, apartments, residents, requests, credentials] = await Promise.all([
    repo.getSettings(),
    repo.listApartments(),
    repo.listResidents(),
    repo.listRegistrationRequests(),
    repo.listAccessCredentials(),
  ]);

  const gates = parseAccessGates(settings.access_gates_json);
  const sortedRequests = [...requests].sort((a, b) => b.created_at.localeCompare(a.created_at));

  return NextResponse.json(
    {
      gates,
      apartments,
      residents,
      requests: sortedRequests,
      credentials,
      settings: {
        hub_announcement_text: settings.hub_announcement_text,
        hub_announcement_type: settings.hub_announcement_type,
        allow_non_resident_owner_clubroom: settings.allow_non_resident_owner_clubroom,
        default_max_intercom_phones: settings.default_max_intercom_phones,
        default_max_parking_phones_per_spot: settings.default_max_parking_phones_per_spot,
        default_max_parking_plates_per_spot: settings.default_max_parking_plates_per_spot,
        proof_retention_days: settings.proof_retention_days,
        lease_expiry_warning_days: settings.lease_expiry_warning_days,
      },
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}

const patchApartmentSchema = z.object({
  type: z.literal('apartment'),
  apartment: z.object({
    apartment_id: z.string().trim().min(1).max(20),
    entrance: z.string().max(40).default('ראשי'),
    floor: z.string().max(20).default(''),
    occupancy_status: z.enum(['owner_occupied', 'rented', 'vacant', 'unregistered']),
    parking_spots: z.string().max(60).default(''),
    allowed_gates: z.array(z.string().max(40)).default([]),
    max_parking_phones: z.coerce.number().int().min(0).max(20).default(2),
    max_parking_plates: z.coerce.number().int().min(0).max(20).default(2),
    intercom_display_name: z.string().max(60).default(''),
    max_intercom_phones: z.coerce.number().int().min(0).max(10).default(2),
    notes: z.string().max(200).default(''),
  }),
});

const patchGatesSchema = z.object({
  type: z.literal('gates'),
  gates: z.array(
    z.object({
      gate_id: z.string().trim().min(2).max(40),
      name: z.string().trim().min(2).max(80),
      system: z.enum(['parking', 'intercom']),
      palgate_device_id: z.string().max(60).optional().default(''),
      relay: z.string().max(10).optional().default('1'),
      entrance: z.string().max(40).optional().default(''),
      active: z.boolean().default(true),
    })
  ),
});

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const json = await req.json().catch(() => null);
  const repo = getRepository();

  if (json?.type === 'apartment') {
    const parsed = patchApartmentSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'נתוני דירה לא תקינים' },
        { status: 400 }
      );
    }
    const saved: Apartment = await repo.upsertApartment({
      ...parsed.data.apartment,
      updated_at: new Date().toISOString(),
    });
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: auth.resident.resident_id,
      action: 'APARTMENT_UPSERTED',
      booking_id: saved.apartment_id,
      status: 'ok',
      details: `Apt ${saved.apartment_id} (${saved.occupancy_status}, gates=${saved.allowed_gates.join(',')})`,
    });
    return NextResponse.json({ ok: true, apartment: saved });
  }

  if (json?.type === 'gates') {
    const parsed = patchGatesSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'נתוני שערים לא תקינים' },
        { status: 400 }
      );
    }
    const gates: AccessGate[] = parsed.data.gates;
    await repo.updateSettings({ access_gates_json: JSON.stringify(gates) });
    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: auth.resident.resident_id,
      action: 'ACCESS_GATES_UPDATED',
      booking_id: '',
      status: 'ok',
      details: `Configured ${gates.length} gates`,
    });
    return NextResponse.json({ ok: true, gates });
  }

  return NextResponse.json({ error: 'Unsupported patch type' }, { status: 400 });
}
