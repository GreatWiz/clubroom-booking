import fs from 'fs';
import path from 'path';
import { normalizeIdentifier } from '@/lib/auth/otp';
import type { DataRepository } from '@/lib/sheets/types';
import type {
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  Resident,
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
}

const DEMO_DIR = path.join(process.cwd(), '.demo-data');
const DEMO_FILE = path.join(DEMO_DIR, 'store.json');

function buildInitialDemoStore(): DemoStore {
  const today = new Date();
  const formatDate = (d: Date) => d.toISOString().slice(0, 10);
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
  const nextWeek = new Date(today.getTime() + 4 * 24 * 60 * 60 * 1000);
  const tenDaysAgo = new Date(today.getTime() - 10 * 24 * 60 * 60 * 1000);
  const fiveDaysAgo = new Date(today.getTime() - 5 * 24 * 60 * 60 * 1000);

  const tomorrowDate = formatDate(tomorrow);
  const nextWeekDate = formatDate(nextWeek);
  const tenDaysAgoDate = formatDate(tenDaysAgo);
  const fiveDaysAgoDate = formatDate(fiveDaysAgo);
  const nowIso = today.toISOString();

  return {
    settings: { ...DEFAULT_SETTINGS },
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
  };
}

export class DemoFileRepository implements DataRepository {
  private load(): DemoStore {
    if (!fs.existsSync(DEMO_FILE)) {
      const initial = buildInitialDemoStore();
      this.save(initial);
      return initial;
    }
    try {
      return JSON.parse(fs.readFileSync(DEMO_FILE, 'utf8')) as DemoStore;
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

  async findResidentByIdentifier(identifier: string): Promise<Resident | null> {
    const normalized = normalizeIdentifier(identifier);
    return (
      this.load().residents.find((r) => {
        if (normalized.kind === 'email') {
          return r.email.toLowerCase() === normalized.value;
        }
        return normalizeIdentifier(r.phone_e164).value === normalized.value;
      }) ?? null
    );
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
}
