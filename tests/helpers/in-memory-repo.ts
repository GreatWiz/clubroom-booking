import type { DataRepository } from '@/lib/sheets/types';
import {
  DEFAULT_CHECKPOINTS,
  DEFAULT_SETTINGS,
  type ApartmentStatsSheetRow,
  type AuditLogEntry,
  type Booking,
  type BuildingSettings,
  type InspectionPhoto,
  type PhotoCheckpoint,
  type Resident,
} from '@/lib/types';

/** Shared in-memory DataRepository for Vitest service/flow tests. */
export class InMemoryRepo implements DataRepository {
  settings: BuildingSettings = { ...DEFAULT_SETTINGS };
  residents: Resident[] = [
    {
      resident_id: 'RES-ADMIN',
      full_name: 'Admin',
      apartment: '1A',
      email: 'admin@test.house',
      phone_e164: '+972501111111',
      role: 'admin',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
    },
    {
      resident_id: 'RES-001',
      full_name: 'Dana',
      apartment: '4B',
      email: 'dana@test.house',
      phone_e164: '+972502222222',
      role: 'resident',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
    },
  ];
  bookings: Booking[] = [];
  checkpoints: PhotoCheckpoint[] = [...DEFAULT_CHECKPOINTS];
  photos: InspectionPhoto[] = [];
  audit: AuditLogEntry[] = [];
  apartmentStats: ApartmentStatsSheetRow[] = [];

  async getSettings() { return this.settings; }
  async updateSettings(p: Partial<BuildingSettings>) {
    this.settings = { ...this.settings, ...p };
    return this.settings;
  }
  async listResidents() { return this.residents; }
  async findResidentById(id: string) { return this.residents.find((r) => r.resident_id === id) ?? null; }
  async findResidentByIdentifier(id: string) {
    return this.residents.find((r) => r.email === id.toLowerCase() || r.phone_e164 === id) ?? null;
  }
  async upsertResident(r: Resident) {
    const idx = this.residents.findIndex((x) => x.resident_id === r.resident_id);
    if (idx === -1) this.residents.push(r);
    else this.residents[idx] = r;
    return r;
  }
  async listBookings() { return this.bookings; }
  async findBookingById(id: string) { return this.bookings.find((b) => b.booking_id === id) ?? null; }
  async createBooking(b: Booking) {
    this.bookings.push(b);
    return b;
  }
  async updateBooking(id: string, patch: Partial<Booking>) {
    const idx = this.bookings.findIndex((b) => b.booking_id === id);
    this.bookings[idx] = { ...this.bookings[idx], ...patch };
    return this.bookings[idx];
  }
  async listCheckpoints() { return this.checkpoints; }
  async saveCheckpoints(c: PhotoCheckpoint[]) {
    this.checkpoints = c;
    return c;
  }
  async listPhotos(bookingId?: string) {
    return bookingId ? this.photos.filter((p) => p.booking_id === bookingId) : this.photos;
  }
  async findPhotoById(id: string) { return this.photos.find((p) => p.photo_id === id) ?? null; }
  async upsertPhoto(p: InspectionPhoto) {
    const idx = this.photos.findIndex(
      (x) => x.booking_id === p.booking_id && x.checkpoint_id === p.checkpoint_id && x.stage === p.stage
    );
    if (idx === -1) this.photos.push(p);
    else this.photos[idx] = p;
    return p;
  }
  async updatePhotoReview(id: string, status: InspectionPhoto['admin_review_status']) {
    const idx = this.photos.findIndex((p) => p.photo_id === id);
    this.photos[idx] = { ...this.photos[idx], admin_review_status: status };
    return this.photos[idx];
  }
  texts: Record<string, string> = {};
  async getTexts() { return this.texts; }
  async saveTexts(t: Record<string, string>) {
    this.texts = t;
    return this.texts;
  }
  async appendAudit(e: AuditLogEntry) { this.audit.push(e); }
  async listAuditLogs(limit = 50) { return this.audit.slice(-limit); }
  async saveApartmentStats(rows: ApartmentStatsSheetRow[]) {
    this.apartmentStats = rows;
  }
}
