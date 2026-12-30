import type { DataRepository } from '@/lib/sheets/types';
import {
  DEFAULT_CHECKPOINTS,
  DEFAULT_SETTINGS,
  type AccessCredential,
  type Apartment,
  type ApartmentStatsSheetRow,
  type AuditLogEntry,
  type Booking,
  type BuildingSettings,
  type InspectionPhoto,
  type PhotoCheckpoint,
  type RegistrationRequest,
  type Resident,
  type ResourceLoan,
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
      occupancy_role: 'owner_resident',
      clubroom_enabled: true,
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
      occupancy_role: 'owner_resident',
      clubroom_enabled: true,
    },
  ];
  bookings: Booking[] = [];
  checkpoints: PhotoCheckpoint[] = [...DEFAULT_CHECKPOINTS];
  photos: InspectionPhoto[] = [];
  audit: AuditLogEntry[] = [];
  apartmentStats: ApartmentStatsSheetRow[] = [];
  apartments: Apartment[] = [
    {
      apartment_id: '1A',
      entrance: 'ראשי',
      floor: '1',
      occupancy_status: 'owner_occupied',
      parking_spots: 'P-1',
      allowed_gates: ['GATE-MAIN', 'GATE-L1'],
      max_parking_phones: 2,
      max_parking_plates: 2,
      intercom_display_name: 'ועד הבית',
      max_intercom_phones: 2,
      notes: '',
      updated_at: '',
    },
    {
      apartment_id: '4B',
      entrance: 'ראשי',
      floor: '2',
      occupancy_status: 'owner_occupied',
      parking_spots: 'P-14',
      allowed_gates: ['GATE-MAIN', 'GATE-L1'],
      max_parking_phones: 2,
      max_parking_plates: 2,
      intercom_display_name: 'כהן',
      max_intercom_phones: 2,
      notes: '',
      updated_at: '',
    },
  ];
  accessCredentials: AccessCredential[] = [];
  registrationRequests: RegistrationRequest[] = [];

  async getSettings() { return this.settings; }
  async updateSettings(p: Partial<BuildingSettings>) {
    this.settings = { ...this.settings, ...p };
    return this.settings;
  }
  async listResidents() { return this.residents; }
  async findResidentById(id: string) { return this.residents.find((r) => r.resident_id === id) ?? null; }
  async findResidentsByIdentifier(id: string) {
    const trimmed = id.trim().toLowerCase();
    const digits = trimmed.replace(/[^\d+]/g, '');
    return this.residents.filter((r) => {
      if (trimmed.includes('@')) return r.email.toLowerCase() === trimmed;
      return r.phone_e164.replace(/[^\d+]/g, '') === digits;
    });
  }
  async findResidentByIdentifier(id: string) {
    const matches = await this.findResidentsByIdentifier(id);
    return matches.find((r) => r.status === 'active') ?? matches[0] ?? null;
  }
  async upsertResident(r: Resident) {
    const stamped = { ...r, updated_at: r.updated_at || new Date().toISOString() };
    const idx = this.residents.findIndex((x) => x.resident_id === stamped.resident_id);
    if (idx === -1) this.residents.push(stamped);
    else this.residents[idx] = stamped;
    return stamped;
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
  async listAuditLogs(limit = 50) { return this.audit.slice(-limit).reverse(); }
  async saveApartmentStats(rows: ApartmentStatsSheetRow[]) {
    this.apartmentStats = rows;
  }

  async listApartments() { return this.apartments; }
  async findApartmentById(id: string) {
    return this.apartments.find((a) => a.apartment_id === id) ?? null;
  }
  async upsertApartment(apt: Apartment) {
    const stamped = { ...apt, updated_at: new Date().toISOString() };
    const idx = this.apartments.findIndex((a) => a.apartment_id === stamped.apartment_id);
    if (idx === -1) this.apartments.push(stamped);
    else this.apartments[idx] = stamped;
    return stamped;
  }
  async saveApartments(apartments: Apartment[]) {
    this.apartments = apartments;
    return apartments;
  }

  async listAccessCredentials(filter?: {
    apartment?: string;
    residentId?: string;
    gateId?: string;
  }) {
    return this.accessCredentials.filter((c) => {
      if (filter?.apartment && c.apartment !== filter.apartment) return false;
      if (filter?.residentId && c.resident_id !== filter.residentId) return false;
      if (filter?.gateId && c.gate_id !== filter.gateId) return false;
      return true;
    });
  }
  async findAccessCredentialById(id: string) {
    return this.accessCredentials.find((c) => c.credential_id === id) ?? null;
  }
  async upsertAccessCredential(cred: AccessCredential) {
    const idx = this.accessCredentials.findIndex((c) => c.credential_id === cred.credential_id);
    if (idx === -1) this.accessCredentials.push(cred);
    else this.accessCredentials[idx] = cred;
    return cred;
  }
  async appendAccessCredentials(creds: AccessCredential[]) {
    this.accessCredentials.push(...creds);
    return creds;
  }
  async batchUpdateAccessCredentials(creds: AccessCredential[]) {
    for (const c of creds) {
      const idx = this.accessCredentials.findIndex((x) => x.credential_id === c.credential_id);
      if (idx === -1) this.accessCredentials.push(c);
      else this.accessCredentials[idx] = c;
    }
  }

  async listRegistrationRequests() { return this.registrationRequests; }
  async findRegistrationRequestById(id: string) {
    return this.registrationRequests.find((r) => r.request_id === id) ?? null;
  }
  async upsertRegistrationRequest(req: RegistrationRequest) {
    const stamped = { ...req, updated_at: new Date().toISOString() };
    const idx = this.registrationRequests.findIndex((r) => r.request_id === stamped.request_id);
    if (idx === -1) this.registrationRequests.push(stamped);
    else this.registrationRequests[idx] = stamped;
    return stamped;
  }

  resourceLoans: ResourceLoan[] = [];

  async listResourceLoans() { return this.resourceLoans; }
  async findResourceLoanById(id: string) {
    return this.resourceLoans.find((l) => l.loan_id === id) ?? null;
  }
  async createResourceLoan(loan: ResourceLoan) {
    this.resourceLoans.push(loan);
    return loan;
  }
  async updateResourceLoan(id: string, patch: Partial<ResourceLoan>) {
    const idx = this.resourceLoans.findIndex((l) => l.loan_id === id);
    if (idx === -1) throw new Error(`Resource loan not found: ${id}`);
    const updated = { ...this.resourceLoans[idx], ...patch, updated_at: new Date().toISOString() };
    this.resourceLoans[idx] = updated;
    return updated;
  }
}
