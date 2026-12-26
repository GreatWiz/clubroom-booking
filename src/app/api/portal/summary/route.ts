import { NextResponse } from 'next/server';
import { getAuthContext } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { SHEET_TABS } from '@/lib/sheets/schema';
import { getVisiblePortalModules } from '@/lib/portal/modules';
import { countUniqueQuotaUsage, getApartmentQuotaLimit } from '@/lib/access/quotas';
import { parseAccessGates } from '@/lib/types';

function localYmd(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export async function GET() {
  const auth = await getAuthContext();
  const repo = getRepository();
  await repo.prefetchTabs?.(
    auth
      ? [
          SHEET_TABS.SETTINGS,
          SHEET_TABS.BOOKINGS,
          SHEET_TABS.ACCESS_CREDENTIALS,
          SHEET_TABS.REGISTRATION_REQUESTS,
          SHEET_TABS.APARTMENTS,
        ]
      : [SHEET_TABS.SETTINGS, SHEET_TABS.BOOKINGS]
  );
  const [settings, bookings] = await Promise.all([repo.getSettings(), repo.listBookings()]);

  const now = new Date();
  const todayStr = localYmd(now, settings.timezone || 'Asia/Jerusalem');
  const nowIso = now.toISOString();

  const todayBookingsCount = bookings.filter(
    (b) => (b.status === 'confirmed' || b.status === 'pending') && b.date === todayStr
  ).length;

  const visibleModules = getVisiblePortalModules(settings, {
    authenticated: Boolean(auth),
    isAdmin: Boolean(auth?.isAdmin),
  });

  if (!auth) {
    return NextResponse.json({
      authenticated: false,
      buildingName: settings.building_name,
      announcement: {
        text: settings.hub_announcement_text || '',
        type: settings.hub_announcement_type || 'info',
      },
      modules: visibleModules.map((m) => ({
        id: m.id,
        href: m.href,
        titleKey: m.titleKey,
        descriptionKey: m.descriptionKey,
        icon: m.icon,
        comingSoon: Boolean(m.comingSoon),
      })),
      clubroom: {
        freeToday: todayBookingsCount === 0,
        todayBookingsCount,
      },
    });
  }

  const resident = auth.resident;
  const [credentials, requests, apartments] = await Promise.all([
    repo.listAccessCredentials(),
    repo.listRegistrationRequests(),
    repo.listApartments(),
  ]);

  const myActiveBookings = bookings.filter(
    (b) =>
      b.resident_id === resident.resident_id &&
      (b.status === 'confirmed' || b.status === 'pending') &&
      b.end_iso > nowIso
  );

  const activeParkingPhones = countUniqueQuotaUsage({
    credentials,
    apartment: resident.apartment,
    system: 'parking',
    credentialType: 'gate_phone',
  });

  const apt = apartments.find((a) => a.apartment_id === resident.apartment) ?? null;
  const maxParkingPhones = getApartmentQuotaLimit(apt, settings, 'parking', 'gate_phone');

  const isOwner =
    resident.occupancy_role === 'owner_resident' ||
    resident.occupancy_role === 'non_resident_owner';

  const pendingOwnerEndorsements = isOwner
    ? requests.filter(
        (r) =>
          r.apartment === resident.apartment &&
          r.owner_approval_status === 'pending_owner' &&
          r.committee_status === 'pending'
      ).length
    : 0;

  const myPendingRequests = requests.filter(
    (r) => r.apartment === resident.apartment && r.committee_status === 'pending'
  ).length;

  const clubroomEnabled =
    auth.isAdmin ||
    resident.clubroom_enabled !== false ||
    (resident.occupancy_role === 'non_resident_owner' &&
      settings.allow_non_resident_owner_clubroom);

  const adminPendingRequests = auth.isAdmin
    ? requests.filter((r) => r.committee_status === 'pending').length
    : 0;

  const adminPendingProvisioning = auth.isAdmin
    ? credentials.filter(
        (c) => c.status === 'approved_to_provision' || c.status === 'pending_revocation'
      ).length
    : 0;

  const gatesCount = parseAccessGates(settings.access_gates_json).filter(
    (g) => g.system === 'parking' && g.active
  ).length;

  return NextResponse.json({
    authenticated: true,
    buildingName: settings.building_name,
    announcement: {
      text: settings.hub_announcement_text || '',
      type: settings.hub_announcement_type || 'info',
    },
    resident: {
      resident_id: resident.resident_id,
      full_name: resident.full_name,
      apartment: resident.apartment,
      role: resident.role,
      occupancy_role: resident.occupancy_role ?? 'owner_resident',
      clubroom_enabled: clubroomEnabled,
    },
    modules: visibleModules.map((m) => ({
      id: m.id,
      href: m.href,
      titleKey: m.titleKey,
      descriptionKey: m.descriptionKey,
      icon: m.icon,
      comingSoon: Boolean(m.comingSoon),
    })),
    clubroom: {
      freeToday: todayBookingsCount === 0,
      todayBookingsCount,
      myActiveBookingsCount: myActiveBookings.length,
      nextBookingDate: myActiveBookings[0]?.date ?? null,
    },
    apartment: {
      activeParkingPhones,
      maxParkingPhones,
      pendingOwnerEndorsements,
      myPendingRequests,
      gatesCount,
    },
    admin: auth.isAdmin
      ? {
          pendingRequests: adminPendingRequests,
          pendingProvisioning: adminPendingProvisioning,
        }
      : undefined,
  });
}
