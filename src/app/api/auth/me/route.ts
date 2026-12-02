import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { getConfig } from '@/lib/config';

export async function GET() {
  const session = await getSessionFromRequest();
  const repo = getRepository();
  const settings = await repo.getSettings();

  if (!session) {
    return NextResponse.json({
      authenticated: false,
      demoMode: getConfig().DEMO_MODE,
      buildingName: settings.building_name,
    });
  }

  const resident = await repo.findResidentById(session.resident_id);
  if (!resident || resident.status !== 'active') {
    return NextResponse.json({
      authenticated: false,
      demoMode: getConfig().DEMO_MODE,
      buildingName: settings.building_name,
    });
  }

  return NextResponse.json({
    authenticated: true,
    demoMode: getConfig().DEMO_MODE,
    buildingName: settings.building_name,
    resident: {
      resident_id: resident.resident_id,
      full_name: resident.full_name,
      apartment: resident.apartment,
      email: resident.email,
      phone_e164: resident.phone_e164,
      role: resident.role,
    },
  });
}
