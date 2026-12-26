import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireResident } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { SHEET_TABS } from '@/lib/sheets/schema';
import {
  countUniqueQuotaUsage,
  getApartmentQuotaLimit,
  resolveGatesForApartment,
} from '@/lib/access/quotas';
import { parseAccessGates } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireResident('יש להתחבר כדי לצפות בפרטי הדירה.');
  if (isErrorResponse(auth)) return auth;

  const repo = getRepository();
  await repo.prefetchTabs?.([
    SHEET_TABS.SETTINGS,
    SHEET_TABS.APARTMENTS,
    SHEET_TABS.RESIDENTS,
    SHEET_TABS.ACCESS_CREDENTIALS,
    SHEET_TABS.REGISTRATION_REQUESTS,
  ]);
  const [settings, apartments, allResidents, allCredentials, allRequests] = await Promise.all([
    repo.getSettings(),
    repo.listApartments(),
    repo.listResidents(),
    repo.listAccessCredentials(),
    repo.listRegistrationRequests(),
  ]);

  // Support multi-apartment owners (matching active memberships with the same email)
  const linkedMemberships = allResidents.filter(
    (r) =>
      r.status === 'active' &&
      (r.resident_id === auth.resident.resident_id ||
        (auth.resident.email && r.email.toLowerCase() === auth.resident.email.toLowerCase()))
  );

  const requestedApt = req.nextUrl.searchParams.get('apartment')?.trim();
  const activeMembership =
    (requestedApt ? linkedMemberships.find((m) => m.apartment === requestedApt) : null) ??
    auth.resident;

  const aptId = activeMembership.apartment;
  const apt = apartments.find((a) => a.apartment_id === aptId) ?? null;

  const isOwner =
    activeMembership.occupancy_role === 'owner_resident' ||
    activeMembership.occupancy_role === 'non_resident_owner' ||
    auth.isAdmin;

  // Privacy scoping: tenants see their own household, owners see owners + tenants (without private notes)
  const aptPeople = allResidents
    .filter((r) => r.apartment === aptId && r.status === 'active')
    .filter((r) => {
      if (isOwner) return true;
      return (
        r.resident_id === activeMembership.resident_id ||
        r.occupancy_role === 'tenant' ||
        r.occupancy_role === 'household_member'
      );
    })
    .map((r) => ({
      resident_id: r.resident_id,
      full_name: r.full_name,
      occupancy_role: r.occupancy_role ?? 'owner_resident',
      clubroom_enabled: r.clubroom_enabled !== false,
      lease_start_date: r.lease_start_date ?? '',
      lease_end_date: r.lease_end_date ?? '',
      email: isOwner || r.resident_id === activeMembership.resident_id ? r.email : '',
      phone_e164: isOwner || r.resident_id === activeMembership.resident_id ? r.phone_e164 : '',
    }));

  const aptCreds = allCredentials.filter(
    (c) => c.apartment === aptId && c.status !== 'revoked' && c.status !== 'rejected'
  );
  // Privacy scoping: non-owners only receive their own credential details (aggregate quotas still count full apartment).
  const visibleCreds = (
    isOwner
      ? aptCreds
      : aptCreds.filter((c) => !c.resident_id || c.resident_id === activeMembership.resident_id)
  ).map((c) => ({ ...c, notes: '' }));

  const allGates = parseAccessGates(settings.access_gates_json);
  const assignedParkingGates = resolveGatesForApartment(apt, settings, 'parking');
  const assignedIntercomGates = resolveGatesForApartment(apt, settings, 'intercom');

  const parkingPhoneUsed = countUniqueQuotaUsage({
    credentials: aptCreds,
    apartment: aptId,
    system: 'parking',
    credentialType: 'gate_phone',
  });
  const parkingPhoneLimit = getApartmentQuotaLimit(apt, settings, 'parking', 'gate_phone');

  const parkingPlateUsed = countUniqueQuotaUsage({
    credentials: aptCreds,
    apartment: aptId,
    system: 'parking',
    credentialType: 'license_plate',
  });
  const parkingPlateLimit = getApartmentQuotaLimit(apt, settings, 'parking', 'license_plate');

  const intercomPhoneUsed = countUniqueQuotaUsage({
    credentials: aptCreds,
    apartment: aptId,
    system: 'intercom',
    credentialType: 'intercom_phone',
  });
  const intercomPhoneLimit = getApartmentQuotaLimit(apt, settings, 'intercom', 'intercom_phone');

  // Minimal projection for owner verification banner (never expose proof_file_id or raw payloads)
  const pendingEndorsements = isOwner
    ? allRequests
        .filter(
          (r) =>
            r.apartment === aptId &&
            r.owner_approval_status === 'pending_owner' &&
            r.committee_status === 'pending'
        )
        .map((r) => ({
          request_id: r.request_id,
          apartment: r.apartment,
          applicant_name: r.applicant_name,
          applicant_phone: r.applicant_phone,
          lease_start: r.lease_start,
          lease_end: r.lease_end,
          created_at: r.created_at,
        }))
    : [];

  const pendingRequests = allRequests
    .filter((r) => r.apartment === aptId && r.committee_status === 'pending')
    .map((r) => ({
      request_id: r.request_id,
      request_type: r.request_type,
      applicant_name: r.applicant_name,
      claimed_role: r.claimed_role,
      lease_start: r.lease_start,
      lease_end: r.lease_end,
      owner_approval_status: r.owner_approval_status,
      committee_status: r.committee_status,
      created_at: r.created_at,
    }));

  const clubroomEnabled =
    auth.isAdmin ||
    activeMembership.clubroom_enabled !== false ||
    (activeMembership.occupancy_role === 'non_resident_owner' &&
      settings.allow_non_resident_owner_clubroom);

  const safeApartment = apt
    ? { ...apt, notes: '' }
    : {
        apartment_id: aptId,
        entrance: 'ראשי',
        floor: '',
        occupancy_status: 'owner_occupied' as const,
        parking_spots: '',
        allowed_gates: assignedParkingGates.map((g) => g.gate_id),
        max_parking_phones: parkingPhoneLimit,
        max_parking_plates: parkingPlateLimit,
        intercom_display_name: '',
        max_intercom_phones: intercomPhoneLimit,
        notes: '',
        updated_at: '',
      };

  return NextResponse.json(
    {
      activeMembership: {
        resident_id: activeMembership.resident_id,
        full_name: activeMembership.full_name,
        apartment: activeMembership.apartment,
        occupancy_role: activeMembership.occupancy_role ?? 'owner_resident',
        clubroom_enabled: clubroomEnabled,
        lease_start_date: activeMembership.lease_start_date ?? '',
        lease_end_date: activeMembership.lease_end_date ?? '',
        isOwner,
      },
      isAdmin: auth.isAdmin,
      linkedApartments: linkedMemberships.map((m) => ({
        apartment: m.apartment,
        occupancy_role: m.occupancy_role ?? 'owner_resident',
      })),
      apartment: safeApartment,
      gates: {
        all: allGates,
        parking: assignedParkingGates,
        intercom: assignedIntercomGates,
      },
      people: aptPeople,
      credentials: visibleCreds,
      quotas: {
        parkingPhones: { used: parkingPhoneUsed, limit: parkingPhoneLimit },
        parkingPlates: { used: parkingPlateUsed, limit: parkingPlateLimit },
        intercomPhones: { used: intercomPhoneUsed, limit: intercomPhoneLimit },
      },
      pendingEndorsements,
      pendingRequests,
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}
