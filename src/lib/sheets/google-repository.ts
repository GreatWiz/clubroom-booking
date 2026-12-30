import { google, sheets_v4 } from 'googleapis';
import { getConfig } from '@/lib/config';
import { normalizeIdentifier } from '@/lib/auth/otp';
import type { DataRepository } from '@/lib/sheets/types';
import {
  HEADERS,
  SHEET_TABS,
  apartmentStatsToRow,
  apartmentToRow,
  auditToRow,
  bookingToRow,
  checkpointToRow,
  credentialToRow,
  getTabLastCol,
  photoToRow,
  registrationRequestToRow,
  residentToRow,
  resourceLoanToRow,
  rowToApartment,
  rowToAudit,
  rowToBooking,
  rowToCheckpoint,
  rowToCredential,
  rowToPhoto,
  rowToRegistrationRequest,
  rowToResident,
  rowToResourceLoan,
  rowsToSettings,
  settingsToRows,
} from '@/lib/sheets/schema';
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

const CACHE_TTL_MS = 15_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export function createGoogleAuth(scopes: string[]) {
  const cfg = getConfig();
  if (!cfg.GOOGLE_SERVICE_ACCOUNT_EMAIL || !cfg.GOOGLE_PRIVATE_KEY) {
    throw new Error('Missing GOOGLE_SERVICE_ACCOUNT_EMAIL or GOOGLE_PRIVATE_KEY');
  }
  return new google.auth.JWT({
    email: cfg.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: cfg.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    scopes,
  });
}

export class GoogleSheetsRepository implements DataRepository {
  private sheets: sheets_v4.Sheets;
  private spreadsheetId: string;
  private cache = new Map<string, CacheEntry<unknown>>();
  private knownTabs = new Set<string>();
  private tabsMetaPromise: Promise<Set<string>> | null = null;

  constructor() {
    const cfg = getConfig();
    if (!cfg.GOOGLE_SPREADSHEET_ID) {
      throw new Error('Missing GOOGLE_SPREADSHEET_ID');
    }
    this.spreadsheetId = cfg.GOOGLE_SPREADSHEET_ID;
    const auth = createGoogleAuth(['https://www.googleapis.com/auth/spreadsheets']);
    this.sheets = google.sheets({ version: 'v4', auth });
  }

  private getCached<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private setCached<T>(key: string, value: T): void {
    this.cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  private invalidate(key: string): void {
    this.cache.delete(key);
  }

  private async readTab(tab: string): Promise<string[][]> {
    const res = await this.sheets.spreadsheets.values.get({
      spreadsheetId: this.spreadsheetId,
      range: `${tab}!A2:${getTabLastCol(tab)}`,
    });
    return (res.data.values as string[][] | undefined) ?? [];
  }

  /**
   * Batch-reads multiple tabs in a single Sheets API call (`spreadsheets.values.batchGet`)
   * to stay well below the ~60 reads/min service-account quota.
   */
  async batchReadTabs(tabs: string[]): Promise<Map<string, string[][]>> {
    const out = new Map<string, string[][]>();
    if (tabs.length === 0) return out;
    const res = await this.sheets.spreadsheets.values.batchGet({
      spreadsheetId: this.spreadsheetId,
      ranges: tabs.map((t) => `${t}!A2:${getTabLastCol(t)}`),
    });
    const ranges = res.data.valueRanges ?? [];
    tabs.forEach((tab, idx) => {
      out.set(tab, (ranges[idx]?.values as string[][] | undefined) ?? []);
    });
    return out;
  }

  /**
   * Primes per-instance caches for multiple known tabs in a single `values.batchGet` call.
   */
  async prefetchTabs(tabs: string[]): Promise<void> {
    const keyForTab = (tab: string): string | null => {
      switch (tab) {
        case SHEET_TABS.SETTINGS: return 'settings';
        case SHEET_TABS.RESIDENTS: return 'residents';
        case SHEET_TABS.BOOKINGS: return 'bookings';
        case SHEET_TABS.PHOTO_CHECKPOINTS: return 'checkpoints';
        case SHEET_TABS.INSPECTION_PHOTOS: return 'photos';
        case SHEET_TABS.APARTMENTS: return 'apartments';
        case SHEET_TABS.ACCESS_CREDENTIALS: return 'access_credentials';
        case SHEET_TABS.REGISTRATION_REQUESTS: return 'registration_requests';
        case SHEET_TABS.RESOURCE_LOANS: return 'resource_loans';
        default: return null;
      }
    };
    const missing = tabs.filter((t) => {
      const k = keyForTab(t);
      return k && !this.getCached(k);
    });
    if (missing.length === 0) return;

    const existing = await this.loadKnownTabs();
    const readable = missing.filter((t) => existing.has(t));
    if (readable.length === 0) return;

    try {
      const batch = await this.batchReadTabs(readable);
      for (const [tab, rows] of batch.entries()) {
        if (tab === SHEET_TABS.SETTINGS) this.setCached('settings', rowsToSettings(rows));
        else if (tab === SHEET_TABS.RESIDENTS) this.setCached('residents', rows.filter((r) => r[0]).map(rowToResident));
        else if (tab === SHEET_TABS.BOOKINGS) this.setCached('bookings', rows.filter((r) => r[0]).map(rowToBooking));
        else if (tab === SHEET_TABS.PHOTO_CHECKPOINTS) {
          const parsed = rows.filter((r) => r[0]).map(rowToCheckpoint).sort((a, b) => a.sort_order - b.sort_order);
          if (parsed.length > 0) this.setCached('checkpoints', parsed);
        }
        else if (tab === SHEET_TABS.INSPECTION_PHOTOS) this.setCached('photos', rows.filter((r) => r[0]).map(rowToPhoto));
        else if (tab === SHEET_TABS.APARTMENTS) this.setCached('apartments', rows.filter((r) => r[0]).map(rowToApartment));
        else if (tab === SHEET_TABS.ACCESS_CREDENTIALS) this.setCached('access_credentials', rows.filter((r) => r[0]).map(rowToCredential));
        else if (tab === SHEET_TABS.REGISTRATION_REQUESTS) this.setCached('registration_requests', rows.filter((r) => r[0]).map(rowToRegistrationRequest));
        else if (tab === SHEET_TABS.RESOURCE_LOANS) this.setCached('resource_loans', rows.filter((r) => r[0]).map(rowToResourceLoan));
      }
    } catch {
      // Non-fatal: individual list* calls will fall back to standard readTab.
    }
  }

  async getSettings(): Promise<BuildingSettings> {
    const cached = this.getCached<BuildingSettings>('settings');
    if (cached) return cached;
    const rows = await this.readTab(SHEET_TABS.SETTINGS);
    const settings = rowsToSettings(rows);
    this.setCached('settings', settings);
    return settings;
  }

  async updateSettings(partial: Partial<BuildingSettings>): Promise<BuildingSettings> {
    const current = await this.getSettings();
    const merged: BuildingSettings = { ...current, ...partial };
    const rows = settingsToRows(merged);
    await this.sheets.spreadsheets.values.clear({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.SETTINGS}!A2:B`,
    });
    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.SETTINGS}!A2:B${rows.length + 1}`,
      valueInputOption: 'RAW',
      requestBody: { values: rows },
    });
    this.invalidate('settings');
    return merged;
  }

  async listResidents(options?: { fresh?: boolean }): Promise<Resident[]> {
    const cached = options?.fresh ? null : this.getCached<Resident[]>('residents');
    if (cached) return cached;
    const rows = await this.readTab(SHEET_TABS.RESIDENTS);
    const list = rows.filter((r) => r[0]).map(rowToResident);
    this.setCached('residents', list);
    return list;
  }

  async findResidentById(residentId: string): Promise<Resident | null> {
    const list = await this.listResidents();
    return list.find((r) => r.resident_id === residentId) ?? null;
  }

  async findResidentsByIdentifier(identifier: string): Promise<Resident[]> {
    const normalized = normalizeIdentifier(identifier);
    const list = await this.listResidents();
    return list.filter((r) => {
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
    const rows = await this.readTab(SHEET_TABS.RESIDENTS);
    const idx = rows.findIndex((r) => r[0] === resident.resident_id);
    const stamped: Resident = {
      ...resident,
      updated_at: resident.updated_at || new Date().toISOString(),
    };
    const serialized = residentToRow(stamped);
    if (idx === -1) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.RESIDENTS}!A:O`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    } else {
      const sheetRow = idx + 2;
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.RESIDENTS}!A${sheetRow}:O${sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    }
    this.invalidate('residents');
    return stamped;
  }

  async listBookings(options?: { fresh?: boolean }): Promise<Booking[]> {
    const cached = options?.fresh ? null : this.getCached<Booking[]>('bookings');
    if (cached) return cached;
    const rows = await this.readTab(SHEET_TABS.BOOKINGS);
    const list = rows.filter((r) => r[0]).map(rowToBooking);
    this.setCached('bookings', list);
    return list;
  }

  async findBookingById(bookingId: string): Promise<Booking | null> {
    const list = await this.listBookings();
    return list.find((b) => b.booking_id === bookingId) ?? null;
  }

  async createBooking(booking: Booking): Promise<Booking> {
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.BOOKINGS}!A:W`,
      valueInputOption: 'RAW',
      requestBody: { values: [bookingToRow(booking)] },
    });
    this.invalidate('bookings');
    return booking;
  }

  async updateBooking(bookingId: string, patch: Partial<Booking>): Promise<Booking> {
    const rows = await this.readTab(SHEET_TABS.BOOKINGS);
    const idx = rows.findIndex((r) => r[0] === bookingId);
    if (idx === -1) {
      throw new Error(`Booking not found: ${bookingId}`);
    }
    const existing = rowToBooking(rows[idx]);
    const updated: Booking = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    const sheetRow = idx + 2;
    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.BOOKINGS}!A${sheetRow}:W${sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [bookingToRow(updated)] },
    });
    this.invalidate('bookings');
    return updated;
  }

  async listCheckpoints(): Promise<PhotoCheckpoint[]> {
    const cached = this.getCached<PhotoCheckpoint[]>('checkpoints');
    if (cached) return cached;
    const rows = await this.readTab(SHEET_TABS.PHOTO_CHECKPOINTS);
    const list = rows
      .filter((r) => r[0])
      .map(rowToCheckpoint)
      .sort((a, b) => a.sort_order - b.sort_order);
    this.setCached('checkpoints', list);
    return list;
  }

  async saveCheckpoints(checkpoints: PhotoCheckpoint[]): Promise<PhotoCheckpoint[]> {
    const sorted = [...checkpoints].sort((a, b) => a.sort_order - b.sort_order);
    const rows = sorted.map(checkpointToRow);
    await this.sheets.spreadsheets.values.clear({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.PHOTO_CHECKPOINTS}!A2:H`,
    });
    if (rows.length > 0) {
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.PHOTO_CHECKPOINTS}!A2:H${rows.length + 1}`,
        valueInputOption: 'RAW',
        requestBody: { values: rows },
      });
    }
    this.invalidate('checkpoints');
    return sorted;
  }

  async listPhotos(bookingId?: string, options?: { fresh?: boolean }): Promise<InspectionPhoto[]> {
    let list = options?.fresh ? null : this.getCached<InspectionPhoto[]>('photos');
    if (!list) {
      const rows = await this.readTab(SHEET_TABS.INSPECTION_PHOTOS);
      list = rows.filter((r) => r[0]).map(rowToPhoto);
      this.setCached('photos', list);
    }
    return bookingId ? list.filter((p) => p.booking_id === bookingId) : list;
  }

  async findPhotoById(photoId: string): Promise<InspectionPhoto | null> {
    const list = await this.listPhotos();
    return list.find((p) => p.photo_id === photoId) ?? null;
  }

  async upsertPhoto(photo: InspectionPhoto): Promise<InspectionPhoto> {
    const rows = await this.readTab(SHEET_TABS.INSPECTION_PHOTOS);
    // Replace existing photo for same booking + checkpoint + stage if retaken
    const idx = rows.findIndex(
      (r) => r[1] === photo.booking_id && r[2] === photo.checkpoint_id && r[4] === photo.stage
    );
    const serialized = photoToRow(photo);
    if (idx === -1) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.INSPECTION_PHOTOS}!A:J`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    } else {
      const sheetRow = idx + 2;
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.INSPECTION_PHOTOS}!A${sheetRow}:J${sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    }
    this.invalidate('photos');
    return photo;
  }

  async updatePhotoReview(
    photoId: string,
    status: InspectionPhoto['admin_review_status']
  ): Promise<InspectionPhoto> {
    const rows = await this.readTab(SHEET_TABS.INSPECTION_PHOTOS);
    const idx = rows.findIndex((r) => r[0] === photoId);
    if (idx === -1) throw new Error(`Photo not found: ${photoId}`);
    const updated: InspectionPhoto = {
      ...rowToPhoto(rows[idx]),
      admin_review_status: status,
    };
    const sheetRow = idx + 2;
    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.INSPECTION_PHOTOS}!A${sheetRow}:J${sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [photoToRow(updated)] },
    });
    this.invalidate('photos');
    return updated;
  }

  async getTexts(): Promise<Record<string, string>> {
    const cached = this.getCached<Record<string, string>>('texts');
    if (cached) return cached;
    try {
      const rows = await this.readTab(SHEET_TABS.TEXTS);
      const map: Record<string, string> = {};
      for (const row of rows) {
        if (row[0] && row[1] !== undefined) {
          map[row[0].trim()] = row[1];
        }
      }
      this.setCached('texts', map);
      return map;
    } catch {
      return {};
    }
  }

  async saveTexts(texts: Record<string, string>): Promise<Record<string, string>> {
    const rows = Object.entries(texts)
      .filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, v]);
    await this.sheets.spreadsheets.values.clear({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.TEXTS}!A2:B`,
    });
    if (rows.length > 0) {
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.TEXTS}!A2:B${rows.length + 1}`,
        valueInputOption: 'RAW',
        requestBody: { values: rows },
      });
    }
    this.invalidate('texts');
    return Object.fromEntries(rows);
  }

  async appendAudit(entry: AuditLogEntry): Promise<void> {
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.AUDIT_LOG}!A:F`,
      valueInputOption: 'RAW',
      requestBody: { values: [auditToRow(entry)] },
    });
  }

  async listAuditLogs(limit = 50): Promise<AuditLogEntry[]> {
    const rows = await this.readTab(SHEET_TABS.AUDIT_LOG);
    return rows
      .filter((r) => r[0])
      .map(rowToAudit)
      .slice(-limit)
      .reverse();
  }

  private async loadKnownTabs(): Promise<Set<string>> {
    if (this.knownTabs.size > 0) return this.knownTabs;
    if (!this.tabsMetaPromise) {
      this.tabsMetaPromise = this.sheets.spreadsheets
        .get({
          spreadsheetId: this.spreadsheetId,
          fields: 'sheets.properties.title',
        })
        .then((meta) => {
          for (const s of meta.data.sheets ?? []) {
            if (s.properties?.title) this.knownTabs.add(s.properties.title);
          }
          return this.knownTabs;
        })
        .finally(() => {
          this.tabsMetaPromise = null;
        });
    }
    return this.tabsMetaPromise;
  }

  private async ensureTab(tab: string, headers: readonly string[]): Promise<void> {
    if (this.knownTabs.has(tab)) return;
    const existing = await this.loadKnownTabs();
    if (existing.has(tab)) return;
    try {
      await this.sheets.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: {
          requests: [
            {
              addSheet: {
                properties: {
                  title: tab,
                  gridProperties: {
                    frozenRowCount: 1,
                    columnCount: Math.max(26, headers.length),
                  },
                },
              },
            },
          ],
        },
      });
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${tab}!A1`,
        valueInputOption: 'RAW',
        requestBody: { values: [[...headers]] },
      });
    } catch (err) {
      // Ignore concurrent creation race ("already exists")
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('already exists')) throw err;
    }
    this.knownTabs.add(tab);
  }

  async saveApartmentStats(rows: ApartmentStatsSheetRow[]): Promise<void> {
    await this.ensureTab(SHEET_TABS.APARTMENT_STATS, HEADERS.APARTMENT_STATS);
    await this.sheets.spreadsheets.values.clear({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.APARTMENT_STATS}!A2:Q`,
    });
    if (rows.length > 0) {
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.APARTMENT_STATS}!A2:Q${rows.length + 1}`,
        valueInputOption: 'RAW',
        requestBody: { values: rows.map(apartmentStatsToRow) },
      });
    }
  }

  async listApartments(options?: { fresh?: boolean }): Promise<Apartment[]> {
    const cached = options?.fresh ? null : this.getCached<Apartment[]>('apartments');
    if (cached) return cached;
    await this.ensureTab(SHEET_TABS.APARTMENTS, HEADERS.APARTMENTS);
    const rows = await this.readTab(SHEET_TABS.APARTMENTS);
    const list = rows.filter((r) => r[0]).map(rowToApartment);
    this.setCached('apartments', list);
    return list;
  }

  async findApartmentById(apartmentId: string): Promise<Apartment | null> {
    const list = await this.listApartments();
    return list.find((a) => a.apartment_id === apartmentId) ?? null;
  }

  async upsertApartment(apartment: Apartment): Promise<Apartment> {
    await this.ensureTab(SHEET_TABS.APARTMENTS, HEADERS.APARTMENTS);
    const rows = await this.readTab(SHEET_TABS.APARTMENTS);
    const idx = rows.findIndex((r) => r[0] === apartment.apartment_id);
    const updated: Apartment = { ...apartment, updated_at: new Date().toISOString() };
    const serialized = apartmentToRow(updated);
    if (idx === -1) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.APARTMENTS}!A:L`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    } else {
      const sheetRow = idx + 2;
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.APARTMENTS}!A${sheetRow}:L${sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    }
    this.invalidate('apartments');
    return updated;
  }

  async saveApartments(apartments: Apartment[]): Promise<Apartment[]> {
    await this.ensureTab(SHEET_TABS.APARTMENTS, HEADERS.APARTMENTS);
    const now = new Date().toISOString();
    const stamped = apartments.map((a) => ({ ...a, updated_at: a.updated_at || now }));
    await this.sheets.spreadsheets.values.clear({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.APARTMENTS}!A2:L`,
    });
    if (stamped.length > 0) {
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.APARTMENTS}!A2:L${stamped.length + 1}`,
        valueInputOption: 'RAW',
        requestBody: { values: stamped.map(apartmentToRow) },
      });
    }
    this.invalidate('apartments');
    return stamped;
  }

  async listAccessCredentials(
    filter?: {
      apartment?: string;
      residentId?: string;
      gateId?: string;
    },
    options?: { fresh?: boolean }
  ): Promise<AccessCredential[]> {
    let list = options?.fresh ? null : this.getCached<AccessCredential[]>('access_credentials');
    if (!list) {
      await this.ensureTab(SHEET_TABS.ACCESS_CREDENTIALS, HEADERS.ACCESS_CREDENTIALS);
      const rows = await this.readTab(SHEET_TABS.ACCESS_CREDENTIALS);
      list = rows.filter((r) => r[0]).map(rowToCredential);
      this.setCached('access_credentials', list);
    }
    if (!filter) return list;
    return list.filter((c) => {
      if (filter.apartment && c.apartment !== filter.apartment) return false;
      if (filter.residentId && c.resident_id !== filter.residentId) return false;
      if (filter.gateId && c.gate_id !== filter.gateId) return false;
      return true;
    });
  }

  async findAccessCredentialById(credentialId: string): Promise<AccessCredential | null> {
    const list = await this.listAccessCredentials();
    return list.find((c) => c.credential_id === credentialId) ?? null;
  }

  async upsertAccessCredential(credential: AccessCredential): Promise<AccessCredential> {
    await this.ensureTab(SHEET_TABS.ACCESS_CREDENTIALS, HEADERS.ACCESS_CREDENTIALS);
    const rows = await this.readTab(SHEET_TABS.ACCESS_CREDENTIALS);
    const idx = rows.findIndex((r) => r[0] === credential.credential_id);
    const serialized = credentialToRow(credential);
    if (idx === -1) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.ACCESS_CREDENTIALS}!A:P`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    } else {
      const sheetRow = idx + 2;
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.ACCESS_CREDENTIALS}!A${sheetRow}:P${sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    }
    this.invalidate('access_credentials');
    return credential;
  }

  async appendAccessCredentials(credentials: AccessCredential[]): Promise<AccessCredential[]> {
    if (credentials.length === 0) return [];
    await this.ensureTab(SHEET_TABS.ACCESS_CREDENTIALS, HEADERS.ACCESS_CREDENTIALS);
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.ACCESS_CREDENTIALS}!A:P`,
      valueInputOption: 'RAW',
      requestBody: { values: credentials.map(credentialToRow) },
    });
    this.invalidate('access_credentials');
    return credentials;
  }

  async batchUpdateAccessCredentials(credentials: AccessCredential[]): Promise<void> {
    if (credentials.length === 0) return;
    await this.ensureTab(SHEET_TABS.ACCESS_CREDENTIALS, HEADERS.ACCESS_CREDENTIALS);
    const rows = await this.readTab(SHEET_TABS.ACCESS_CREDENTIALS);
    const rowIndexById = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) {
      if (rows[i][0]) rowIndexById.set(rows[i][0], i + 2);
    }

    const updates: Array<{ range: string; values: string[][] }> = [];
    const toAppend: string[][] = [];

    for (const cred of credentials) {
      const serialized = credentialToRow(cred);
      const sheetRow = rowIndexById.get(cred.credential_id);
      if (sheetRow !== undefined) {
        updates.push({
          range: `${SHEET_TABS.ACCESS_CREDENTIALS}!A${sheetRow}:P${sheetRow}`,
          values: [serialized],
        });
      } else {
        toAppend.push(serialized);
      }
    }

    if (updates.length > 0) {
      await this.sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { valueInputOption: 'RAW', data: updates },
      });
    }
    if (toAppend.length > 0) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.ACCESS_CREDENTIALS}!A:P`,
        valueInputOption: 'RAW',
        requestBody: { values: toAppend },
      });
    }
    this.invalidate('access_credentials');
  }

  async listRegistrationRequests(options?: { fresh?: boolean }): Promise<RegistrationRequest[]> {
    const cached = options?.fresh
      ? null
      : this.getCached<RegistrationRequest[]>('registration_requests');
    if (cached) return cached;
    await this.ensureTab(SHEET_TABS.REGISTRATION_REQUESTS, HEADERS.REGISTRATION_REQUESTS);
    const rows = await this.readTab(SHEET_TABS.REGISTRATION_REQUESTS);
    const list = rows.filter((r) => r[0]).map(rowToRegistrationRequest);
    this.setCached('registration_requests', list);
    return list;
  }

  async findRegistrationRequestById(requestId: string): Promise<RegistrationRequest | null> {
    const list = await this.listRegistrationRequests();
    return list.find((r) => r.request_id === requestId) ?? null;
  }

  async upsertRegistrationRequest(request: RegistrationRequest): Promise<RegistrationRequest> {
    await this.ensureTab(SHEET_TABS.REGISTRATION_REQUESTS, HEADERS.REGISTRATION_REQUESTS);
    const rows = await this.readTab(SHEET_TABS.REGISTRATION_REQUESTS);
    const idx = rows.findIndex((r) => r[0] === request.request_id);
    const updated: RegistrationRequest = { ...request, updated_at: new Date().toISOString() };
    const serialized = registrationRequestToRow(updated);
    if (idx === -1) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.REGISTRATION_REQUESTS}!A:V`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    } else {
      const sheetRow = idx + 2;
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.REGISTRATION_REQUESTS}!A${sheetRow}:V${sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    }
    this.invalidate('registration_requests');
    return updated;
  }

  async listResourceLoans(options?: { fresh?: boolean }): Promise<ResourceLoan[]> {
    const cached = options?.fresh ? null : this.getCached<ResourceLoan[]>('resource_loans');
    if (cached) return cached;
    await this.ensureTab(SHEET_TABS.RESOURCE_LOANS, HEADERS.RESOURCE_LOANS);
    const rows = await this.readTab(SHEET_TABS.RESOURCE_LOANS);
    const list = rows.filter((r) => r[0]).map(rowToResourceLoan);
    this.setCached('resource_loans', list);
    return list;
  }

  async findResourceLoanById(loanId: string): Promise<ResourceLoan | null> {
    const list = await this.listResourceLoans();
    return list.find((l) => l.loan_id === loanId) ?? null;
  }

  async createResourceLoan(loan: ResourceLoan): Promise<ResourceLoan> {
    await this.ensureTab(SHEET_TABS.RESOURCE_LOANS, HEADERS.RESOURCE_LOANS);
    await this.sheets.spreadsheets.values.append({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.RESOURCE_LOANS}!A:AA`,
      valueInputOption: 'RAW',
      requestBody: { values: [resourceLoanToRow(loan)] },
    });
    this.invalidate('resource_loans');
    return loan;
  }

  async updateResourceLoan(loanId: string, patch: Partial<ResourceLoan>): Promise<ResourceLoan> {
    await this.ensureTab(SHEET_TABS.RESOURCE_LOANS, HEADERS.RESOURCE_LOANS);
    const rows = await this.readTab(SHEET_TABS.RESOURCE_LOANS);
    const idx = rows.findIndex((r) => r[0] === loanId);
    if (idx === -1) throw new Error(`Resource loan not found: ${loanId}`);
    const existing = rowToResourceLoan(rows[idx]);
    const updated: ResourceLoan = {
      ...existing,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    const sheetRow = idx + 2;
    await this.sheets.spreadsheets.values.update({
      spreadsheetId: this.spreadsheetId,
      range: `${SHEET_TABS.RESOURCE_LOANS}!A${sheetRow}:AA${sheetRow}`,
      valueInputOption: 'RAW',
      requestBody: { values: [resourceLoanToRow(updated)] },
    });
    this.invalidate('resource_loans');
    return updated;
  }
}

export { HEADERS, SHEET_TABS };
