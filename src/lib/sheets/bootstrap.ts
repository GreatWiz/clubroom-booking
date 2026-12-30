import {
  HEADERS,
  SHEET_TABS,
  apartmentToRow,
  checkpointToRow,
  residentToRow,
  rowToApartment,
  rowToResident,
  rowsToSettings,
  settingsToRows,
} from '@/lib/sheets/schema';
import {
  DEFAULT_CHECKPOINTS,
  DEFAULT_SETTINGS,
  parseAccessGates,
  type Apartment,
  type BuildingSettings,
  type NukiMode,
  type OccupancyRole,
  type Resident,
} from '@/lib/types';
import { DEFAULT_TEXTS } from '@/lib/i18n/texts';

/** Minimal Sheets v4 client subset required for bootstrapping (easily mocked in Vitest). */
export interface BootstrapSheetsClient {
  spreadsheets: {
    get(params: { spreadsheetId: string }): Promise<{
      data: {
        properties?: { title?: string | null } | null;
        sheets?: Array<{
          properties?: {
            sheetId?: number | null;
            title?: string | null;
            gridProperties?: { columnCount?: number | null } | null;
          } | null;
        }> | null;
      };
    }>;
    batchUpdate(params: {
      spreadsheetId: string;
      requestBody: {
        requests: Array<
          | {
              addSheet: {
                properties: {
                  title: string;
                  gridProperties: { frozenRowCount: number; columnCount?: number };
                };
              };
            }
          | {
              updateSheetProperties: {
                properties: {
                  sheetId: number;
                  gridProperties: { columnCount: number };
                };
                fields: string;
              };
            }
        >;
      };
    }): Promise<unknown>;
    values: {
      batchGet(params: {
        spreadsheetId: string;
        ranges: string[];
      }): Promise<{
        data: {
          valueRanges?: Array<{ range?: string | null; values?: string[][] | null }> | null;
        };
      }>;
      batchUpdate(params: {
        spreadsheetId: string;
        requestBody: {
          valueInputOption: 'RAW';
          data: Array<{ range: string; values: string[][] }>;
        };
      }): Promise<unknown>;
      append(params: {
        spreadsheetId: string;
        range: string;
        valueInputOption: 'RAW';
        requestBody: { values: string[][] };
      }): Promise<unknown>;
    };
  };
}

export interface BootstrapAdminSeed {
  fullName: string;
  apartment: string;
  email: string;
  phoneE164: string;
  occupancyRole?: OccupancyRole;
  clubroomEnabled?: boolean;
  notes?: string;
}

export interface BootstrapSheetOptions {
  buildingName?: string;
  timezone?: string;
  nukiMode?: NukiMode;
  accessGatesJson?: string;
  admin?: BootstrapAdminSeed;
  /** If true and Residents already has real rows, appends the provided admin if their email is absent. */
  appendAdminIfMissing?: boolean;
  /** Timestamp override for deterministic tests. */
  nowIso?: string;
}

export interface BootstrapSheetResult {
  spreadsheetTitle: string;
  createdTabs: string[];
  ensuredHeaders: string[];
  seededSettings: boolean;
  seededCheckpoints: boolean;
  seededTexts: boolean;
  adminAction: 'seeded_real' | 'replaced_placeholder' | 'appended_admin' | 'seeded_placeholder' | 'kept_existing';
  seededAdminApartment: boolean;
}

export const REQUIRED_SHEET_TABS: ReadonlyArray<{
  title: string;
  headers: readonly string[];
}> = [
  { title: SHEET_TABS.RESIDENTS, headers: HEADERS.RESIDENTS },
  { title: SHEET_TABS.BOOKINGS, headers: HEADERS.BOOKINGS },
  { title: SHEET_TABS.SETTINGS, headers: HEADERS.SETTINGS },
  { title: SHEET_TABS.PHOTO_CHECKPOINTS, headers: HEADERS.PHOTO_CHECKPOINTS },
  { title: SHEET_TABS.INSPECTION_PHOTOS, headers: HEADERS.INSPECTION_PHOTOS },
  { title: SHEET_TABS.TEXTS, headers: HEADERS.TEXTS },
  { title: SHEET_TABS.AUDIT_LOG, headers: HEADERS.AUDIT_LOG },
  { title: SHEET_TABS.APARTMENT_STATS, headers: HEADERS.APARTMENT_STATS },
  { title: SHEET_TABS.APARTMENTS, headers: HEADERS.APARTMENTS },
  { title: SHEET_TABS.ACCESS_CREDENTIALS, headers: HEADERS.ACCESS_CREDENTIALS },
  { title: SHEET_TABS.REGISTRATION_REQUESTS, headers: HEADERS.REGISTRATION_REQUESTS },
  { title: SHEET_TABS.RESOURCE_LOANS, headers: HEADERS.RESOURCE_LOANS },
];

const PLACEHOLDER_ADMIN_EMAIL = 'admin@example.com';

function buildAdminResident(seed: BootstrapAdminSeed | undefined, nowIso: string, residentId = 'RES-ADMIN'): Resident {
  if (!seed) {
    return {
      resident_id: residentId,
      full_name: 'ועד הבית',
      apartment: '1א',
      email: PLACEHOLDER_ADMIN_EMAIL,
      phone_e164: '+972500000000',
      role: 'admin',
      status: 'active',
      preferred_channel: 'email',
      notes: 'החליפו במייל ובטלפון של נציג הוועד',
      occupancy_role: 'owner_resident',
      clubroom_enabled: true,
      lease_start_date: '',
      lease_end_date: '',
      verified_by: 'sheet-init',
      updated_at: nowIso,
    };
  }
  const occupancyRole: OccupancyRole = seed.occupancyRole ?? 'owner_resident';
  return {
    resident_id: residentId,
    full_name: seed.fullName,
    apartment: seed.apartment,
    email: seed.email.trim().toLowerCase(),
    phone_e164: seed.phoneE164,
    role: 'admin',
    status: 'active',
    preferred_channel: 'email',
    notes: seed.notes ?? 'נציג/ת ועד הבית (נוצר באשף ההגדרה)',
    occupancy_role: occupancyRole,
    clubroom_enabled: seed.clubroomEnabled ?? occupancyRole !== 'non_resident_owner',
    lease_start_date: '',
    lease_end_date: '',
    verified_by: 'setup-cli',
    updated_at: nowIso,
  };
}

function buildAdminApartment(
  admin: Resident,
  settings: BuildingSettings,
  nowIso: string
): Apartment {
  const parkingGates = parseAccessGates(settings.access_gates_json)
    .filter((g) => g.system === 'parking' && g.active)
    .map((g) => g.gate_id);
  const intercomGate = parseAccessGates(settings.access_gates_json).find(
    (g) => g.system === 'intercom' && g.active
  );
  return {
    apartment_id: admin.apartment,
    entrance: intercomGate?.entrance || 'ראשי',
    floor: '',
    occupancy_status:
      admin.occupancy_role === 'non_resident_owner' ? 'vacant' : 'owner_occupied',
    parking_spots: '',
    allowed_gates: parkingGates,
    max_parking_phones: settings.default_max_parking_phones_per_spot,
    max_parking_plates: settings.default_max_parking_plates_per_spot,
    intercom_display_name: admin.full_name,
    max_intercom_phones: settings.default_max_intercom_phones,
    notes: '',
    updated_at: nowIso,
  };
}

/**
 * Idempotently creates all 12 building portal tabs, writes row-1 headers in one batched call,
 * and seeds empty config/resident/apartment tabs without overwriting existing live data.
 */
export async function bootstrapGoogleSheet(
  sheets: BootstrapSheetsClient,
  spreadsheetId: string,
  options: BootstrapSheetOptions = {}
): Promise<BootstrapSheetResult> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const spreadsheetTitle = meta.data.properties?.title || spreadsheetId;
  const existingSheetMeta = new Map<string, { sheetId?: number; columnCount: number }>();
  for (const s of meta.data.sheets ?? []) {
    const title = s.properties?.title;
    if (title) {
      existingSheetMeta.set(title, {
        sheetId: typeof s.properties?.sheetId === 'number' ? s.properties.sheetId : undefined,
        columnCount: s.properties?.gridProperties?.columnCount ?? 26,
      });
    }
  }

  // 1. Create any missing tabs (frozen header row 1 + enough columns for wide tabs like ResourceLoans A:AA)
  const missingTabs = REQUIRED_SHEET_TABS.filter((t) => !existingSheetMeta.has(t.title));
  const expandRequests: Array<{
    updateSheetProperties: {
      properties: { sheetId: number; gridProperties: { columnCount: number } };
      fields: string;
    };
  }> = [];
  for (const t of REQUIRED_SHEET_TABS) {
    const existing = existingSheetMeta.get(t.title);
    if (existing && typeof existing.sheetId === 'number' && existing.columnCount < t.headers.length) {
      expandRequests.push({
        updateSheetProperties: {
          properties: {
            sheetId: existing.sheetId,
            gridProperties: { columnCount: Math.max(26, t.headers.length) },
          },
          fields: 'gridProperties.columnCount',
        },
      });
    }
  }

  if (missingTabs.length > 0 || expandRequests.length > 0) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          ...missingTabs.map((t) => ({
            addSheet: {
              properties: {
                title: t.title,
                gridProperties: {
                  frozenRowCount: 1,
                  columnCount: Math.max(26, t.headers.length),
                },
              },
            },
          })),
          ...expandRequests,
        ],
      },
    });
  }

  // 2. Write row-1 headers for all 12 tabs in a single batchUpdate
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: 'RAW',
      data: REQUIRED_SHEET_TABS.map((t) => ({
        range: `${t.title}!A1`,
        values: [[...t.headers]],
      })),
    },
  });

  // 3. Batch-read seedable tabs in 1 call to check what is already populated
  const seedRead = await sheets.spreadsheets.values.batchGet({
    spreadsheetId,
    ranges: [
      `${SHEET_TABS.SETTINGS}!A2:B`,
      `${SHEET_TABS.PHOTO_CHECKPOINTS}!A2:H`,
      `${SHEET_TABS.TEXTS}!A2:B`,
      `${SHEET_TABS.RESIDENTS}!A2:O`,
      `${SHEET_TABS.APARTMENTS}!A2:L`,
    ],
  });
  const valueRanges = seedRead.data.valueRanges ?? [];
  const existingSettingsRows = (valueRanges[0]?.values ?? []).filter((r) => r.some(Boolean));
  const existingCheckpointRows = (valueRanges[1]?.values ?? []).filter((r) => r.some(Boolean));
  const existingTextRows = (valueRanges[2]?.values ?? []).filter((r) => r.some(Boolean));
  const rawResidentRows = valueRanges[3]?.values ?? [];
  const existingResidentRows = rawResidentRows.filter((r) => r.some(Boolean));
  const existingApartmentRows = (valueRanges[4]?.values ?? []).filter((r) => r.some(Boolean));

  const targetSettings: BuildingSettings = {
    ...DEFAULT_SETTINGS,
    building_name: options.buildingName?.trim() || DEFAULT_SETTINGS.building_name,
    timezone: options.timezone?.trim() || DEFAULT_SETTINGS.timezone,
    nuki_mode: options.nukiMode ?? DEFAULT_SETTINGS.nuki_mode,
    access_gates_json: options.accessGatesJson?.trim() || DEFAULT_SETTINGS.access_gates_json,
  };
  const effectiveSettings: BuildingSettings =
    existingSettingsRows.length > 0 ? rowsToSettings(existingSettingsRows) : targetSettings;

  const batchWrites: Array<{ range: string; values: string[][] }> = [];
  let seededSettings = false;
  let seededCheckpoints = false;
  let seededTexts = false;
  let adminAction: BootstrapSheetResult['adminAction'] = 'kept_existing';
  let seededAdminApartment = false;

  if (existingSettingsRows.length === 0) {
    batchWrites.push({
      range: `${SHEET_TABS.SETTINGS}!A2`,
      values: settingsToRows(targetSettings),
    });
    seededSettings = true;
  }

  if (existingCheckpointRows.length === 0) {
    batchWrites.push({
      range: `${SHEET_TABS.PHOTO_CHECKPOINTS}!A2`,
      values: DEFAULT_CHECKPOINTS.map(checkpointToRow),
    });
    seededCheckpoints = true;
  }

  if (existingTextRows.length === 0) {
    batchWrites.push({
      range: `${SHEET_TABS.TEXTS}!A2`,
      values: Object.entries(DEFAULT_TEXTS).map(([k, v]) => [k, v]),
    });
    seededTexts = true;
  }

  const existingResidents = existingResidentRows.map(rowToResident);
  const existingResidentIds = new Set(existingResidents.map((r) => r.resident_id));
  const isOnlyPlaceholder =
    existingResidents.length === 1 &&
    existingResidents[0].email.trim().toLowerCase() === PLACEHOLDER_ADMIN_EMAIL;

  let seededAdmin: Resident | null = null;
  let shouldAppendAdmin = false;

  if (existingResidents.length === 0) {
    seededAdmin = buildAdminResident(options.admin, nowIso, 'RES-ADMIN');
    batchWrites.push({
      range: `${SHEET_TABS.RESIDENTS}!A2`,
      values: [residentToRow(seededAdmin)],
    });
    adminAction = options.admin ? 'seeded_real' : 'seeded_placeholder';
  } else if (isOnlyPlaceholder && options.admin) {
    const placeholderRowIndex = rawResidentRows.findIndex((r) => r.some(Boolean));
    const sheetRowNum = (placeholderRowIndex >= 0 ? placeholderRowIndex : 0) + 2;
    seededAdmin = buildAdminResident(
      options.admin,
      nowIso,
      existingResidents[0].resident_id || 'RES-ADMIN'
    );
    batchWrites.push({
      range: `${SHEET_TABS.RESIDENTS}!A${sheetRowNum}:O${sheetRowNum}`,
      values: [residentToRow(seededAdmin)],
    });
    adminAction = 'replaced_placeholder';
  } else if (options.admin && options.appendAdminIfMissing) {
    const targetEmail = options.admin.email.trim().toLowerCase();
    const alreadyPresent = existingResidents.some(
      (r) => r.email.trim().toLowerCase() === targetEmail
    );
    if (!alreadyPresent) {
      let suffix = existingResidents.length + 1;
      let nextId = `RES-ADMIN-${suffix}`;
      while (existingResidentIds.has(nextId)) {
        suffix++;
        nextId = `RES-ADMIN-${suffix}`;
      }
      seededAdmin = buildAdminResident(options.admin, nowIso, nextId);
      shouldAppendAdmin = true;
      adminAction = 'appended_admin';
    }
  }

  // Prepare admin apartment row (appends run strictly AFTER batchWrites succeed)
  let apartmentRowToAppend: string[] | null = null;
  if (seededAdmin && options.admin) {
    const existingApartments = existingApartmentRows.map(rowToApartment);
    const aptExists = existingApartments.some(
      (a) => a.apartment_id.trim().toLowerCase() === seededAdmin!.apartment.trim().toLowerCase()
    );
    if (!aptExists) {
      const aptRow = apartmentToRow(buildAdminApartment(seededAdmin, effectiveSettings, nowIso));
      if (existingApartmentRows.length === 0) {
        batchWrites.push({
          range: `${SHEET_TABS.APARTMENTS}!A2`,
          values: [aptRow],
        });
      } else {
        apartmentRowToAppend = aptRow;
      }
      seededAdminApartment = true;
    }
  }

  if (batchWrites.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: 'RAW',
        data: batchWrites,
      },
    });
  }

  if (shouldAppendAdmin && seededAdmin) {
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${SHEET_TABS.RESIDENTS}!A2`,
      valueInputOption: 'RAW',
      requestBody: { values: [residentToRow(seededAdmin)] },
    });
  }

  if (apartmentRowToAppend) {
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${SHEET_TABS.APARTMENTS}!A2`,
      valueInputOption: 'RAW',
      requestBody: { values: [apartmentRowToAppend] },
    });
  }

  return {
    spreadsheetTitle,
    createdTabs: missingTabs.map((t) => t.title),
    ensuredHeaders: REQUIRED_SHEET_TABS.map((t) => t.title),
    seededSettings,
    seededCheckpoints,
    seededTexts,
    adminAction,
    seededAdminApartment,
  };
}
