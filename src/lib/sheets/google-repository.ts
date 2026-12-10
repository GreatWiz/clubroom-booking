import { google, sheets_v4 } from 'googleapis';
import { getConfig } from '@/lib/config';
import { normalizeIdentifier } from '@/lib/auth/otp';
import type { DataRepository } from '@/lib/sheets/types';
import {
  HEADERS,
  SHEET_TABS,
  apartmentStatsToRow,
  auditToRow,
  bookingToRow,
  checkpointToRow,
  photoToRow,
  residentToRow,
  rowToAudit,
  rowToBooking,
  rowToCheckpoint,
  rowToPhoto,
  rowToResident,
  rowsToSettings,
  settingsToRows,
} from '@/lib/sheets/schema';
import type {
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  Resident,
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
      range: `${tab}!A2:Z`,
    });
    return (res.data.values as string[][] | undefined) ?? [];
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

  async listResidents(): Promise<Resident[]> {
    const cached = this.getCached<Resident[]>('residents');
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

  async findResidentByIdentifier(identifier: string): Promise<Resident | null> {
    const normalized = normalizeIdentifier(identifier);
    const list = await this.listResidents();
    return (
      list.find((r) => {
        if (normalized.kind === 'email') {
          return r.email.toLowerCase() === normalized.value;
        }
        return normalizeIdentifier(r.phone_e164).value === normalized.value;
      }) ?? null
    );
  }

  async upsertResident(resident: Resident): Promise<Resident> {
    const rows = await this.readTab(SHEET_TABS.RESIDENTS);
    const idx = rows.findIndex((r) => r[0] === resident.resident_id);
    const serialized = residentToRow(resident);
    if (idx === -1) {
      await this.sheets.spreadsheets.values.append({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.RESIDENTS}!A:I`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    } else {
      const sheetRow = idx + 2;
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.RESIDENTS}!A${sheetRow}:I${sheetRow}`,
        valueInputOption: 'RAW',
        requestBody: { values: [serialized] },
      });
    }
    this.invalidate('residents');
    return resident;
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

  async listPhotos(bookingId?: string): Promise<InspectionPhoto[]> {
    let list = this.getCached<InspectionPhoto[]>('photos');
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

  private async ensureStatsTab(): Promise<void> {
    if (this.getCached<boolean>('stats_tab_ready')) return;
    const meta = await this.sheets.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
      fields: 'sheets.properties.title',
    });
    const exists = (meta.data.sheets ?? []).some(
      (s) => s.properties?.title === SHEET_TABS.APARTMENT_STATS
    );
    if (!exists) {
      await this.sheets.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: {
          requests: [
            {
              addSheet: {
                properties: {
                  title: SHEET_TABS.APARTMENT_STATS,
                  gridProperties: { frozenRowCount: 1 },
                },
              },
            },
          ],
        },
      });
      await this.sheets.spreadsheets.values.update({
        spreadsheetId: this.spreadsheetId,
        range: `${SHEET_TABS.APARTMENT_STATS}!A1:Q1`,
        valueInputOption: 'RAW',
        requestBody: { values: [[...HEADERS.APARTMENT_STATS]] },
      });
    }
    this.setCached('stats_tab_ready', true);
  }

  async saveApartmentStats(rows: ApartmentStatsSheetRow[]): Promise<void> {
    await this.ensureStatsTab();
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
}

export { HEADERS, SHEET_TABS };
