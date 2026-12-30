'use client';

import type {
  AccessCredential,
  Apartment,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  FridgeKosherTag,
  InspectionPhoto,
  PhotoCheckpoint,
  PhotoStage,
  PublicCalendarEvent,
  PublicResourceLoanEvent,
  RegistrationRequest,
  Resident,
  ResourceLoan,
  ResourceType,
} from '@/lib/types';
import { DEFAULT_CHECKPOINTS, DEFAULT_SETTINGS, parseAccessGates } from '@/lib/types';
import { DEFAULT_TEXTS, mergeTexts } from '@/lib/i18n/texts';
import { getBookingEndDate, validateBookingCandidate } from '@/lib/bookings/rules';
import {
  computePeakResourceUsage,
  isLoanActive,
  isLoanOverdue,
  validateResourceLoanCandidate,
} from '@/lib/resources/rules';
import { computeUsageStatsBundle } from '@/lib/stats/usage-stats';
import { getVisiblePortalModules } from '@/lib/portal/modules';
import {
  computePalGateDrift,
  formatPalGateCsv,
  normalizeIsraeliPhone,
  parsePalGateExportText,
} from '@/lib/access/palgate';
import {
  computePalGateSyncPlan,
  type PalGateDeviceSummary,
  type PalGateRemoteUser,
} from '@/lib/access/palgate-sync';
import {
  countUniqueQuotaUsage,
  getApartmentQuotaLimit,
  resolveGatesForApartment,
} from '@/lib/access/quotas';

interface StaticDemoDb {
  settings: BuildingSettings;
  residents: Resident[];
  bookings: Booking[];
  resourceLoans?: ResourceLoan[];
  checkpoints: PhotoCheckpoint[];
  photos: InspectionPhoto[];
  photoDataUrls: Record<string, string>; // photo_id -> data:image/jpeg;base64,...
  texts?: Record<string, string>;
  rulesPdfDataUrl?: string;
  auditLogs: AuditLogEntry[];
  sessionResidentId: string | null;
  pendingOtp?: { residentId: string; code: string; token: string };
  apartments?: Apartment[];
  accessCredentials?: AccessCredential[];
  registrationRequests?: RegistrationRequest[];
  palgateDevices?: PalGateDeviceSummary[];
  palgateUsersByDevice?: Record<string, PalGateRemoteUser[]>;
}

const STORAGE_KEY = 'clubroom_static_demo_he_v9';

function buildDefaultStaticPalGateState(): {
  devices: PalGateDeviceSummary[];
  usersByDevice: Record<string, PalGateRemoteUser[]>;
} {
  return {
    devices: [
      {
        deviceId: 'PAL-DEMO-CTRL-1',
        name: 'בקר חניה ראשי + מפלס -1',
        outputs: [
          { relay: '1', name: 'שער חניה ראשי' },
          { relay: '2', name: 'שער חניה מפלס -1' },
        ],
        isAdmin: true,
      },
      {
        deviceId: 'PAL-DEMO-CTRL-2',
        name: 'בקר חניה מפלס -2',
        outputs: [{ relay: '1', name: 'שער חניה מפלס -2' }],
        isAdmin: true,
      },
    ],
    usersByDevice: {
      'PAL-DEMO-CTRL-1': [
        {
          id: '972501111111',
          firstname: 'דירה 1א',
          lastname: 'מאיה לוי (ועד)',
          admin: true,
          output1: true,
          output2: true,
          dialToOpen: true,
        },
        {
          id: '972502222222',
          firstname: 'דירה 4ב',
          lastname: 'דנה כהן',
          admin: false,
          output1: true,
          output2: true,
          dialToOpen: true,
        },
        {
          id: '972508889999',
          firstname: 'שוכר לשעבר',
          lastname: '(מספר רפאים)',
          admin: false,
          output1: true,
          output2: true,
          dialToOpen: true,
        },
      ],
      'PAL-DEMO-CTRL-2': [
        {
          id: '972501111111',
          firstname: 'דירה 1א',
          lastname: 'מאיה לוי (ועד)',
          admin: true,
          output1: true,
          output2: false,
          dialToOpen: true,
        },
        {
          id: '972503333333',
          firstname: 'דירה 7ג',
          lastname: 'עומר שפירא',
          admin: false,
          output1: true,
          output2: false,
          dialToOpen: true,
        },
        {
          id: '972526665544',
          firstname: 'דירה 7ג',
          lastname: 'גיא מזרחי (שוכר קודם)',
          admin: false,
          output1: true,
          output2: false,
          dialToOpen: true,
        },
      ],
    },
  };
}

function buildSeedDb(): StaticDemoDb {
  const today = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const tomorrow = fmt(new Date(today.getTime() + 24 * 60 * 60 * 1000));
  const nextWeek = fmt(new Date(today.getTime() + 4 * 24 * 60 * 60 * 1000));
  const tenDaysAgo = new Date(today.getTime() - 10 * 24 * 60 * 60 * 1000);
  const fiveDaysAgo = new Date(today.getTime() - 5 * 24 * 60 * 60 * 1000);
  const tenDaysAgoDate = fmt(tenDaysAgo);
  const fiveDaysAgoDate = fmt(fiveDaysAgo);
  const nowIso = today.toISOString();

  const demoGates = JSON.parse(DEFAULT_SETTINGS.access_gates_json).map(
    (g: { gate_id: string; palgate_device_id?: string; relay?: string }) => {
      if (g.gate_id === 'GATE-MAIN') return { ...g, palgate_device_id: 'PAL-DEMO-CTRL-1', relay: '1' };
      if (g.gate_id === 'GATE-L1') return { ...g, palgate_device_id: 'PAL-DEMO-CTRL-1', relay: '2' };
      if (g.gate_id === 'GATE-L2') return { ...g, palgate_device_id: 'PAL-DEMO-CTRL-2', relay: '1' };
      return g;
    }
  );
  const pg = buildDefaultStaticPalGateState();

  return {
    settings: {
      ...DEFAULT_SETTINGS,
      access_gates_json: JSON.stringify(demoGates),
      hub_announcement_text:
        'מעדכנים את רשימת הטלפונים בשערי החניה (PalGate) — נא לוודא שפרטי הדירה מעודכנים תחת ״הדירה שלי״.',
    },
    palgateDevices: pg.devices,
    palgateUsersByDevice: pg.usersByDevice,
    residents: [
      {
        resident_id: 'RES-ADMIN',
        full_name: 'מאיה לוי (ועד הבית)',
        apartment: '1א',
        email: 'admin@oakwood.house',
        phone_e164: '+972501111111',
        role: 'admin',
        status: 'active',
        preferred_channel: 'email',
        notes: 'יו"ר ועד הבית',
        occupancy_role: 'owner_resident',
        clubroom_enabled: true,
      },
      {
        resident_id: 'RES-001',
        full_name: 'דנה כהן',
        apartment: '4ב',
        email: 'dana@oakwood.house',
        phone_e164: '+972502222222',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'בעלת דירה',
        occupancy_role: 'owner_resident',
        clubroom_enabled: true,
      },
      {
        resident_id: 'RES-OWNER-7',
        full_name: 'אבי מזרחי',
        apartment: '7ג',
        email: 'avi.owner@oakwood.house',
        phone_e164: '+972527770001',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'בעל דירה משכיר',
        occupancy_role: 'non_resident_owner',
        clubroom_enabled: false,
      },
      {
        resident_id: 'RES-002',
        full_name: 'עומר שפירא',
        apartment: '7ג',
        email: 'omer@oakwood.house',
        phone_e164: '+972503333333',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'שוכר',
        occupancy_role: 'tenant',
        clubroom_enabled: true,
        lease_start_date: '2026-01-01',
        lease_end_date: '2027-01-31',
      },
      {
        resident_id: 'RES-003',
        full_name: 'נועה ברק',
        apartment: '9ד',
        email: 'noa@oakwood.house',
        phone_e164: '+972504444444',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'בעלת דירה',
        occupancy_role: 'owner_resident',
        clubroom_enabled: true,
      },
    ],
    bookings: [
      {
        booking_id: `BK-${tomorrow.replace(/-/g, '')}-DEMO1`,
        resident_id: 'RES-001',
        apartment: '4ב',
        resident_name: 'דנה כהן',
        date: tomorrow,
        start_time: '18:00',
        end_time: '21:00',
        start_iso: `${tomorrow}T16:00:00.000Z`,
        end_iso: `${tomorrow}T19:00:00.000Z`,
        event_title: 'ארוחת יום הולדת משפחתית',
        guests_count: 14,
        status: 'confirmed',
        nuki_auth_id: 'demo-auth-1',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '482917',
        nuki_status: 'issued',
        before_photos_status: 'not_started',
        after_photos_status: 'not_started',
        post_booking_reminder_sent: false,
        overdue_alert_sent: false,
        created_at: fiveDaysAgo.toISOString(),
        updated_at: fiveDaysAgo.toISOString(),
        admin_notes: '',
      },
      {
        booking_id: `BK-${nextWeek.replace(/-/g, '')}-DEMO2`,
        resident_id: 'RES-002',
        apartment: '7ג',
        resident_name: 'עומר שפירא',
        date: nextWeek,
        start_time: '16:00',
        end_time: '19:30',
        start_iso: `${nextWeek}T14:00:00.000Z`,
        end_iso: `${nextWeek}T17:30:00.000Z`,
        event_title: 'מפגש ילדים ומשחקי קופסה',
        guests_count: 10,
        status: 'confirmed',
        nuki_auth_id: 'demo-auth-2',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '739154',
        nuki_status: 'issued',
        before_photos_status: 'not_started',
        after_photos_status: 'not_started',
        post_booking_reminder_sent: false,
        overdue_alert_sent: false,
        created_at: nowIso,
        updated_at: nowIso,
        admin_notes: '',
      },
      {
        booking_id: `BK-${tenDaysAgoDate.replace(/-/g, '')}-HIST1`,
        resident_id: 'RES-001',
        apartment: '4ב',
        resident_name: 'דנה כהן',
        date: tenDaysAgoDate,
        start_time: '17:00',
        end_time: '20:00',
        start_iso: `${tenDaysAgoDate}T15:00:00.000Z`,
        end_iso: `${tenDaysAgoDate}T18:00:00.000Z`,
        event_title: 'ערב סרט משפחתי',
        guests_count: 12,
        status: 'completed',
        nuki_auth_id: '',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '',
        nuki_status: 'cleaned_up',
        before_photos_status: 'complete',
        after_photos_status: 'complete',
        post_booking_reminder_sent: true,
        overdue_alert_sent: false,
        created_at: new Date(tenDaysAgo.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(),
        updated_at: tenDaysAgo.toISOString(),
        admin_notes: '',
      },
      {
        booking_id: `BK-${fiveDaysAgoDate.replace(/-/g, '')}-HIST2`,
        resident_id: 'RES-002',
        apartment: '7ג',
        resident_name: 'עומר שפירא',
        date: fiveDaysAgoDate,
        start_time: '19:00',
        end_time: '22:00',
        start_iso: `${fiveDaysAgoDate}T17:00:00.000Z`,
        end_iso: `${fiveDaysAgoDate}T20:00:00.000Z`,
        event_title: 'אירוע משפחתי',
        guests_count: 18,
        status: 'cancelled',
        nuki_auth_id: '',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '',
        nuki_status: 'revoked',
        before_photos_status: 'not_started',
        after_photos_status: 'not_started',
        post_booking_reminder_sent: false,
        overdue_alert_sent: false,
        created_at: tenDaysAgo.toISOString(),
        updated_at: new Date(new Date(`${fiveDaysAgoDate}T17:00:00.000Z`).getTime() - 6 * 60 * 60 * 1000).toISOString(),
        admin_notes: '',
      },
    ],
    checkpoints: [...DEFAULT_CHECKPOINTS],
    photos: [],
    photoDataUrls: {},
    auditLogs: [
      {
        timestamp: nowIso,
        actor_id: 'SYSTEM',
        action: 'STATIC_DEMO_INIT',
        booking_id: '',
        status: 'ok',
        details: 'אתחול תצוגת דמו מקומית בדפדפן',
      },
    ],
    apartments: [
      {
        apartment_id: '1א',
        entrance: 'ראשי',
        floor: '1',
        occupancy_status: 'owner_occupied',
        parking_spots: 'P-1',
        allowed_gates: ['GATE-MAIN', 'GATE-L1'],
        max_parking_phones: 2,
        max_parking_plates: 2,
        intercom_display_name: 'לוי (ועד)',
        max_intercom_phones: 2,
        notes: '',
        updated_at: nowIso,
      },
      {
        apartment_id: '4ב',
        entrance: 'ראשי',
        floor: '2',
        occupancy_status: 'owner_occupied',
        parking_spots: 'P-14',
        allowed_gates: ['GATE-MAIN', 'GATE-L1'],
        max_parking_phones: 2,
        max_parking_plates: 2,
        intercom_display_name: 'משפחת כהן',
        max_intercom_phones: 2,
        notes: '',
        updated_at: nowIso,
      },
      {
        apartment_id: '7ג',
        entrance: 'ראשי',
        floor: '3',
        occupancy_status: 'rented',
        parking_spots: 'P-21',
        allowed_gates: ['GATE-MAIN', 'GATE-L2'],
        max_parking_phones: 2,
        max_parking_plates: 2,
        intercom_display_name: 'שפירא',
        max_intercom_phones: 2,
        notes: '',
        updated_at: nowIso,
      },
      {
        apartment_id: '9ד',
        entrance: 'ראשי',
        floor: '4',
        occupancy_status: 'owner_occupied',
        parking_spots: 'P-24',
        allowed_gates: ['GATE-MAIN', 'GATE-L2'],
        max_parking_phones: 2,
        max_parking_plates: 2,
        intercom_display_name: 'ברק',
        max_intercom_phones: 2,
        notes: '',
        updated_at: nowIso,
      },
      {
        apartment_id: '12',
        entrance: 'ראשי',
        floor: '5',
        occupancy_status: 'unregistered',
        parking_spots: 'P-28',
        allowed_gates: ['GATE-MAIN', 'GATE-L1'],
        max_parking_phones: 2,
        max_parking_plates: 2,
        intercom_display_name: '',
        max_intercom_phones: 2,
        notes: '',
        updated_at: nowIso,
      },
    ],
    accessCredentials: [
      {
        credential_id: 'ACC-DEMO-1',
        apartment: '4ב',
        resident_id: 'RES-001',
        system: 'parking',
        gate_id: 'GATE-MAIN',
        credential_type: 'gate_phone',
        value: '+972502222222',
        label: 'דנה כהן',
        parking_spot: 'P-14',
        status: 'active',
        external_ref: '',
        requested_at: nowIso,
        provisioned_at: nowIso,
        provisioned_by: 'RES-ADMIN',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'ACC-DEMO-2',
        apartment: '4ב',
        resident_id: 'RES-001',
        system: 'parking',
        gate_id: 'GATE-L1',
        credential_type: 'gate_phone',
        value: '+972502222222',
        label: 'דנה כהן',
        parking_spot: 'P-14',
        status: 'active',
        external_ref: '',
        requested_at: nowIso,
        provisioned_at: nowIso,
        provisioned_by: 'RES-ADMIN',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'ACC-DEMO-3',
        apartment: '4ב',
        resident_id: 'RES-001',
        system: 'intercom',
        gate_id: 'INTERCOM-MAIN',
        credential_type: 'intercom_phone',
        value: '+972502222222',
        label: 'משפחת כהן',
        parking_spot: '',
        status: 'active',
        external_ref: '',
        requested_at: nowIso,
        provisioned_at: nowIso,
        provisioned_by: 'RES-ADMIN',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'ACC-DEMO-4',
        apartment: '7ג',
        resident_id: 'RES-002',
        system: 'parking',
        gate_id: 'GATE-L2',
        credential_type: 'gate_phone',
        value: '+972503333333',
        label: 'עומר שפירא',
        parking_spot: 'P-21',
        status: 'approved_to_provision',
        external_ref: '',
        requested_at: nowIso,
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: '',
      },
      {
        credential_id: 'ACC-DEMO-OLD',
        apartment: '7ג',
        resident_id: 'RES-EX-7',
        system: 'parking',
        gate_id: 'GATE-L2',
        credential_type: 'gate_phone',
        value: '+972526665544',
        label: 'גיא מזרחי (עזב)',
        parking_spot: 'P-21',
        status: 'pending_revocation',
        external_ref: '',
        requested_at: nowIso,
        provisioned_at: nowIso,
        provisioned_by: 'RES-ADMIN',
        revoked_at: '',
        notes: 'סיום שכירות',
      },
    ],
    registrationRequests: [
      {
        request_id: 'REQ-DEMO-101',
        request_type: 'new_owner',
        apartment: '12',
        applicant_name: 'איתן מור',
        applicant_email: 'eitan@oakwood.house',
        applicant_phone: '+972547778899',
        claimed_role: 'owner_resident',
        lease_start: '',
        lease_end: '',
        requested_clubroom: true,
        requested_intercom_json: JSON.stringify({
          display_name: 'משפחת מור',
          phones: ['+972547778899'],
        }),
        requested_parking_json: JSON.stringify({
          phones: [{ value: '+972547778899', label: 'איתן מור' }],
        }),
        replaces_credential_ids: '',
        proof_file_id: '',
        proof_type: '',
        owner_approval_status: 'not_required',
        owner_approved_by: '',
        committee_status: 'pending',
        reviewed_by: '',
        review_note: '',
        created_at: nowIso,
        updated_at: nowIso,
      },
    ],
    resourceLoans: [
      {
        loan_id: 'LN-DEMO-CHAIRS-1',
        resource_type: 'chairs',
        resident_id: 'RES-003',
        apartment: '9ד',
        resident_name: 'נועה ברק',
        quantity: 10,
        kosher_tag: '',
        pickup_date: tomorrow,
        pickup_time: '12:00',
        return_date: fmt(new Date(today.getTime() + 2 * 24 * 60 * 60 * 1000)),
        return_time: '18:00',
        start_iso: `${tomorrow}T10:00:00.000Z`,
        end_iso: `${fmt(new Date(today.getTime() + 2 * 24 * 60 * 60 * 1000))}T16:00:00.000Z`,
        status: 'confirmed',
        notes: 'ארוחת שישי משפחתית בדירה',
        nuki_pickup_auth_id: '',
        nuki_pickup_code: '',
        nuki_pickup_status: 'not_required',
        nuki_return_auth_id: '',
        nuki_return_code: '',
        nuki_return_status: 'not_required',
        returned_at: '',
        returned_by: '',
        overdue_alert_sent: false,
        created_at: nowIso,
        updated_at: nowIso,
        admin_notes: '',
      },
      {
        loan_id: 'LN-DEMO-FRIDGE-1',
        resource_type: 'fridge',
        resident_id: 'RES-002',
        apartment: '7ג',
        resident_name: 'עומר שפירא',
        quantity: 1,
        kosher_tag: 'dairy',
        pickup_date: tomorrow,
        pickup_time: '10:00',
        return_date: fmt(new Date(today.getTime() + 2 * 24 * 60 * 60 * 1000)),
        return_time: '12:00',
        start_iso: `${tomorrow}T08:00:00.000Z`,
        end_iso: `${fmt(new Date(today.getTime() + 2 * 24 * 60 * 60 * 1000))}T10:00:00.000Z`,
        status: 'confirmed',
        notes: 'עוגת גבינה ושתייה קלה לאירוח',
        nuki_pickup_auth_id: '',
        nuki_pickup_code: '',
        nuki_pickup_status: 'not_required',
        nuki_return_auth_id: '',
        nuki_return_code: '',
        nuki_return_status: 'not_required',
        returned_at: '',
        returned_by: '',
        overdue_alert_sent: false,
        created_at: nowIso,
        updated_at: nowIso,
        admin_notes: '',
      },
    ],
    sessionResidentId: 'RES-001',
  };
}

function loadDb(): StaticDemoDb {
  if (typeof window === 'undefined') return buildSeedDb();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seed = buildSeedDb();
      saveDb(seed);
      return seed;
    }
    const parsed = JSON.parse(raw) as StaticDemoDb;
    parsed.settings = { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) };
    if (!Array.isArray(parsed.resourceLoans)) {
      parsed.resourceLoans = [];
    }
    if (!Array.isArray(parsed.palgateDevices) || !parsed.palgateUsersByDevice) {
      const pg = buildDefaultStaticPalGateState();
      parsed.palgateDevices = pg.devices;
      parsed.palgateUsersByDevice = pg.usersByDevice;
    }
    return parsed;
  } catch {
    const seed = buildSeedDb();
    saveDb(seed);
    return seed;
  }
}

function saveDb(db: StaticDemoDb): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    // localStorage quota exceeded on very large photo sets
  }
}

function generateDemoNukiPin(): string {
  while (true) {
    let pin = '';
    for (let i = 0; i < 6; i++) {
      pin += String(1 + Math.floor(Math.random() * 9));
    }
    if (!pin.startsWith('12')) return pin;
  }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getStageCheckpoints(checkpoints: PhotoCheckpoint[], stage: PhotoStage): PhotoCheckpoint[] {
  return checkpoints
    .filter((c) => c.active && (stage === 'booking' ? c.stage === 'booking' : c.stage === stage || c.stage === 'both'))
    .sort((a, b) => a.sort_order - b.sort_order);
}

function computePhotoStatus(
  checkpoints: PhotoCheckpoint[],
  photos: InspectionPhoto[],
  stage: 'before' | 'after'
): Booking['before_photos_status'] {
  const applicable = getStageCheckpoints(checkpoints, stage);
  if (applicable.length === 0) return 'complete';
  const uploaded = new Set(photos.filter((p) => p.stage === stage).map((p) => p.checkpoint_id));
  if (uploaded.size === 0) return 'not_started';
  const reqDone = applicable.filter((c) => c.required).every((c) => uploaded.has(c.checkpoint_id));
  return reqDone ? 'complete' : 'partial';
}

export function getStaticPhotoDataUrl(photoId: string): string | null {
  const db = loadDb();
  return db.photoDataUrls[photoId] ?? null;
}

export function buildStaticBookingIcs(bookingId: string): string | null {
  const db = loadDb();
  const b = db.bookings.find((x) => x.booking_id === bookingId);
  if (!b) return null;
  const fmt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClubRoomBooking//EN',
    'BEGIN:VEVENT',
    `UID:${b.booking_id}@clubroom.local`,
    `DTSTAMP:${fmt(new Date().toISOString())}`,
    `DTSTART:${fmt(b.start_iso)}`,
    `DTEND:${fmt(b.end_iso)}`,
    `SUMMARY:${db.settings.building_name} Club Room — ${b.event_title || `Apt ${b.apartment}`}`,
    `DESCRIPTION:Door Keypad PIN: ${b.nuki_access_code || 'See app'}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

export async function handleStaticDemoApi(path: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method || 'GET').toUpperCase();
  const url = new URL(path, 'http://local.demo');
  const pathname = url.pathname;
  const db = loadDb();
  const current = db.residents.find((r) => r.resident_id === db.sessionResidentId) ?? null;

  // --- AUTH ---
  if (pathname === '/api/auth/me' && method === 'GET') {
    return jsonResponse({
      authenticated: Boolean(current),
      demoMode: true,
      staticDemo: true,
      buildingName: db.settings.building_name,
      resident: current ?? undefined,
    });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    db.sessionResidentId = null;
    saveDb(db);
    return jsonResponse({ ok: true });
  }

  if (pathname === '/api/auth/request-otp' && method === 'POST') {
    const body = JSON.parse(String(init?.body || '{}')) as { identifier?: string };
    const id = (body.identifier || '').trim().toLowerCase();
    const digits = id.replace(/[^\d+]/g, '');
    const match = db.residents.find(
      (r) =>
        r.email.toLowerCase() === id ||
        r.phone_e164.replace(/[^\d+]/g, '') === (digits.startsWith('+') ? digits : `+${digits}`)
    );
    if (!match || match.status !== 'active') {
      return jsonResponse(
        {
          error:
            'הדייר לא נמצא במאגר הדמו. נסו admin@oakwood.house, dana@oakwood.house או +972503333333.',
        },
        404
      );
    }
    const code = String(100000 + Math.floor(Math.random() * 900000));
    const token = `demo-otp-${Date.now()}`;
    db.pendingOtp = { residentId: match.resident_id, code, token };
    saveDb(db);
    return jsonResponse({
      ok: true,
      challengeToken: token,
      channel: 'email',
      // Mirrors the server: no masked email (enumeration-safe) and a 60 s resend cooldown.
      resendAfterSeconds: 60,
      demoCode: code,
    });
  }

  if (pathname === '/api/auth/verify-otp' && method === 'POST') {
    const body = JSON.parse(String(init?.body || '{}')) as { challengeToken?: string; code?: string };
    if (!db.pendingOtp || db.pendingOtp.token !== body.challengeToken || db.pendingOtp.code !== body.code) {
      return jsonResponse({ error: 'קוד האימות שגוי. נסו שוב.' }, 401);
    }
    const resident = db.residents.find((r) => r.resident_id === db.pendingOtp?.residentId);
    if (!resident) return jsonResponse({ error: 'הדייר לא נמצא.' }, 404);
    db.sessionResidentId = resident.resident_id;
    db.pendingOtp = undefined;
    saveDb(db);
    return jsonResponse({ ok: true, resident, token: 'static-demo-token' });
  }

  // --- BOOKINGS ---
  if (pathname === '/api/bookings' && method === 'GET') {
    const calendar: PublicCalendarEvent[] = db.bookings
      .filter((b) => b.status === 'confirmed' || b.status === 'pending')
      .map((b) => {
        const isMine = Boolean(current && b.resident_id === current.resident_id);
        const isAdmin = current?.role === 'admin';
        const showApt = isMine || isAdmin || db.settings.show_apartment_on_calendar;
        return {
          booking_id: b.booking_id,
          date: b.date,
          end_date: getBookingEndDate(b),
          start_time: b.start_time,
          end_time: b.end_time,
          start_iso: b.start_iso,
          end_iso: b.end_iso,
          status: b.status,
          label: isMine
            ? b.event_title || `ההזמנה שלך (דירה ${b.apartment})`
            : showApt
              ? `שמור · דירה ${b.apartment}`
              : b.status === 'pending'
                ? 'ממתין לאישור'
                : 'שמור',
          is_mine: isMine,
          apartment: showApt ? b.apartment : undefined,
        };
      });

    const myBookings = current
      ? db.bookings
          .filter((b) => b.resident_id === current.resident_id)
          .sort((a, b) => b.start_iso.localeCompare(a.start_iso))
      : [];

    const allLoans = db.resourceLoans ?? [];
    const now = new Date();
    const activeResources: PublicResourceLoanEvent[] = allLoans
      .filter((l) => isLoanActive(l))
      .map((l) => {
        const isMine = Boolean(
          current &&
            (l.resident_id === current.resident_id || l.apartment === current.apartment)
        );
        const showApt = isMine || current?.role === 'admin' || db.settings.show_apartment_on_calendar;
        return {
          loan_id: l.loan_id,
          resource_type: l.resource_type,
          quantity: l.quantity,
          kosher_tag: l.kosher_tag,
          pickup_date: l.pickup_date,
          pickup_time: l.pickup_time,
          return_date: l.return_date,
          return_time: l.return_time,
          start_iso: l.start_iso,
          end_iso: l.end_iso,
          status: l.status,
          overdue: isLoanOverdue(l, now),
          apartment: showApt ? l.apartment : undefined,
          is_mine: isMine,
        };
      });

    const myResourceLoans = current
      ? allLoans
          .filter(
            (l) => l.resident_id === current.resident_id || l.apartment === current.apartment
          )
          .sort((a, b) => b.start_iso.localeCompare(a.start_iso))
          .map((l) => ({
            ...l,
            nuki_pickup_code: isLoanActive(l) ? l.nuki_pickup_code : '',
            nuki_return_code: isLoanActive(l) ? l.nuki_return_code : '',
            admin_notes: current.role === 'admin' ? l.admin_notes : '',
          }))
      : [];

    return jsonResponse({
      settings: db.settings,
      calendar,
      myBookings,
      activeResources,
      myResourceLoans,
      checkpoints: db.checkpoints.filter((c) => c.active),
    });
  }

  if (pathname === '/api/bookings' && method === 'POST') {
    if (!current) return jsonResponse({ error: 'יש להתחבר לפני ביצוע הזמנה.' }, 401);
    if (
      current.role !== 'admin' &&
      current.clubroom_enabled === false &&
      !(current.occupancy_role === 'non_resident_owner' && db.settings.allow_non_resident_owner_clubroom)
    ) {
      return jsonResponse(
        { error: 'לפי מדיניות הבניין, חשבון זה אינו מורשה להזמין את מועדון הדיירים.' },
        403
      );
    }
    const body = JSON.parse(String(init?.body || '{}')) as {
      date: string;
      end_date?: string;
      start_time: string;
      end_time: string;
      event_title?: string;
      guests_count?: number;
      accepted_rules?: boolean;
    };

    const validation = validateBookingCandidate(
      {
        date: body.date,
        end_date: body.end_date,
        start_time: body.start_time,
        end_time: body.end_time,
        event_title: body.event_title || 'אירוע פרטי',
        guests_count: Number(body.guests_count || 10),
        accepted_rules: Boolean(body.accepted_rules),
      },
      current,
      db.bookings,
      db.settings,
      new Date(),
      mergeTexts(db.texts ?? {})
    );

    if (!validation.valid || !validation.startIso || !validation.endIso) {
      return jsonResponse({ error: validation.error || 'לא ניתן להשלים את ההזמנה.' }, 409);
    }

    const nowIso = new Date().toISOString();
    const status: Booking['status'] = db.settings.require_admin_approval ? 'pending' : 'confirmed';
    const mode = db.settings.nuki_mode;
    const booking: Booking = {
      booking_id: `BK-${body.date.replace(/-/g, '')}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`,
      resident_id: current.resident_id,
      apartment: current.apartment,
      resident_name: current.full_name,
      date: body.date,
      start_time: body.start_time,
      end_time: validation.normalizedEndTime || body.end_time,
      start_iso: validation.startIso,
      end_iso: validation.endIso,
      event_title: (body.event_title || 'אירוע פרטי').slice(0, 80),
      guests_count: Number(body.guests_count || 10),
      status,
      nuki_auth_id: status === 'confirmed' && mode !== 'disabled' ? `demo-auth-${Date.now()}` : '',
      nuki_auth_type: mode === 'disabled' ? 'none' : mode,
      nuki_access_code:
        status === 'confirmed' && mode === 'keypad_pin'
          ? generateDemoNukiPin()
          : status === 'confirmed' && mode === 'app_invite'
            ? 'NUKI-APP-INVITE-DEMO'
            : '',
      nuki_status:
        mode === 'disabled' ? 'not_required' : status === 'confirmed' ? 'issued' : 'scheduled',
      before_photos_status: 'not_started',
      after_photos_status: 'not_started',
      post_booking_reminder_sent: false,
      overdue_alert_sent: false,
      created_at: nowIso,
      updated_at: nowIso,
      admin_notes: '',
    };
    db.bookings.push(booking);
    saveDb(db);
    return jsonResponse({ ok: true, booking }, 201);
  }

  // --- SINGLE BOOKING PHOTOS ---
  const photosMatch = /^\/api\/bookings\/([^/]+)\/photos$/.exec(pathname);
  if (photosMatch) {
    if (!current) return jsonResponse({ error: 'יש להתחבר תחילה.' }, 401);
    const bookingId = decodeURIComponent(photosMatch[1]);
    const booking = db.bookings.find((b) => b.booking_id === bookingId);
    if (!booking) return jsonResponse({ error: 'ההזמנה לא נמצאה.' }, 404);
    if (current.role !== 'admin' && booking.resident_id !== current.resident_id) {
      return jsonResponse({ error: 'אין הרשאה להזמנה זו.' }, 403);
    }

    if (method === 'GET') {
      const stage = (url.searchParams.get('stage') || 'before') as PhotoStage;
      return jsonResponse({
        booking,
        stage,
        checkpoints: getStageCheckpoints(db.checkpoints, stage),
        photos: db.photos.filter((p) => p.booking_id === bookingId),
      });
    }

    if (method === 'POST' && init?.body instanceof FormData) {
      const fd = init.body;
      const file = fd.get('file');
      const checkpointId = String(fd.get('checkpoint_id') || '');
      const stage = String(fd.get('stage') || 'before') as PhotoStage;
      const residentNote = String(fd.get('resident_note') || '');
      if (!(file instanceof File)) return jsonResponse({ error: 'לא נבחרה תמונה.' }, 400);

      const cp = db.checkpoints.find((c) => c.checkpoint_id === checkpointId);
      if (!cp) return jsonResponse({ error: 'נקודת צילום לא תקינה.' }, 400);

      const dataUrl = await fileToDataUrl(file);
      const photoId = `PHO-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      const photo: InspectionPhoto = {
        photo_id: photoId,
        booking_id: bookingId,
        checkpoint_id: checkpointId,
        checkpoint_label: cp.label,
        stage,
        storage_file_id: photoId,
        uploaded_by: current.resident_id,
        uploaded_at: new Date().toISOString(),
        resident_note: residentNote,
        admin_review_status: 'pending',
      };

      const existingIdx = db.photos.findIndex(
        (p) => p.booking_id === bookingId && p.checkpoint_id === checkpointId && p.stage === stage
      );
      if (existingIdx === -1) db.photos.push(photo);
      else db.photos[existingIdx] = photo;
      db.photoDataUrls[photoId] = dataUrl;

      const bPhotos = db.photos.filter((p) => p.booking_id === bookingId);
      if (stage === 'before') {
        booking.before_photos_status = computePhotoStatus(db.checkpoints, bPhotos, 'before');
      } else if (stage === 'after') {
        booking.after_photos_status = computePhotoStatus(db.checkpoints, bPhotos, 'after');
      }
      saveDb(db);
      return jsonResponse({ ok: true, photo, photoUrl: `/api/photos/${photoId}`, booking });
    }
  }

  // --- SINGLE BOOKING APPROVE/REJECT/DELETE ---
  const singleBookingMatch = /^\/api\/bookings\/([^/]+)$/.exec(pathname);
  if (singleBookingMatch) {
    if (!current) return jsonResponse({ error: 'נדרשת התחברות.' }, 401);
    const bookingId = decodeURIComponent(singleBookingMatch[1]);
    const booking = db.bookings.find((b) => b.booking_id === bookingId);
    if (!booking) return jsonResponse({ error: 'ההזמנה לא נמצאה.' }, 404);

    if (method === 'DELETE') {
      if (current.role !== 'admin' && booking.resident_id !== current.resident_id) {
        return jsonResponse({ error: 'אין הרשאה.' }, 403);
      }
      booking.status = 'cancelled';
      if (booking.nuki_status === 'issued') booking.nuki_status = 'revoked';
      saveDb(db);
      return jsonResponse({ ok: true, booking });
    }

    if (method === 'PATCH') {
      if (current.role !== 'admin') return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      const body = JSON.parse(String(init?.body || '{}')) as { action: 'approve' | 'reject' };
      if (body.action === 'reject') {
        booking.status = 'rejected';
      } else {
        booking.status = 'confirmed';
        if (db.settings.nuki_mode === 'keypad_pin') {
          booking.nuki_access_code = generateDemoNukiPin();
          booking.nuki_status = 'issued';
        } else if (db.settings.nuki_mode === 'app_invite') {
          booking.nuki_access_code = 'NUKI-APP-INVITE-DEMO';
          booking.nuki_status = 'issued';
        }
      }
      saveDb(db);
      return jsonResponse({ ok: true, booking });
    }
  }

  // --- PHOTO REVIEW ---
  const photoReviewMatch = /^\/api\/photos\/([^/]+)$/.exec(pathname);
  if (photoReviewMatch && method === 'PATCH') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
    const photoId = decodeURIComponent(photoReviewMatch[1]);
    const body = JSON.parse(String(init?.body || '{}')) as {
      admin_review_status: InspectionPhoto['admin_review_status'];
    };
    const photo = db.photos.find((p) => p.photo_id === photoId);
    if (!photo) return jsonResponse({ error: 'הצילום לא נמצא.' }, 404);
    photo.admin_review_status = body.admin_review_status;
    saveDb(db);
    return jsonResponse({ ok: true, photo });
  }

  // --- CHECKPOINTS ---
  if (pathname === '/api/checkpoints') {
    if (method === 'GET') return jsonResponse({ checkpoints: db.checkpoints });
    if (method === 'PUT') {
      if (!current || current.role !== 'admin') return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      const body = JSON.parse(String(init?.body || '{}')) as { checkpoints: PhotoCheckpoint[] };
      db.checkpoints = body.checkpoints;
      saveDb(db);
      return jsonResponse({ ok: true, checkpoints: db.checkpoints });
    }
  }

  // --- ADMIN OVERVIEW ---
  if (pathname === '/api/admin/overview') {
    if (!current || current.role !== 'admin') {
      return jsonResponse(
        { error: 'נדרשת גישת ועד הבית. התחברו באמצעות admin@oakwood.house.' },
        403
      );
    }
    if (method === 'GET') {
      const stats = computeUsageStatsBundle({
        bookings: db.bookings,
        residents: db.residents,
        photos: db.photos,
        auditLogs: db.auditLogs,
        settings: db.settings,
      });
      const pendingRequests = (db.registrationRequests || []).filter(
        (r) => r.committee_status === 'pending'
      ).length;
      const pendingAccessQueue = (db.accessCredentials || []).filter(
        (c) => c.status === 'approved_to_provision' || c.status === 'pending_revocation'
      ).length;
      const now = new Date();
      const allLoans = db.resourceLoans ?? [];
      const activeLoansCount = allLoans.filter((l) => isLoanActive(l)).length;
      const overdueLoansCount = allLoans.filter((l) => isLoanOverdue(l, now)).length;
      return jsonResponse({
        demoMode: true,
        spreadsheetUrl: null,
        settings: db.settings,
        residents: db.residents,
        bookings: [...db.bookings].sort((a, b) => b.start_iso.localeCompare(a.start_iso)),
        resourceLoans: [...allLoans].sort((a, b) => b.start_iso.localeCompare(a.start_iso)),
        resourceCounts: {
          active: activeLoansCount,
          overdue: overdueLoansCount,
        },
        checkpoints: db.checkpoints,
        photos: db.photos,
        auditLogs: [...db.auditLogs].reverse(),
        lockHealth: {
          configured: false,
          mockMode: true,
          smartlockId: 'DEMO-LOCK-01',
          name: 'דלת מועדון הדיירים (סימולטור Nuki)',
          online: true,
          batteryCharge: 88,
          batteryCritical: false,
          keypadPaired: true,
          activeAuthCount: db.bookings.filter((b) => b.nuki_status === 'issued').length,
          stateName: 'נעול',
        },
        stats,
        registryCounts: {
          pendingRequests,
          pendingProvisioning: pendingAccessQueue,
          pendingAccessQueue,
        },
      });
    }
    if (method === 'PATCH') {
      const body = JSON.parse(String(init?.body || '{}')) as
        | { type: 'settings'; settings: Partial<BuildingSettings> }
        | { type: 'resident'; resident: Partial<Resident> & { resident_id: string } };
      if (body.type === 'settings') {
        db.settings = { ...db.settings, ...body.settings };
        saveDb(db);
        return jsonResponse({ ok: true, settings: db.settings });
      }
      if (body.type === 'resident') {
        const idx = db.residents.findIndex((r) => r.resident_id === body.resident.resident_id);
        const merged =
          idx >= 0
            ? { ...db.residents[idx], ...body.resident, updated_at: new Date().toISOString() }
            : ({
                occupancy_role: 'owner_resident',
                clubroom_enabled: true,
                lease_start_date: '',
                lease_end_date: '',
                verified_by: '',
                updated_at: new Date().toISOString(),
                ...body.resident,
              } as Resident);
        if (idx >= 0) db.residents[idx] = merged;
        else db.residents.push(merged);
        saveDb(db);
        return jsonResponse({ ok: true, resident: merged });
      }
    }
  }

  if (pathname === '/api/texts') {
    if (method === 'GET') {
      const overrides = db.texts ?? {};
      return jsonResponse({
        texts: mergeTexts(overrides),
        overrides,
        defaults: DEFAULT_TEXTS,
      });
    }
    if (method === 'PUT') {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      const body = JSON.parse(String(init?.body || '{}')) as { texts?: Record<string, string> };
      const diff: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.texts ?? {})) {
        const def = (DEFAULT_TEXTS as Record<string, string>)[k];
        if (v.trim() && v !== def) diff[k] = v;
      }
      db.texts = diff;
      saveDb(db);
      return jsonResponse({ ok: true, texts: mergeTexts(diff), overrides: diff });
    }
    if (method === 'DELETE') {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      db.texts = {};
      saveDb(db);
      return jsonResponse({ ok: true, texts: { ...DEFAULT_TEXTS }, overrides: {} });
    }
  }

  if (pathname === '/api/rules-pdf') {
    if (method === 'POST' && init?.body instanceof FormData) {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      const file = init.body.get('file');
      if (!(file instanceof File)) return jsonResponse({ error: 'לא נבחר קובץ PDF.' }, 400);
      const dataUrl = await fileToDataUrl(file);
      db.rulesPdfDataUrl = dataUrl;
      db.settings.rules_pdf_enabled = true;
      db.settings.rules_pdf_file_id = `demo-pdf-${Date.now()}`;
      db.settings.rules_pdf_filename = file.name || 'תקנון-מועדון-הדיירים.pdf';
      saveDb(db);
      return jsonResponse({ ok: true, settings: db.settings });
    }
    if (method === 'DELETE') {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      db.rulesPdfDataUrl = undefined;
      db.settings.rules_pdf_enabled = false;
      db.settings.rules_pdf_file_id = '';
      saveDb(db);
      return jsonResponse({ ok: true, settings: db.settings });
    }
  }

  if (pathname === '/api/portal/summary' && method === 'GET') {
    const now = new Date();
    const nowMs = now.getTime();
    const next24hMs = nowMs + 24 * 60 * 60 * 1000;
    const todayStr = now.toISOString().slice(0, 10);
    const nowIso = now.toISOString();
    const todayCount = db.bookings.filter(
      (b) => (b.status === 'confirmed' || b.status === 'pending') && b.date === todayStr
    ).length;
    const allLoans = db.resourceLoans ?? [];
    const chairsUsedNow = computePeakResourceUsage({
      resourceType: 'chairs',
      windowStartMs: nowMs,
      windowEndMs: next24hMs,
      loans: allLoans,
      bookings: db.bookings,
      settings: db.settings,
      now,
    });
    const fridgeUsedNow = computePeakResourceUsage({
      resourceType: 'fridge',
      windowStartMs: nowMs,
      windowEndMs: next24hMs,
      loans: allLoans,
      bookings: db.bookings,
      settings: db.settings,
      now,
    });
    const baseResources = {
      availableChairs: Math.max(0, db.settings.chairs_total_inventory - chairsUsedNow),
      totalChairs: db.settings.chairs_total_inventory,
      availableFridgeSlots: Math.max(0, db.settings.fridge_max_concurrent_slots - fridgeUsedNow),
      totalFridgeSlots: db.settings.fridge_max_concurrent_slots,
    };
    const mods = getVisiblePortalModules(db.settings, {
      authenticated: Boolean(current),
      isAdmin: current?.role === 'admin',
    });
    if (!current) {
      return jsonResponse({
        authenticated: false,
        buildingName: db.settings.building_name,
        announcement: {
          text: db.settings.hub_announcement_text || '',
          type: db.settings.hub_announcement_type || 'info',
        },
        modules: mods,
        clubroom: { freeToday: todayCount === 0, todayBookingsCount: todayCount },
        resources: baseResources,
      });
    }
    const creds = db.accessCredentials ?? [];
    const reqs = db.registrationRequests ?? [];
    const apts = db.apartments ?? [];
    const apt = apts.find((a) => a.apartment_id === current.apartment) ?? null;
    const myActive = db.bookings.filter(
      (b) =>
        b.resident_id === current.resident_id &&
        (b.status === 'confirmed' || b.status === 'pending') &&
        b.end_iso > nowIso
    );
    const myActiveLoansCount = allLoans.filter(
      (l) =>
        isLoanActive(l) &&
        (l.resident_id === current.resident_id || l.apartment === current.apartment)
    ).length;
    const overdueResources = allLoans.filter((l) => isLoanOverdue(l, now)).length;
    return jsonResponse({
      authenticated: true,
      buildingName: db.settings.building_name,
      announcement: {
        text: db.settings.hub_announcement_text || '',
        type: db.settings.hub_announcement_type || 'info',
      },
      resident: {
        resident_id: current.resident_id,
        full_name: current.full_name,
        apartment: current.apartment,
        role: current.role,
        occupancy_role: current.occupancy_role ?? 'owner_resident',
        clubroom_enabled: current.clubroom_enabled !== false,
      },
      modules: mods,
      clubroom: {
        freeToday: todayCount === 0,
        todayBookingsCount: todayCount,
        myActiveBookingsCount: myActive.length,
        nextBookingDate: myActive[0]?.date ?? null,
      },
      resources: {
        ...baseResources,
        myActiveLoansCount,
      },
      apartment: {
        activeParkingPhones: countUniqueQuotaUsage({
          credentials: creds,
          apartment: current.apartment,
          system: 'parking',
          credentialType: 'gate_phone',
        }),
        maxParkingPhones: getApartmentQuotaLimit(apt, db.settings, 'parking', 'gate_phone'),
        pendingOwnerEndorsements: reqs.filter(
          (r) =>
            r.apartment === current.apartment &&
            r.owner_approval_status === 'pending_owner' &&
            r.committee_status === 'pending'
        ).length,
        myPendingRequests: reqs.filter(
          (r) => r.apartment === current.apartment && r.committee_status === 'pending'
        ).length,
        gatesCount: parseAccessGates(db.settings.access_gates_json).filter(
          (g) => g.system === 'parking' && g.active
        ).length,
      },
      admin:
        current.role === 'admin'
          ? {
              pendingRequests: reqs.filter((r) => r.committee_status === 'pending').length,
              pendingProvisioning: creds.filter(
                (c) => c.status === 'approved_to_provision' || c.status === 'pending_revocation'
              ).length,
              overdueResources,
            }
          : undefined,
    });
  }

  if (pathname === '/api/registry/apartments/public' && method === 'GET') {
    return jsonResponse({
      buildingName: db.settings.building_name,
      apartments: (db.apartments ?? []).map((a) => ({
        apartment_id: a.apartment_id,
        entrance: a.entrance,
        floor: a.floor,
      })),
      policy: {
        allowNonResidentOwnerClubroom: db.settings.allow_non_resident_owner_clubroom,
        requireProofForOwner: db.settings.require_proof_for_owner,
        requireProofForTenant: db.settings.require_proof_for_tenant,
        defaultMaxParkingPhones: db.settings.default_max_parking_phones_per_spot,
        defaultMaxIntercomPhones: db.settings.default_max_intercom_phones,
        proofRetentionDays: db.settings.proof_retention_days,
      },
    });
  }

  if (pathname === '/api/registry/otp/request' && method === 'POST') {
    const body = JSON.parse(String(init?.body || '{}')) as { email?: string };
    return jsonResponse({
      ok: true,
      challengeToken: `static-reg:${(body.email || '').trim().toLowerCase()}`,
      demoCode: '123456',
      resendAfterSeconds: 60,
    });
  }

  if (pathname === '/api/registry/otp/verify' && method === 'POST') {
    const body = JSON.parse(String(init?.body || '{}')) as {
      challengeToken?: string;
      code?: string;
    };
    if (body.code !== '123456') {
      return jsonResponse({ error: 'קוד ההדגמה הוא 123456.' }, 401);
    }
    const email = (body.challengeToken || '').replace(/^static-reg:/, '');
    return jsonResponse({ ok: true, registrationToken: `static-verified:${email}`, email });
  }

  if (pathname === '/api/registry/requests' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    if (init?.body instanceof FormData) {
      payload = JSON.parse(String(init.body.get('payload') || '{}'));
    } else {
      payload = JSON.parse(String(init?.body || '{}'));
    }
    const nowIso = new Date().toISOString();
    const reqObj: RegistrationRequest = {
      request_id: `REQ-DEMO-${Date.now().toString(36).toUpperCase()}`,
      request_type: (payload.request_type as RegistrationRequest['request_type']) || 'new_owner',
      apartment: String(payload.apartment || ''),
      applicant_name: String(payload.applicant_name || ''),
      applicant_email: String(payload.applicant_email || '').toLowerCase(),
      applicant_phone: normalizeIsraeliPhone(String(payload.applicant_phone || '')) || String(payload.applicant_phone || ''),
      claimed_role: (payload.claimed_role as RegistrationRequest['claimed_role']) || 'owner_resident',
      lease_start: String(payload.lease_start || ''),
      lease_end: String(payload.lease_end || ''),
      requested_clubroom: Boolean(payload.requested_clubroom),
      requested_intercom_json: payload.intercom ? JSON.stringify(payload.intercom) : '',
      requested_parking_json: payload.parking ? JSON.stringify(payload.parking) : '',
      replaces_credential_ids: '',
      proof_file_id: '',
      proof_type: '',
      owner_approval_status: current ? 'owner_approved' : 'not_required',
      owner_approved_by: current ? current.resident_id : '',
      committee_status: 'pending',
      reviewed_by: '',
      review_note: '',
      created_at: nowIso,
      updated_at: nowIso,
    };
    db.registrationRequests = db.registrationRequests ?? [];
    db.registrationRequests.unshift(reqObj);
    saveDb(db);
    return jsonResponse({ ok: true, request: reqObj }, 201);
  }

  if (pathname === '/api/apartment' && method === 'GET') {
    if (!current) return jsonResponse({ error: 'יש להתחבר.' }, 401);
    const apts = db.apartments ?? [];
    const creds = (db.accessCredentials ?? []).filter(
      (c) => c.apartment === current.apartment && c.status !== 'revoked' && c.status !== 'rejected'
    );
    const reqs = db.registrationRequests ?? [];
    const apt = apts.find((a) => a.apartment_id === current.apartment) ?? apts[0];
    const isOwner =
      current.role === 'admin' ||
      (current.occupancy_role ?? 'owner_resident') === 'owner_resident' ||
      current.occupancy_role === 'non_resident_owner';
    return jsonResponse({
      activeMembership: {
        resident_id: current.resident_id,
        full_name: current.full_name,
        apartment: current.apartment,
        occupancy_role: current.occupancy_role ?? 'owner_resident',
        clubroom_enabled: current.clubroom_enabled !== false,
        lease_start_date: current.lease_start_date ?? '',
        lease_end_date: current.lease_end_date ?? '',
        isOwner,
      },
      linkedApartments: [{ apartment: current.apartment, occupancy_role: current.occupancy_role ?? 'owner_resident' }],
      apartment: apt,
      gates: {
        all: parseAccessGates(db.settings.access_gates_json),
        parking: resolveGatesForApartment(apt, db.settings, 'parking'),
        intercom: resolveGatesForApartment(apt, db.settings, 'intercom'),
      },
      people: db.residents
        .filter((r) => r.apartment === current.apartment && r.status === 'active')
        .map((r) => ({
          resident_id: r.resident_id,
          full_name: r.full_name,
          occupancy_role: r.occupancy_role ?? 'owner_resident',
          clubroom_enabled: r.clubroom_enabled !== false,
          lease_start_date: r.lease_start_date ?? '',
          lease_end_date: r.lease_end_date ?? '',
          email: r.email,
          phone_e164: r.phone_e164,
        })),
      credentials: creds,
      quotas: {
        parkingPhones: {
          used: countUniqueQuotaUsage({
            credentials: creds,
            apartment: current.apartment,
            system: 'parking',
            credentialType: 'gate_phone',
          }),
          limit: getApartmentQuotaLimit(apt, db.settings, 'parking', 'gate_phone'),
        },
        parkingPlates: {
          used: countUniqueQuotaUsage({
            credentials: creds,
            apartment: current.apartment,
            system: 'parking',
            credentialType: 'license_plate',
          }),
          limit: getApartmentQuotaLimit(apt, db.settings, 'parking', 'license_plate'),
        },
        intercomPhones: {
          used: countUniqueQuotaUsage({
            credentials: creds,
            apartment: current.apartment,
            system: 'intercom',
            credentialType: 'intercom_phone',
          }),
          limit: getApartmentQuotaLimit(apt, db.settings, 'intercom', 'intercom_phone'),
        },
      },
      pendingEndorsements: isOwner
        ? reqs.filter(
            (r) =>
              r.apartment === current.apartment &&
              r.owner_approval_status === 'pending_owner' &&
              r.committee_status === 'pending'
          )
        : [],
      pendingRequests: reqs.filter(
        (r) => r.apartment === current.apartment && r.committee_status === 'pending'
      ),
    });
  }

  if (pathname === '/api/apartment/access-requests' && method === 'POST') {
    if (!current) return jsonResponse({ error: 'יש להתחבר.' }, 401);
    const body = JSON.parse(String(init?.body || '{}')) as {
      system: 'parking' | 'intercom';
      action: 'add' | 'replace' | 'remove';
      value?: string;
      label?: string;
      replacesCredentialId?: string;
    };
    db.accessCredentials = db.accessCredentials ?? [];
    if (body.action === 'remove' && current.role === 'admin') {
      for (const c of db.accessCredentials) {
        if (c.credential_id === body.replacesCredentialId) c.status = 'pending_revocation';
      }
      saveDb(db);
      return jsonResponse({ ok: true, revokedCount: 1 }, 201);
    }
    const nowIso = new Date().toISOString();
    const reqObj: RegistrationRequest = {
      request_id: `REQ-ACC-${Date.now().toString(36).toUpperCase()}`,
      request_type: 'access_change',
      apartment: current.apartment,
      applicant_name: current.full_name,
      applicant_email: current.email,
      applicant_phone: current.phone_e164,
      claimed_role: current.occupancy_role ?? 'owner_resident',
      lease_start: '',
      lease_end: '',
      requested_clubroom: false,
      requested_intercom_json:
        body.action !== 'remove' && body.system === 'intercom'
          ? JSON.stringify({ phones: [body.value || ''] })
          : '',
      requested_parking_json:
        body.action !== 'remove' && body.system === 'parking'
          ? JSON.stringify({ phones: [{ value: body.value || '', label: body.label || current.full_name }] })
          : '',
      replaces_credential_ids: body.replacesCredentialId || '',
      proof_file_id: '',
      proof_type: '',
      owner_approval_status: 'owner_approved',
      owner_approved_by: current.resident_id,
      committee_status: 'pending',
      reviewed_by: '',
      review_note: '',
      created_at: nowIso,
      updated_at: nowIso,
    };
    db.registrationRequests = db.registrationRequests ?? [];
    db.registrationRequests.unshift(reqObj);
    saveDb(db);
    return jsonResponse({ ok: true, request: reqObj }, 201);
  }

  if (pathname === '/api/apartment/move-out' && method === 'POST') {
    if (!current) return jsonResponse({ error: 'יש להתחבר.' }, 401);
    const body = JSON.parse(String(init?.body || '{}')) as { resident_id?: string; reason?: string };
    const target = db.residents.find((r) => r.resident_id === body.resident_id);
    if (!target) return jsonResponse({ error: 'לא נמצא.' }, 404);
    if (current.role !== 'admin') {
      const nowIso = new Date().toISOString();
      const moveOutReq: RegistrationRequest = {
        request_id: `REQ-OUT-${Date.now().toString(36).toUpperCase()}`,
        request_type: 'move_out',
        apartment: target.apartment,
        applicant_name: target.full_name,
        applicant_email: target.email,
        applicant_phone: target.phone_e164,
        claimed_role: target.occupancy_role ?? 'tenant',
        lease_start: target.lease_start_date || '',
        lease_end: target.lease_end_date || '',
        requested_clubroom: false,
        requested_intercom_json: '',
        requested_parking_json: '',
        replaces_credential_ids: target.resident_id,
        proof_file_id: '',
        proof_type: '',
        owner_approval_status: 'owner_approved',
        owner_approved_by: current.resident_id,
        committee_status: 'pending',
        reviewed_by: '',
        review_note: body.reason || 'דיווח סיום שכירות / מעבר דירה',
        created_at: nowIso,
        updated_at: nowIso,
      };
      db.registrationRequests = db.registrationRequests ?? [];
      db.registrationRequests.unshift(moveOutReq);
      saveDb(db);
      return jsonResponse({ ok: true, mode: 'pending_committee', request: moveOutReq }, 201);
    }
    target.status = 'moved_out';
    target.clubroom_enabled = false;
    let cancelledBookings = 0;
    const nowIso = new Date().toISOString();
    for (const b of db.bookings) {
      if (b.resident_id === target.resident_id && (b.status === 'confirmed' || b.status === 'pending') && b.end_iso > nowIso) {
        b.status = 'cancelled';
        b.nuki_status = 'revoked';
        cancelledBookings++;
      }
    }
    let queuedRevocations = 0;
    for (const c of db.accessCredentials ?? []) {
      if (c.resident_id === target.resident_id && (c.status === 'active' || c.status === 'approved_to_provision')) {
        c.status = 'pending_revocation';
        queuedRevocations++;
      }
    }
    saveDb(db);
    return jsonResponse({
      ok: true,
      mode: 'executed',
      resident: target,
      cancelledBookings,
      queuedRevocations,
    });
  }

  if (pathname.startsWith('/api/apartment/endorse/') && method === 'POST') {
    if (!current) return jsonResponse({ error: 'יש להתחבר.' }, 401);
    const id = pathname.split('/').pop()!;
    const body = JSON.parse(String(init?.body || '{}')) as { decision?: 'approve' | 'reject' };
    const reqObj = (db.registrationRequests ?? []).find((r) => r.request_id === id);
    if (!reqObj) return jsonResponse({ error: 'הבקשה לא נמצאה.' }, 404);
    const isOwner =
      current.occupancy_role === 'owner_resident' || current.occupancy_role === 'non_resident_owner';
    if (!isOwner || current.apartment !== reqObj.apartment) {
      return jsonResponse({ error: 'רק בעל הדירה הרשום רשאי לאמת בקשת שוכר לדירה זו.' }, 403);
    }
    if (reqObj.owner_approval_status !== 'pending_owner' || reqObj.committee_status !== 'pending') {
      return jsonResponse({ error: 'בקשה זו אינה ממתינה לאימות בעל הדירה.' }, 403);
    }
    reqObj.owner_approval_status = body.decision === 'approve' ? 'owner_approved' : 'owner_rejected';
    reqObj.owner_approved_by = current.resident_id;
    saveDb(db);
    return jsonResponse({ ok: true, request: reqObj });
  }

  if (pathname === '/api/admin/registry' && method === 'GET') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    return jsonResponse({
      gates: parseAccessGates(db.settings.access_gates_json),
      apartments: db.apartments ?? [],
      residents: db.residents,
      requests: db.registrationRequests ?? [],
      credentials: db.accessCredentials ?? [],
    });
  }

  if (pathname.startsWith('/api/admin/requests/') && method === 'PATCH') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const id = pathname.split('/').pop()!;
    const body = JSON.parse(String(init?.body || '{}')) as { decision?: 'approve' | 'reject' };
    const reqObj = (db.registrationRequests ?? []).find((r) => r.request_id === id);
    if (!reqObj) return jsonResponse({ error: 'Not found' }, 404);
    const nowIso = new Date().toISOString();
    reqObj.committee_status = body.decision === 'approve' ? 'approved' : 'rejected';
    reqObj.reviewed_by = current.resident_id;
    reqObj.updated_at = nowIso;

    let queuedRevocations: number | undefined;
    let cancelledBookings: number | undefined;
    const createdCredentials: AccessCredential[] = [];

    if (body.decision === 'approve' && reqObj.request_type === 'move_out') {
      const target = db.residents.find((r) => r.resident_id === reqObj.replaces_credential_ids);
      queuedRevocations = 0;
      cancelledBookings = 0;
      if (target) {
        target.status = 'moved_out';
        target.clubroom_enabled = false;
        for (const b of db.bookings) {
          if (b.resident_id === target.resident_id && (b.status === 'confirmed' || b.status === 'pending') && b.end_iso > nowIso) {
            b.status = 'cancelled';
            b.nuki_status = 'revoked';
            cancelledBookings++;
          }
        }
        for (const c of db.accessCredentials ?? []) {
          if (c.resident_id === target.resident_id && (c.status === 'active' || c.status === 'approved_to_provision')) {
            c.status = 'pending_revocation';
            queuedRevocations++;
          }
        }
      }
    } else if (body.decision === 'approve') {
      db.accessCredentials = db.accessCredentials ?? [];
      let savedResident = db.residents.find(
        (r) =>
          r.apartment === reqObj.apartment &&
          r.email.toLowerCase() === reqObj.applicant_email.toLowerCase()
      );
      if (reqObj.request_type !== 'access_change') {
        if (!savedResident) {
          savedResident = {
            resident_id: `RES-${Date.now().toString(36).toUpperCase()}`,
            full_name: reqObj.applicant_name,
            apartment: reqObj.apartment,
            email: reqObj.applicant_email,
            phone_e164: reqObj.applicant_phone,
            role: 'resident',
            status: 'active',
            preferred_channel: 'email',
            notes: '',
            occupancy_role: reqObj.claimed_role,
            clubroom_enabled: reqObj.requested_clubroom,
            lease_start_date: reqObj.lease_start,
            lease_end_date: reqObj.lease_end,
            updated_at: nowIso,
          };
          db.residents.push(savedResident);
        } else {
          savedResident.status = 'active';
          savedResident.occupancy_role = reqObj.claimed_role;
          savedResident.clubroom_enabled = reqObj.requested_clubroom;
        }
      }

      if (reqObj.replaces_credential_ids) {
        const targetCred = db.accessCredentials.find(
          (c) => c.credential_id === reqObj.replaces_credential_ids && c.apartment === reqObj.apartment
        );
        if (targetCred) {
          for (const c of db.accessCredentials) {
            if (
              c.apartment === targetCred.apartment &&
              c.system === targetCred.system &&
              c.credential_type === targetCred.credential_type &&
              c.value === targetCred.value &&
              (c.status === 'active' || c.status === 'approved_to_provision')
            ) {
              c.status = 'pending_revocation';
            }
          }
        }
      }

      const apt = (db.apartments ?? []).find((a) => a.apartment_id === reqObj.apartment) ?? null;
      const parkingGates = resolveGatesForApartment(apt, db.settings, 'parking');
      const intercomGates = resolveGatesForApartment(apt, db.settings, 'intercom');
      try {
        const pk = reqObj.requested_parking_json ? JSON.parse(reqObj.requested_parking_json) : {};
        for (const ph of pk.phones ?? []) {
          const norm = normalizeIsraeliPhone(ph.value || '');
          if (!norm) continue;
          for (const gate of parkingGates) {
            const cred: AccessCredential = {
              credential_id: `ACC-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
              apartment: reqObj.apartment,
              resident_id: savedResident?.resident_id ?? '',
              system: 'parking',
              gate_id: gate.gate_id,
              credential_type: 'gate_phone',
              value: norm,
              label: ph.label || reqObj.applicant_name,
              parking_spot: apt?.parking_spots || '',
              status: 'approved_to_provision',
              external_ref: '',
              requested_at: nowIso,
              provisioned_at: '',
              provisioned_by: '',
              revoked_at: '',
              notes: '',
            };
            db.accessCredentials.push(cred);
            createdCredentials.push(cred);
          }
        }
      } catch {
        /* ignore */
      }
      try {
        const ic = reqObj.requested_intercom_json ? JSON.parse(reqObj.requested_intercom_json) : {};
        if (intercomGates[0]) {
          for (const ph of ic.phones ?? []) {
            const norm = normalizeIsraeliPhone(ph || '');
            if (!norm) continue;
            const cred: AccessCredential = {
              credential_id: `ACC-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
              apartment: reqObj.apartment,
              resident_id: savedResident?.resident_id ?? '',
              system: 'intercom',
              gate_id: intercomGates[0].gate_id,
              credential_type: 'intercom_phone',
              value: norm,
              label: ic.display_name || reqObj.applicant_name,
              parking_spot: '',
              status: 'approved_to_provision',
              external_ref: '',
              requested_at: nowIso,
              provisioned_at: '',
              provisioned_by: '',
              revoked_at: '',
              notes: '',
            };
            db.accessCredentials.push(cred);
            createdCredentials.push(cred);
          }
        }
      } catch {
        /* ignore */
      }
    }
    saveDb(db);
    return jsonResponse({
      ok: true,
      request: reqObj,
      createdCredentials,
      cancelledBookings,
      queuedRevocations,
    });
  }

  if (pathname.startsWith('/api/admin/credentials/') && method === 'PATCH') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const id = pathname.split('/').pop()!;
    const body = JSON.parse(String(init?.body || '{}')) as { status?: 'active' | 'revoked' };
    const cred = (db.accessCredentials ?? []).find((c) => c.credential_id === id);
    if (!cred) return jsonResponse({ error: 'Not found' }, 404);
    cred.status = body.status || 'active';
    saveDb(db);
    return jsonResponse({ ok: true, credential: cred });
  }

  if (pathname === '/api/admin/palgate/export' && method === 'GET') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const gateId = url.searchParams.get('gateId')?.trim() || '';
    const scope = url.searchParams.get('scope') || 'pending';
    const gateMap = new Map(parseAccessGates(db.settings.access_gates_json).map((g) => [g.gate_id, g]));
    const filtered = (db.accessCredentials ?? []).filter((c) => {
      if (gateId && c.gate_id !== gateId) return false;
      if (c.system !== 'parking' || c.credential_type !== 'gate_phone') return false;
      if (scope === 'pending') return c.status === 'approved_to_provision';
      return c.status === 'active' || c.status === 'approved_to_provision';
    });
    const csv = formatPalGateCsv(filtered, gateMap);
    return new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
  }

  if (pathname === '/api/admin/palgate/drift' && method === 'POST') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const body = JSON.parse(String(init?.body || '{}')) as {
      action?: string;
      gateId?: string;
      csvText?: string;
      phone?: string;
      label?: string;
    };
    if (body.action === 'queue_ghost') {
      const normalized = normalizeIsraeliPhone(body.phone || '') || String(body.phone || '');
      if (normalized === '+972501111111') {
        return jsonResponse(
          { error: 'לא ניתן להוסיף לתור ההסרה את מספר הטלפון של מכשיר הניהול המקושר ל-PalGate.' },
          400
        );
      }
      const gateId = body.gateId || 'GATE-MAIN';
      db.accessCredentials = db.accessCredentials ?? [];
      const dup = db.accessCredentials.find(
        (c) => c.gate_id === gateId && c.value === normalized && c.status === 'pending_revocation'
      );
      if (dup) return jsonResponse({ ok: true, credential: dup, duplicate: true }, 200);
      const cred: AccessCredential = {
        credential_id: `ACC-GHOST-${Date.now().toString(36)}`,
        apartment: 'לא משויך',
        resident_id: '',
        system: 'parking',
        gate_id: gateId,
        credential_type: 'gate_phone',
        value: normalized,
        label: body.label || 'מספר רפאים',
        parking_spot: '',
        status: 'pending_revocation',
        external_ref: 'drift_audit',
        requested_at: new Date().toISOString(),
        provisioned_at: '',
        provisioned_by: '',
        revoked_at: '',
        notes: 'זוהה בהשוואת Drift',
      };
      db.accessCredentials.push(cred);
      saveDb(db);
      return jsonResponse({ ok: true, credential: cred }, 201);
    }
    const rows = parsePalGateExportText(body.csvText || '');
    const report = computePalGateDrift({
      gateId: body.gateId || 'GATE-MAIN',
      palgateRows: rows,
      credentials: db.accessCredentials ?? [],
    });
    return jsonResponse({ ok: true, parsedRowCount: rows.length, report });
  }

  if (pathname === '/api/admin/registry' && method === 'PATCH') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const body = JSON.parse(String(init?.body || '{}')) as {
      type?: string;
      gates?: unknown[];
    };
    if (body.type === 'gates' && Array.isArray(body.gates)) {
      db.settings.access_gates_json = JSON.stringify(body.gates);
      saveDb(db);
      return jsonResponse({ ok: true, gates: body.gates });
    }
    return jsonResponse({ error: 'Unsupported patch type' }, 400);
  }

  if (pathname === '/api/admin/palgate/sync' && method === 'GET') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const gateId = url.searchParams.get('gateId') || 'all';
    const pg = buildDefaultStaticPalGateState();
    const devices = db.palgateDevices ?? pg.devices;
    const usersByDevice = db.palgateUsersByDevice ?? pg.usersByDevice;
    const remoteByDevice: Record<string, { users: PalGateRemoteUser[] }> = {};
    for (const d of devices) {
      remoteByDevice[d.deviceId] = { users: usersByDevice[d.deviceId] ?? [] };
    }
    const plan = computePalGateSyncPlan({
      gates: parseAccessGates(db.settings.access_gates_json),
      credentials: db.accessCredentials ?? [],
      remoteByDevice,
      linkedAdminPhone: '972501111111',
      gateFilterId: gateId,
    });
    const planToken = `static-demo:${gateId}:${plan.canonicalPayload.length}:${Date.now()}`;
    const lastSyncLog = [...(db.auditLogs ?? [])]
      .reverse()
      .find((a) => a.action === 'PALGATE_SYNC_COMPLETED');
    return jsonResponse({
      configured: true,
      mode: 'demo',
      linkedPhoneMasked: '***1111',
      devices,
      plan,
      planToken,
      planSha256: 'static-demo',
      lastSyncAt: lastSyncLog?.timestamp ?? null,
    });
  }

  if (pathname === '/api/admin/palgate/sync' && method === 'POST') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const body = JSON.parse(String(init?.body || '{}')) as {
      planToken?: string;
      gateId?: string;
    };
    if (!body.planToken) {
      return jsonResponse({ ok: false, error: 'יש להריץ תצוגה מקדימה לפני סנכרון.' }, 400);
    }
    const gateId = body.gateId || 'all';
    const pg = buildDefaultStaticPalGateState();
    const devices = db.palgateDevices ?? pg.devices;
    const usersByDevice = db.palgateUsersByDevice ?? { ...pg.usersByDevice };
    const remoteByDevice: Record<string, { users: PalGateRemoteUser[] }> = {};
    for (const d of devices) {
      remoteByDevice[d.deviceId] = { users: usersByDevice[d.deviceId] ?? [] };
    }
    const plan = computePalGateSyncPlan({
      gates: parseAccessGates(db.settings.access_gates_json),
      credentials: db.accessCredentials ?? [],
      remoteByDevice,
      linkedAdminPhone: '972501111111',
      gateFilterId: gateId,
    });

    const nowIso = new Date().toISOString();
    let added = 0;
    let updated = 0;
    let removed = 0;
    let reconciled = 0;
    const results: Array<{
      opKey: string;
      kind: string;
      physicalDeviceId: string;
      phoneE164: string;
      apartment: string;
      ok: boolean;
    }> = [];

    for (const op of plan.operations) {
      const list = [...(usersByDevice[op.physicalDeviceId] ?? [])];
      if (op.kind === 'add') {
        list.push({
          id: op.remoteUserId,
          firstname: op.firstname,
          lastname: op.lastname,
          admin: false,
          output1: op.desiredOutput1,
          output2: op.desiredOutput2,
          dialToOpen: true,
        });
        usersByDevice[op.physicalDeviceId] = list;
        added++;
      } else if (op.kind === 'update') {
        const idx = list.findIndex((u) => u.id === op.remoteUserId);
        if (idx >= 0) {
          list[idx] = {
            ...list[idx],
            firstname: op.firstname,
            lastname: op.lastname,
            output1: op.desiredOutput1,
            output2: op.desiredOutput2,
          };
          usersByDevice[op.physicalDeviceId] = list;
        }
        updated++;
      } else if (op.kind === 'remove') {
        usersByDevice[op.physicalDeviceId] = list.filter((u) => u.id !== op.remoteUserId);
        removed++;
      } else {
        reconciled++;
      }

      for (const cid of op.activateCredentialIds) {
        const c = (db.accessCredentials ?? []).find((x) => x.credential_id === cid);
        if (c) {
          c.status = 'active';
          c.external_ref = `palgate:${op.physicalDeviceId}:${op.remoteUserId}`;
          c.provisioned_at = nowIso;
          c.provisioned_by = current.resident_id;
        }
      }
      for (const cid of op.revokeCredentialIds) {
        const c = (db.accessCredentials ?? []).find((x) => x.credential_id === cid);
        if (c) {
          c.status = 'revoked';
          c.revoked_at = nowIso;
        }
      }
      results.push({
        opKey: op.opKey,
        kind: op.kind,
        physicalDeviceId: op.physicalDeviceId,
        phoneE164: op.phoneE164,
        apartment: op.apartment,
        ok: true,
      });
    }

    db.palgateUsersByDevice = usersByDevice;
    db.auditLogs = db.auditLogs ?? [];
    db.auditLogs.push({
      timestamp: nowIso,
      actor_id: current.resident_id,
      action: 'PALGATE_SYNC_COMPLETED',
      booking_id: gateId === 'all' ? 'PALGATE-SYNC' : gateId,
      status: 'ok',
      details: `mode=demo added=${added} updated=${updated} removed=${removed} reconciled=${reconciled} failed=0`,
    });
    saveDb(db);

    return jsonResponse({
      ok: true,
      statusCode: 200,
      mode: 'demo',
      counts: { added, updated, removed, reconciled, failed: 0, remaining: 0 },
      results,
      partial: false,
      durationMs: 12,
    });
  }

  if (pathname === '/api/admin/apartments/import' && method === 'POST') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'Forbidden' }, 403);
    const body = JSON.parse(String(init?.body || '{}')) as { apartments?: Apartment[] };
    db.apartments = db.apartments ?? [];
    let added = 0;
    for (const a of body.apartments ?? []) {
      if (!db.apartments.some((x) => x.apartment_id === a.apartment_id)) {
        db.apartments.push({
          ...a,
          occupancy_status: 'unregistered',
          max_parking_phones: 2,
          max_parking_plates: 2,
          intercom_display_name: '',
          max_intercom_phones: 2,
          notes: '',
          updated_at: new Date().toISOString(),
        });
        added++;
      }
    }
    saveDb(db);
    return jsonResponse({ ok: true, added, updated: 0, total: db.apartments.length });
  }

  // --- RESOURCES (CHAIRS & FRIDGE) ---
  if (pathname === '/api/resources' && method === 'GET') {
    const now = new Date();
    const nowMs = now.getTime();
    const next24hMs = nowMs + 24 * 60 * 60 * 1000;
    const allLoans = db.resourceLoans ?? [];
    const activeLoans: PublicResourceLoanEvent[] = allLoans
      .filter((l) => isLoanActive(l))
      .map((l) => {
        const isMine = Boolean(
          current &&
            (l.resident_id === current.resident_id || l.apartment === current.apartment)
        );
        const showApt = isMine || current?.role === 'admin' || db.settings.show_apartment_on_calendar;
        return {
          loan_id: l.loan_id,
          resource_type: l.resource_type,
          quantity: l.quantity,
          kosher_tag: l.kosher_tag,
          pickup_date: l.pickup_date,
          pickup_time: l.pickup_time,
          return_date: l.return_date,
          return_time: l.return_time,
          start_iso: l.start_iso,
          end_iso: l.end_iso,
          status: l.status,
          overdue: isLoanOverdue(l, now),
          apartment: showApt ? l.apartment : undefined,
          is_mine: isMine,
        };
      });

    const clubroomBusy: PublicCalendarEvent[] = db.bookings
      .filter((b) => (b.status === 'confirmed' || b.status === 'pending') && Date.parse(b.end_iso) > nowMs)
      .map((b) => {
        const isMine = Boolean(current && b.resident_id === current.resident_id);
        const showApt = isMine || current?.role === 'admin' || db.settings.show_apartment_on_calendar;
        return {
          booking_id: b.booking_id,
          date: b.date,
          end_date: getBookingEndDate(b),
          start_time: b.start_time,
          end_time: b.end_time,
          start_iso: b.start_iso,
          end_iso: b.end_iso,
          status: b.status,
          label: isMine
            ? `ההזמנה שלך (דירה ${b.apartment})`
            : showApt
              ? `שמור · דירה ${b.apartment}`
              : 'אירוע במועדון',
          is_mine: isMine,
          apartment: showApt ? b.apartment : undefined,
        };
      });

    const myLoans = current
      ? allLoans
          .filter(
            (l) => l.resident_id === current.resident_id || l.apartment === current.apartment
          )
          .sort((a, b) => b.start_iso.localeCompare(a.start_iso))
          .map((l) => ({
            ...l,
            nuki_pickup_code: isLoanActive(l) ? l.nuki_pickup_code : '',
            nuki_return_code: isLoanActive(l) ? l.nuki_return_code : '',
          }))
      : [];

    const chairsUsedNow = computePeakResourceUsage({
      resourceType: 'chairs',
      windowStartMs: nowMs,
      windowEndMs: next24hMs,
      loans: allLoans,
      bookings: db.bookings,
      settings: db.settings,
      now,
    });
    const fridgeUsedNow = computePeakResourceUsage({
      resourceType: 'fridge',
      windowStartMs: nowMs,
      windowEndMs: next24hMs,
      loans: allLoans,
      bookings: db.bookings,
      settings: db.settings,
      now,
    });

    return jsonResponse({
      settings: {
        module_resources_enabled: db.settings.module_resources_enabled,
        chairs_total_inventory: db.settings.chairs_total_inventory,
        chairs_reserved_for_clubroom: db.settings.chairs_reserved_for_clubroom,
        chairs_max_per_apartment: db.settings.chairs_max_per_apartment,
        chairs_max_loan_hours: db.settings.chairs_max_loan_hours,
        fridge_max_concurrent_slots: db.settings.fridge_max_concurrent_slots,
        fridge_max_loan_hours: db.settings.fridge_max_loan_hours,
        resource_nuki_access_enabled:
          db.settings.resource_nuki_access_enabled && db.settings.nuki_mode === 'keypad_pin',
        resource_nuki_window_minutes: db.settings.resource_nuki_window_minutes,
        resource_handover_instructions: db.settings.resource_handover_instructions,
        buffer_before_minutes: db.settings.buffer_before_minutes,
        buffer_after_minutes: db.settings.buffer_after_minutes,
        max_advance_days: db.settings.max_advance_days,
        timezone: db.settings.timezone,
      },
      availability: {
        chairsAvailableNow: Math.max(0, db.settings.chairs_total_inventory - chairsUsedNow),
        chairsTotal: db.settings.chairs_total_inventory,
        fridgeAvailableNow: Math.max(0, db.settings.fridge_max_concurrent_slots - fridgeUsedNow),
        fridgeTotal: db.settings.fridge_max_concurrent_slots,
      },
      activeLoans,
      clubroomBusy,
      myLoans,
    });
  }

  if (pathname === '/api/resources' && method === 'POST') {
    if (!current) {
      return jsonResponse({ error: 'יש להתחבר כדי לשאול כיסאות או לשריין שימוש במקרר.' }, 401);
    }
    const eligible =
      current.role === 'admin' ||
      current.clubroom_enabled !== false ||
      (current.occupancy_role === 'non_resident_owner' &&
        db.settings.allow_non_resident_owner_clubroom);
    if (!eligible) {
      return jsonResponse({ error: 'גישת מועדון הדיירים אינה פעילה עבור חשבון זה.' }, 403);
    }
    const body = JSON.parse(String(init?.body || '{}')) as {
      resource_type: ResourceType;
      quantity?: number;
      kosher_tag?: FridgeKosherTag;
      pickup_date: string;
      pickup_time: string;
      return_date: string;
      return_time: string;
      notes?: string;
      accepted_fridge_rules?: boolean;
    };
    const allLoans = db.resourceLoans ?? [];
    const validation = validateResourceLoanCandidate(
      {
        resource_type: body.resource_type,
        quantity: body.resource_type === 'fridge' ? 1 : Number(body.quantity || 1),
        kosher_tag: body.resource_type === 'fridge' ? body.kosher_tag || '' : '',
        pickup_date: body.pickup_date,
        pickup_time: body.pickup_time,
        return_date: body.return_date,
        return_time: body.return_time,
        notes: body.notes || '',
        accepted_fridge_rules: body.accepted_fridge_rules,
        apartment: current.apartment,
        isAdmin: current.role === 'admin',
        clubroomEnabled: eligible,
      },
      allLoans,
      db.bookings,
      db.settings,
      new Date()
    );
    if (!validation.valid || !validation.start_iso || !validation.end_iso) {
      return jsonResponse(
        {
          error: validation.error || 'לא ניתן להשלים את הבקשה.',
          clubroomOverlaps: validation.clubroomOverlaps,
        },
        409
      );
    }

    const nowIso = new Date().toISOString();
    const nukiOn =
      db.settings.resource_nuki_access_enabled && db.settings.nuki_mode === 'keypad_pin';
    const loan: ResourceLoan = {
      loan_id: `LN-${body.pickup_date.replace(/-/g, '')}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`,
      resource_type: body.resource_type,
      resident_id: current.resident_id,
      apartment: current.apartment,
      resident_name: current.full_name,
      quantity: body.resource_type === 'fridge' ? 1 : Number(body.quantity || 1),
      kosher_tag: body.resource_type === 'fridge' ? body.kosher_tag || '' : '',
      pickup_date: body.pickup_date,
      pickup_time: body.pickup_time,
      return_date: body.return_date,
      return_time: body.return_time,
      start_iso: validation.start_iso,
      end_iso: validation.end_iso,
      status: 'confirmed',
      notes: (body.notes || '').trim().slice(0, 250),
      nuki_pickup_auth_id: nukiOn ? `demo-res-p-${Date.now()}` : '',
      nuki_pickup_code: nukiOn ? generateDemoNukiPin() : '',
      nuki_pickup_status: nukiOn ? 'issued' : 'not_required',
      nuki_return_auth_id: nukiOn ? `demo-res-r-${Date.now()}` : '',
      nuki_return_code: nukiOn ? generateDemoNukiPin() : '',
      nuki_return_status: nukiOn ? 'issued' : 'not_required',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: nowIso,
      updated_at: nowIso,
      admin_notes: '',
    };
    db.resourceLoans = [loan, ...allLoans];
    saveDb(db);
    return jsonResponse(
      {
        ok: true,
        loan,
        warnings: validation.warnings ?? [],
        clubroomOverlaps: validation.clubroomOverlaps ?? [],
      },
      201
    );
  }

  const singleResourceMatch = /^\/api\/resources\/([^/]+)$/.exec(pathname);
  if (singleResourceMatch && method === 'PATCH') {
    if (!current) return jsonResponse({ error: 'יש להתחבר תחילה.' }, 401);
    const loanId = decodeURIComponent(singleResourceMatch[1]);
    const loan = (db.resourceLoans ?? []).find((l) => l.loan_id === loanId);
    if (!loan) return jsonResponse({ error: 'הבקשה לא נמצאה.' }, 404);
    const ownsLoan =
      current.role === 'admin' ||
      loan.resident_id === current.resident_id ||
      loan.apartment === current.apartment;
    if (!ownsLoan) return jsonResponse({ error: 'אין הרשאה לעדכן בקשה זו.' }, 403);
    if (!isLoanActive(loan)) {
      return jsonResponse({ error: 'הבקשה כבר הוחזרה או בוטלה.' }, 409);
    }

    const body = JSON.parse(String(init?.body || '{}')) as {
      action?: 'cancel' | 'mark_returned';
      return_note?: string;
    };
    const nowIso = new Date().toISOString();
    if (body.action === 'cancel') {
      loan.status = 'cancelled';
      if (loan.nuki_pickup_status === 'issued' || loan.nuki_pickup_status === 'scheduled') {
        loan.nuki_pickup_status = 'revoked';
      }
      if (loan.nuki_return_status === 'issued' || loan.nuki_return_status === 'scheduled') {
        loan.nuki_return_status = 'revoked';
      }
      loan.nuki_pickup_code = '';
      loan.nuki_return_code = '';
      loan.updated_at = nowIso;
    } else if (body.action === 'mark_returned') {
      loan.status = 'returned';
      loan.returned_at = nowIso;
      loan.returned_by = current.resident_id;
      const note = (body.return_note || '').trim().slice(0, 250);
      if (note) {
        loan.admin_notes = [loan.admin_notes, note].filter(Boolean).join(' | ');
      }
      if (loan.nuki_pickup_status === 'issued' || loan.nuki_pickup_status === 'scheduled') {
        loan.nuki_pickup_status = 'revoked';
      }
      if (loan.nuki_return_status === 'issued' || loan.nuki_return_status === 'scheduled') {
        loan.nuki_return_status = 'revoked';
      }
      loan.nuki_pickup_code = '';
      loan.nuki_return_code = '';
      loan.updated_at = nowIso;
    } else {
      return jsonResponse({ error: 'פעולה לא חוקית.' }, 400);
    }
    saveDb(db);
    return jsonResponse({
      ok: true,
      loan: {
        ...loan,
        admin_notes: current.role === 'admin' ? loan.admin_notes : '',
      },
    });
  }

  if (pathname === '/api/cron/sync') {
    return jsonResponse({
      ok: true,
      summary: {
        scheduledInvitesIssued: 0,
        postBookingRemindersSent: 0,
        overduePhotosFlagged: 0,
        expiredNukiCleanedUp: 0,
        bookingsCompleted: 0,
        leaseWarningsSent: 0,
        proofsPurged: 0,
        resourceNukiIssued: 0,
        resourceNukiCleanedUp: 0,
        resourceOverdueAlertsSent: 0,
      },
    });
  }

  return jsonResponse({ error: `Unsupported demo endpoint: ${method} ${pathname}` }, 404);
}

export function getStaticRulesPdfUrl(basePath: string): string {
  const db = loadDb();
  if (db.rulesPdfDataUrl) return db.rulesPdfDataUrl;
  return `${basePath}/sample-rules.pdf`;
}
