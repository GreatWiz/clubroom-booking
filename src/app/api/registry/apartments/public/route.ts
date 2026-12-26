import { NextRequest, NextResponse } from 'next/server';
import { getRepository } from '@/lib/sheets/repository';
import { LIMITS, consume, getClientIp, hashKey } from '@/lib/security/rate-limit';

/**
 * Public apartment list for `/register`.
 * Anti-enumeration: exposes ONLY static apartment unit IDs and generic policy flags — never
 * resident names, phone numbers, or occupancy status.
 */
export async function GET(req: NextRequest) {
  const ip = getClientIp(req.headers);
  const rl = await consume(`reg:apts:${hashKey(ip)}`, LIMITS.rulesPdfIpMinute);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  const repo = getRepository();
  const [apartments, settings] = await Promise.all([repo.listApartments(), repo.getSettings()]);

  return NextResponse.json({
    buildingName: settings.building_name,
    apartments: apartments.map((a) => ({
      apartment_id: a.apartment_id,
      entrance: a.entrance,
      floor: a.floor,
    })),
    policy: {
      allowNonResidentOwnerClubroom: settings.allow_non_resident_owner_clubroom,
      requireProofForOwner: settings.require_proof_for_owner,
      requireProofForTenant: settings.require_proof_for_tenant,
      defaultMaxParkingPhones: settings.default_max_parking_phones_per_spot,
      defaultMaxIntercomPhones: settings.default_max_intercom_phones,
      proofRetentionDays: settings.proof_retention_days,
    },
  });
}
