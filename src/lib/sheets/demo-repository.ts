import fs from 'fs';
import path from 'path';
import { normalizeIdentifier } from '@/lib/auth/otp';
import type { DataRepository } from '@/lib/sheets/types';
import type {
  AccessCredential,
  Apartment,
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  RegistrationRequest,
  Resident,
  ResourceLoan,
} from '@/lib/types';
import { DEFAULT_CHECKPOINTS, DEFAULT_SETTINGS } from '@/lib/types';

interface DemoStore {
  settings: BuildingSettings;
  residents: Resident[];
  bookings: Booking[];
  checkpoints: PhotoCheckpoint[];
  photos: InspectionPhoto[];
  texts?: Record<string, string>;
  audit: AuditLogEntry[];
  apartmentStats?: ApartmentStatsSheetRow[];
  apartments?: Apartment[];
  accessCredentials?: AccessCredential[];
  registrationRequests?: RegistrationRequest[];
  resourceLoans?: ResourceLoan[];
}

const DEMO_DIR = path.join(process.cwd(), '.demo-data');
const DEMO_FILE = path.join(DEMO_DIR, 'store.json');

function buildDemoApartments(nowIso: string): Apartment[] {
  return [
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
      notes: 'מושכרת לעומר שפירא',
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
  ];
}

function buildDemoCredentials(nowIso: string): AccessCredential[] {
  return [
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
      gate_id: 'GATE-MAIN',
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
      credential_id: 'ACC-DEMO-5',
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
      label: 'גיא מזרחי (שוכר קודם)',
      parking_spot: 'P-21',
      status: 'pending_revocation',
      external_ref: '',
      requested_at: nowIso,
      provisioned_at: nowIso,
      provisioned_by: 'RES-ADMIN',
      revoked_at: '',
      notes: 'סיום שכירות — יש להסיר מ-PalGate',
    },
  ];
}

function buildDemoRequests(nowIso: string): RegistrationRequest[] {
  return [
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
  ];
}

function buildInitialDemoStore(): DemoStore {
  const today = new Date();
  const formatDate = (d: Date) => d.toISOString().slice(0, 10);
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
  const nextWeek = new Date(today.getTime() + 4 * 24 * 60 * 60 * 1000);
  const tenDaysAgo = new Date(today.getTime() - 10 * 24 * 60 * 60 * 1000);
  const fiveDaysAgo = new Date(today.getTime() - 5 * 24 * 60 * 60 * 1000);
  const nextYear = new Date(today.getTime() + 240 * 24 * 60 * 60 * 1000);

  const tomorrowDate = formatDate(tomorrow);
  const nextWeekDate = formatDate(nextWeek);
  const tenDaysAgoDate = formatDate(tenDaysAgo);
  const fiveDaysAgoDate = formatDate(fiveDaysAgo);
  const nowIso = today.toISOString();

  const demoGates = JSON.parse(DEFAULT_SETTINGS.access_gates_json).map(
    (g: { gate_id: string; palgate_device_id?: string; relay?: string }) => {
      if (g.gate_id === 'GATE-MAIN') return { ...g, palgate_device_id: 'PAL-DEMO-CTRL-1', relay: '1' };
      if (g.gate_id === 'GATE-L1') return { ...g, palgate_device_id: 'PAL-DEMO-CTRL-1', relay: '2' };
      if (g.gate_id === 'GATE-L2') return { ...g, palgate_device_id: 'PAL-DEMO-CTRL-2', relay: '1' };
      return g;
    }
  );

  return {
    settings: {
      ...DEFAULT_SETTINGS,
      access_gates_json: JSON.stringify(demoGates),
      hub_announcement_text:
        'מעדכנים את רשימת הטלפונים בשערי החניה (PalGate) — נא לוודא שפרטי הדירה מעודכנים תחת ״הדירה שלי״.',
    },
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
        updated_at: nowIso,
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
        updated_at: nowIso,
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
        lease_start_date: formatDate(tenDaysAgo),
        lease_end_date: formatDate(nextYear),
        verified_by: 'owner:RES-OWNER-7',
        updated_at: nowIso,
      },
      {
        resident_id: 'RES-OWNER-7',
        full_name: 'אבי גולד',
        apartment: '7ג',
        email: 'avi.owner@oakwood.house',
        phone_e164: '+972505555555',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'בעל דירה (משכיר)',
        occupancy_role: 'non_resident_owner',
        clubroom_enabled: false,
        updated_at: nowIso,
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
        updated_at: nowIso,
      },
    ],
    bookings: [
      {
        booking_id: `BK-${tomorrowDate.replace(/-/g, '')}-DEMO1`,
        resident_id: 'RES-001',
        apartment: '4ב',
        resident_name: 'דנה כהן',
        date: tomorrowDate,
        start_time: '18:00',
        end_time: '21:00',
        start_iso: `${tomorrowDate}T16:00:00.000Z`,
        end_iso: `${tomorrowDate}T19:00:00.000Z`,
        event_title: 'ארוחת יום הולדת משפחתית',
        guests_count: 14,
        status: 'confirmed',
        nuki_auth_id: 'mock-auth-demo-1',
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
        booking_id: `BK-${nextWeekDate.replace(/-/g, '')}-DEMO2`,
        resident_id: 'RES-002',
        apartment: '7ג',
        resident_name: 'עומר שפירא',
        date: nextWeekDate,
        start_time: '16:00',
        end_time: '19:30',
        start_iso: `${nextWeekDate}T14:00:00.000Z`,
        end_iso: `${nextWeekDate}T17:30:00.000Z`,
        event_title: 'מפגש ילדים ומשחקי קופסה',
        guests_count: 10,
        status: 'confirmed',
        nuki_auth_id: 'mock-auth-demo-2',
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
    audit: [
      {
        timestamp: nowIso,
        actor_id: 'SYSTEM',
        action: 'DEMO_INIT',
        booking_id: '',
        status: 'ok',
        details: 'Initialized local demo dataset',
      },
    ],
    apartments: buildDemoApartments(nowIso),
    accessCredentials: buildDemoCredentials(nowIso),
    registrationRequests: buildDemoRequests(nowIso),
    resourceLoans: buildDemoResourceLoans(nowIso),
  };
}

function buildDemoResourceLoans(nowIso: string): ResourceLoan[] {
  const now = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const tomorrow = fmt(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  const inThreeDays = fmt(new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000));
  const inTwoDays = fmt(new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000));
  return [
    {
      loan_id: 'LN-DEMO-CHAIRS-1',
      resource_type: 'chairs',
      resident_id: 'RES-002',
      apartment: '7ג',
      resident_name: 'עומר שפירא',
      quantity: 10,
      kosher_tag: '',
      pickup_date: tomorrow,
      pickup_time: '13:00',
      return_date: inThreeDays,
      return_time: '10:00',
      start_iso: new Date(`${tomorrow}T11:00:00.000Z`).toISOString(),
      end_iso: new Date(`${inThreeDays}T08:00:00.000Z`).toISOString(),
      status: 'confirmed',
      notes: 'ארוחת שבת משפחתית בדירה',
      admin_notes: '',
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
    },
    {
      loan_id: 'LN-DEMO-FRIDGE-1',
      resource_type: 'fridge',
      resident_id: 'RES-003',
      apartment: '9ד',
      resident_name: 'נועה ברק',
      quantity: 1,
      kosher_tag: 'dairy',
      pickup_date: tomorrow,
      pickup_time: '15:00',
      return_date: inTwoDays,
      return_time: '19:00',
      start_iso: new Date(`${tomorrow}T13:00:00.000Z`).toISOString(),
      end_iso: new Date(`${inTwoDays}T17:00:00.000Z`).toISOString(),
      status: 'confirmed',
      notes: 'עוגת גבינה ומגשי גבינות לאירוח',
      admin_notes: '',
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
    },
  ];
}

export class DemoFileRepository implements DataRepository {
  private load(): DemoStore {
    if (!fs.existsSync(DEMO_FILE)) {
      const initial = buildInitialDemoStore();
      this.save(initial);
      return initial;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(DEMO_FILE, 'utf8')) as DemoStore;
      let dirty = false;
      const nowIso = new Date().toISOString();
      const mergedSettings: BuildingSettings = {
        ...DEFAULT_SETTINGS,
        ...(parsed.settings ?? {}),
      };
      if (
        !parsed.settings ||
        Object.keys(DEFAULT_SETTINGS).some(
          (k) => (parsed.settings as unknown as Record<string, unknown>)[k] === undefined
        )
      ) {
        parsed.settings = mergedSettings;
        dirty = true;
      }
      if (Array.isArray(parsed.residents)) {
        for (const r of parsed.residents) {
          if (!r.occupancy_role) {
            r.occupancy_role = 'owner_resident';
            dirty = true;
          }
          if (r.clubroom_enabled === undefined) {
            r.clubroom_enabled = r.occupancy_role !== 'non_resident_owner';
            dirty = true;
          }
        }
      }
      if (!parsed.apartments) {
        parsed.apartments = buildDemoApartments(nowIso);
        dirty = true;
      }
      if (!parsed.accessCredentials) {
        parsed.accessCredentials = buildDemoCredentials(nowIso);
        dirty = true;
      }
      if (!parsed.registrationRequests) {
        parsed.registrationRequests = buildDemoRequests(nowIso);
        dirty = true;
      }
      if (!parsed.resourceLoans) {
        parsed.resourceLoans = buildDemoResourceLoans(nowIso);
        dirty = true;
      }
      if (dirty) this.save(parsed);
      return parsed;
    } catch {
      const initial = buildInitialDemoStore();
      this.save(initial);
      return initial;
    }
  }

  private save(store: DemoStore): void {
    if (!fs.existsSync(DEMO_DIR)) {
      fs.mkdirSync(DEMO_DIR, { recursive: true });
    }
    fs.writeFileSync(DEMO_FILE, JSON.stringify(store, null, 2), 'utf8');
  }

  async getSettings(): Promise<BuildingSettings> {
    return this.load().settings;
  }

  async updateSettings(partial: Partial<BuildingSettings>): Promise<BuildingSettings> {
    const store = this.load();
    store.settings = { ...store.settings, ...partial };
    this.save(store);
    return store.settings;
  }

  async listResidents(): Promise<Resident[]> {
    return this.load().residents;
  }

  async findResidentById(residentId: string): Promise<Resident | null> {
    return this.load().residents.find((r) => r.resident_id === residentId) ?? null;
  }

  async findResidentsByIdentifier(identifier: string): Promise<Resident[]> {
    const normalized = normalizeIdentifier(identifier);
    return this.load().residents.filter((r) => {
      if (normalized.kind === 'email') {
        return r.email.toLowerCase() === normalized.value;
      }
      return normalizeIdentifier(r.phone_e164).value === normalized.value;
    });
  }

  async findResidentByIdentifier(identifier: string): Promise<Resident | null> {
    const matches = await this.findResidentsByIdentifier(identifier);
    return matches.find((r) => r.status === 'active') ?? matches[0] ?? null;
  }

  async upsertResident(resident: Resident): Promise<Resident> {
    const store = this.load();
    const idx = store.residents.findIndex((r) => r.resident_id === resident.resident_id);
    if (idx === -1) store.residents.push(resident);
    else store.residents[idx] = resident;
    this.save(store);
    return resident;
  }

  async listBookings(): Promise<Booking[]> {
    return this.load().bookings;
  }

  async findBookingById(bookingId: string): Promise<Booking | null> {
    return this.load().bookings.find((b) => b.booking_id === bookingId) ?? null;
  }

  async createBooking(booking: Booking): Promise<Booking> {
    const store = this.load();
    store.bookings.push(booking);
    this.save(store);
    return booking;
  }

  async updateBooking(bookingId: string, patch: Partial<Booking>): Promise<Booking> {
    const store = this.load();
    const idx = store.bookings.findIndex((b) => b.booking_id === bookingId);
    if (idx === -1) throw new Error(`Booking not found: ${bookingId}`);
    store.bookings[idx] = {
      ...store.bookings[idx],
      ...patch,
      updated_at: new Date().toISOString(),
    };
    this.save(store);
    return store.bookings[idx];
  }

  async listCheckpoints(): Promise<PhotoCheckpoint[]> {
    return [...this.load().checkpoints].sort((a, b) => a.sort_order - b.sort_order);
  }

  async saveCheckpoints(checkpoints: PhotoCheckpoint[]): Promise<PhotoCheckpoint[]> {
    const store = this.load();
    store.checkpoints = [...checkpoints].sort((a, b) => a.sort_order - b.sort_order);
    this.save(store);
    return store.checkpoints;
  }

  async listPhotos(bookingId?: string): Promise<InspectionPhoto[]> {
    const photos = this.load().photos;
    return bookingId ? photos.filter((p) => p.booking_id === bookingId) : photos;
  }

  async findPhotoById(photoId: string): Promise<InspectionPhoto | null> {
    return this.load().photos.find((p) => p.photo_id === photoId) ?? null;
  }

  async upsertPhoto(photo: InspectionPhoto): Promise<InspectionPhoto> {
    const store = this.load();
    const idx = store.photos.findIndex(
      (p) =>
        p.booking_id === photo.booking_id &&
        p.checkpoint_id === photo.checkpoint_id &&
        p.stage === photo.stage
    );
    if (idx === -1) store.photos.push(photo);
    else store.photos[idx] = photo;
    this.save(store);
    return photo;
  }

  async updatePhotoReview(
    photoId: string,
    status: InspectionPhoto['admin_review_status']
  ): Promise<InspectionPhoto> {
    const store = this.load();
    const idx = store.photos.findIndex((p) => p.photo_id === photoId);
    if (idx === -1) throw new Error(`Photo not found: ${photoId}`);
    store.photos[idx] = { ...store.photos[idx], admin_review_status: status };
    this.save(store);
    return store.photos[idx];
  }

  async getTexts(): Promise<Record<string, string>> {
    return { ...(this.load().texts ?? {}) };
  }

  async saveTexts(texts: Record<string, string>): Promise<Record<string, string>> {
    const store = this.load();
    store.texts = { ...texts };
    this.save(store);
    return store.texts;
  }

  async appendAudit(entry: AuditLogEntry): Promise<void> {
    const store = this.load();
    store.audit.push(entry);
    if (store.audit.length > 500) {
      store.audit = store.audit.slice(-500);
    }
    this.save(store);
  }

  async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    return [...this.load().audit].slice(-limit).reverse();
  }

  async saveApartmentStats(rows: ApartmentStatsSheetRow[]): Promise<void> {
    const store = this.load();
    store.apartmentStats = rows;
    this.save(store);
  }

  async listApartments(): Promise<Apartment[]> {
    return this.load().apartments ?? [];
  }

  async findApartmentById(apartmentId: string): Promise<Apartment | null> {
    return (this.load().apartments ?? []).find((a) => a.apartment_id === apartmentId) ?? null;
  }

  async upsertApartment(apartment: Apartment): Promise<Apartment> {
    const store = this.load();
    store.apartments = store.apartments ?? [];
    const updated: Apartment = { ...apartment, updated_at: new Date().toISOString() };
    const idx = store.apartments.findIndex((a) => a.apartment_id === apartment.apartment_id);
    if (idx === -1) store.apartments.push(updated);
    else store.apartments[idx] = updated;
    this.save(store);
    return updated;
  }

  async saveApartments(apartments: Apartment[]): Promise<Apartment[]> {
    const store = this.load();
    const now = new Date().toISOString();
    store.apartments = apartments.map((a) => ({ ...a, updated_at: a.updated_at || now }));
    this.save(store);
    return store.apartments;
  }

  async listAccessCredentials(filter?: {
    apartment?: string;
    residentId?: string;
    gateId?: string;
  }): Promise<AccessCredential[]> {
    const all = this.load().accessCredentials ?? [];
    if (!filter) return all;
    return all.filter((c) => {
      if (filter.apartment && c.apartment !== filter.apartment) return false;
      if (filter.residentId && c.resident_id !== filter.residentId) return false;
      if (filter.gateId && c.gate_id !== filter.gateId) return false;
      return true;
    });
  }

  async findAccessCredentialById(credentialId: string): Promise<AccessCredential | null> {
    return (
      (this.load().accessCredentials ?? []).find((c) => c.credential_id === credentialId) ?? null
    );
  }

  async upsertAccessCredential(credential: AccessCredential): Promise<AccessCredential> {
    const store = this.load();
    store.accessCredentials = store.accessCredentials ?? [];
    const idx = store.accessCredentials.findIndex(
      (c) => c.credential_id === credential.credential_id
    );
    if (idx === -1) store.accessCredentials.push(credential);
    else store.accessCredentials[idx] = credential;
    this.save(store);
    return credential;
  }

  async appendAccessCredentials(credentials: AccessCredential[]): Promise<AccessCredential[]> {
    if (credentials.length === 0) return [];
    const store = this.load();
    store.accessCredentials = store.accessCredentials ?? [];
    store.accessCredentials.push(...credentials);
    this.save(store);
    return credentials;
  }

  async batchUpdateAccessCredentials(credentials: AccessCredential[]): Promise<void> {
    if (credentials.length === 0) return;
    const store = this.load();
    store.accessCredentials = store.accessCredentials ?? [];
    for (const cred of credentials) {
      const idx = store.accessCredentials.findIndex((c) => c.credential_id === cred.credential_id);
      if (idx === -1) store.accessCredentials.push(cred);
      else store.accessCredentials[idx] = cred;
    }
    this.save(store);
  }

  async listRegistrationRequests(): Promise<RegistrationRequest[]> {
    return this.load().registrationRequests ?? [];
  }

  async findRegistrationRequestById(requestId: string): Promise<RegistrationRequest | null> {
    return (
      (this.load().registrationRequests ?? []).find((r) => r.request_id === requestId) ?? null
    );
  }

  async upsertRegistrationRequest(request: RegistrationRequest): Promise<RegistrationRequest> {
    const store = this.load();
    store.registrationRequests = store.registrationRequests ?? [];
    const updated: RegistrationRequest = { ...request, updated_at: new Date().toISOString() };
    const idx = store.registrationRequests.findIndex((r) => r.request_id === request.request_id);
    if (idx === -1) store.registrationRequests.push(updated);
    else store.registrationRequests[idx] = updated;
    this.save(store);
    return updated;
  }

  async listResourceLoans(): Promise<ResourceLoan[]> {
    return this.load().resourceLoans ?? [];
  }

  async findResourceLoanById(loanId: string): Promise<ResourceLoan | null> {
    return (this.load().resourceLoans ?? []).find((l) => l.loan_id === loanId) ?? null;
  }

  async createResourceLoan(loan: ResourceLoan): Promise<ResourceLoan> {
    const store = this.load();
    store.resourceLoans = store.resourceLoans ?? [];
    store.resourceLoans.push(loan);
    this.save(store);
    return loan;
  }

  async updateResourceLoan(loanId: string, patch: Partial<ResourceLoan>): Promise<ResourceLoan> {
    const store = this.load();
    store.resourceLoans = store.resourceLoans ?? [];
    const idx = store.resourceLoans.findIndex((l) => l.loan_id === loanId);
    if (idx === -1) throw new Error(`Resource loan not found: ${loanId}`);
    const updated: ResourceLoan = {
      ...store.resourceLoans[idx],
      ...patch,
      updated_at: new Date().toISOString(),
    };
    store.resourceLoans[idx] = updated;
    this.save(store);
    return updated;
  }
}
