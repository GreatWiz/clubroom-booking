import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { withDistributedLock } from '@/lib/security/rate-limit';
import type { Apartment } from '@/lib/types';

const schema = z.object({
  apartments: z
    .array(
      z.object({
        apartment_id: z.string().trim().min(1).max(20),
        entrance: z.string().max(40).optional().default('ראשי'),
        floor: z.string().max(20).optional().default(''),
        parking_spots: z.string().max(60).optional().default(''),
        allowed_gates: z.array(z.string().max(40)).optional().default([]),
        max_parking_phones: z.coerce.number().int().min(0).max(20).optional(),
        max_parking_plates: z.coerce.number().int().min(0).max(20).optional(),
        max_intercom_phones: z.coerce.number().int().min(0).max(10).optional(),
      })
    )
    .min(1)
    .max(500),
});

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'רשימת דירות לא תקינה' },
      { status: 400 }
    );
  }

  const result = await withDistributedLock('registry', async () => {
    const repo = getRepository();
    const [settings, existing] = await Promise.all([
      repo.getSettings(),
      repo.listApartments({ fresh: true }),
    ]);
    const byId = new Map<string, Apartment>(existing.map((a) => [a.apartment_id, a]));
    const nowIso = new Date().toISOString();

    let added = 0;
    let updated = 0;
    for (const item of parsed.data.apartments) {
      const prev = byId.get(item.apartment_id);
      if (prev) {
        byId.set(item.apartment_id, {
          ...prev,
          entrance: item.entrance || prev.entrance,
          floor: item.floor || prev.floor,
          parking_spots: item.parking_spots || prev.parking_spots,
          allowed_gates: item.allowed_gates.length > 0 ? item.allowed_gates : prev.allowed_gates,
          max_parking_phones: item.max_parking_phones ?? prev.max_parking_phones,
          max_parking_plates: item.max_parking_plates ?? prev.max_parking_plates,
          max_intercom_phones: item.max_intercom_phones ?? prev.max_intercom_phones,
          updated_at: nowIso,
        });
        updated++;
      } else {
        byId.set(item.apartment_id, {
          apartment_id: item.apartment_id,
          entrance: item.entrance || 'ראשי',
          floor: item.floor || '',
          occupancy_status: 'unregistered',
          parking_spots: item.parking_spots || '',
          allowed_gates: item.allowed_gates,
          max_parking_phones: item.max_parking_phones ?? settings.default_max_parking_phones_per_spot,
          max_parking_plates: item.max_parking_plates ?? settings.default_max_parking_plates_per_spot,
          intercom_display_name: '',
          max_intercom_phones: item.max_intercom_phones ?? settings.default_max_intercom_phones,
          notes: '',
          updated_at: nowIso,
        });
        added++;
      }
    }

    const saved = await repo.saveApartments(Array.from(byId.values()));
    await repo.appendAudit({
      timestamp: nowIso,
      actor_id: auth.resident.resident_id,
      action: 'APARTMENTS_BULK_IMPORTED',
      booking_id: '',
      status: 'ok',
      details: `added=${added}, updated=${updated}, total=${saved.length}`,
    });
    return { added, updated, saved };
  });

  return NextResponse.json({
    ok: true,
    added: result.added,
    updated: result.updated,
    total: result.saved.length,
    apartments: result.saved,
  });
}
