import { describe, expect, it } from 'vitest';
import {
  REQUIRED_SHEET_TABS,
  bootstrapGoogleSheet,
  type BootstrapSheetsClient,
} from '@/lib/sheets/bootstrap';
import { HEADERS, SHEET_TABS } from '@/lib/sheets/schema';

class FakeSheetsClient implements BootstrapSheetsClient {
  title = 'Oakwood Building DB';
  tabs = new Map<string, { frozenRowCount: number; rows: string[][] }>();
  headerBatchCalls = 0;
  addSheetCalls = 0;

  spreadsheets: BootstrapSheetsClient['spreadsheets'] = {
    get: async () => ({
      data: {
        properties: { title: this.title },
        sheets: Array.from(this.tabs.keys()).map((title) => ({ properties: { title } })),
      },
    }),
    batchUpdate: async ({ requestBody }) => {
      this.addSheetCalls++;
      for (const req of requestBody.requests) {
        if ('addSheet' in req) {
          this.tabs.set(req.addSheet.properties.title, {
            frozenRowCount: req.addSheet.properties.gridProperties.frozenRowCount,
            rows: [],
          });
        }
      }
      return {};
    },
    values: {
      batchGet: async ({ ranges }) => ({
        data: {
          valueRanges: ranges.map((range) => {
            const tab = range.split('!')[0];
            const rows = this.tabs.get(tab)?.rows.slice(1) ?? [];
            return { range, values: rows };
          }),
        },
      }),
      batchUpdate: async ({ requestBody }) => {
        if (requestBody.data.some((d) => d.range.endsWith('!A1'))) {
          this.headerBatchCalls++;
        }
        for (const item of requestBody.data) {
          const [tab, cellRange] = item.range.split('!');
          const entry = this.tabs.get(tab);
          if (!entry) throw new Error(`Missing tab ${tab}`);
          const startRowMatch = cellRange.match(/\d+/);
          const startIdx = startRowMatch ? Number(startRowMatch[0]) - 1 : 0;
          item.values.forEach((row, offset) => {
            entry.rows[startIdx + offset] = [...row];
          });
        }
        return {};
      },
      append: async ({ range, requestBody }) => {
        const tab = range.split('!')[0];
        const entry = this.tabs.get(tab);
        if (!entry) throw new Error(`Missing tab ${tab}`);
        for (const row of requestBody.values) {
          entry.rows.push([...row]);
        }
        return {};
      },
    },
  };
}

describe('Shared 12-Tab Google Sheet Bootstrapper', () => {
  it('creates all 12 tabs with frozen row 1, batched headers, 15-col real admin, and matching apartment', async () => {
    const fake = new FakeSheetsClient();
    const res = await bootstrapGoogleSheet(fake, 'SHEET-123', {
      buildingName: 'מגדל האלון',
      nukiMode: 'disabled',
      admin: {
        fullName: 'מאיה לוי',
        apartment: '4ב',
        email: 'maya@oakwood.house',
        phoneE164: '+972501112233',
        occupancyRole: 'owner_resident',
      },
      nowIso: '2026-12-26T10:00:00.000Z',
    });

    expect(res.createdTabs).toHaveLength(12);
    expect(res.ensuredHeaders).toHaveLength(12);
    expect(fake.headerBatchCalls).toBe(1);
    expect(res.seededSettings).toBe(true);
    expect(res.seededCheckpoints).toBe(true);
    expect(res.seededTexts).toBe(true);
    expect(res.adminAction).toBe('seeded_real');
    expect(res.seededAdminApartment).toBe(true);

    // Every required tab has frozenRowCount=1 and exact row-1 headers
    for (const reqTab of REQUIRED_SHEET_TABS) {
      const stored = fake.tabs.get(reqTab.title)!;
      expect(stored.frozenRowCount).toBe(1);
      expect(stored.rows[0]).toEqual([...reqTab.headers]);
    }

    // Seeded admin uses full 15-column Residents schema (A:O)
    const adminRow = fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows[1];
    expect(adminRow).toHaveLength(HEADERS.RESIDENTS.length);
    expect(adminRow[3]).toBe('maya@oakwood.house');
    expect(adminRow[4]).toBe('+972501112233');
    expect(adminRow[5]).toBe('admin');
    expect(adminRow[9]).toBe('owner_resident');
    expect(adminRow[10]).toBe('true');

    // Settings reflect custom building_name and disabled Nuki mode
    const settingsRows = fake.tabs.get(SHEET_TABS.SETTINGS)!.rows.slice(1);
    const settingsMap = Object.fromEntries(settingsRows.map(([k, v]) => [k, v]));
    expect(settingsMap.building_name).toBe('מגדל האלון');
    expect(settingsMap.nuki_mode).toBe('disabled');

    // Matching Apartments row created for unit 4ב
    const aptRow = fake.tabs.get(SHEET_TABS.APARTMENTS)!.rows[1];
    expect(aptRow[0]).toBe('4ב');
    expect(aptRow[3]).toBe('owner_occupied');
  });

  it('is strictly idempotent on re-run and never overwrites live Settings, Texts, or Residents', async () => {
    const fake = new FakeSheetsClient();
    await bootstrapGoogleSheet(fake, 'SHEET-123', {
      buildingName: 'בניין מקורי',
      admin: {
        fullName: 'מאיה לוי',
        apartment: '1א',
        email: 'maya@oakwood.house',
        phoneE164: '+972501112233',
      },
    });

    // Re-run with different building name and different admin (without appendAdminIfMissing)
    const res2 = await bootstrapGoogleSheet(fake, 'SHEET-123', {
      buildingName: 'שם אחר לגמרי',
      admin: {
        fullName: 'אדם חדש',
        apartment: '9ג',
        email: 'new@oakwood.house',
        phoneE164: '+972509998877',
      },
    });

    expect(res2.createdTabs).toEqual([]);
    expect(res2.seededSettings).toBe(false);
    expect(res2.seededCheckpoints).toBe(false);
    expect(res2.seededTexts).toBe(false);
    expect(res2.adminAction).toBe('kept_existing');
    expect(fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows).toHaveLength(2); // header + maya

    const settingsMap = Object.fromEntries(
      fake.tabs.get(SHEET_TABS.SETTINGS)!.rows.slice(1).map(([k, v]) => [k, v])
    );
    expect(settingsMap.building_name).toBe('בניין מקורי');
  });

  it('replaces the legacy placeholder admin@example.com row when real admin is supplied and supports appendAdminIfMissing', async () => {
    const fake = new FakeSheetsClient();
    // First run via sheet:init (no real admin -> placeholder seeded)
    const initRes = await bootstrapGoogleSheet(fake, 'SHEET-123');
    expect(initRes.adminAction).toBe('seeded_placeholder');
    expect(fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows[1][3]).toBe('admin@example.com');

    // Second run via setup with real admin -> replaces placeholder cleanly
    const setupRes = await bootstrapGoogleSheet(fake, 'SHEET-123', {
      admin: {
        fullName: 'דנה כהן',
        apartment: '2ב',
        email: 'dana@oakwood.house',
        phoneE164: '+972502223344',
      },
    });
    expect(setupRes.adminAction).toBe('replaced_placeholder');
    expect(fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows).toHaveLength(2);
    expect(fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows[1][3]).toBe('dana@oakwood.house');

    // Third run with appendAdminIfMissing=true appends second committee member without touching first
    const appendRes = await bootstrapGoogleSheet(fake, 'SHEET-123', {
      admin: {
        fullName: 'עומר שפירא',
        apartment: '5א',
        email: 'omer@oakwood.house',
        phoneE164: '+972503334455',
      },
      appendAdminIfMissing: true,
    });
    expect(appendRes.adminAction).toBe('appended_admin');
    expect(fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows).toHaveLength(3);
    expect(fake.tabs.get(SHEET_TABS.APARTMENTS)!.rows).toHaveLength(3);

    // Fourth run with same email stays kept_existing (no duplicate admin!)
    const dupRes = await bootstrapGoogleSheet(fake, 'SHEET-123', {
      admin: {
        fullName: 'עומר שפירא',
        apartment: '5א',
        email: 'OMER@oakwood.house',
        phoneE164: '+972503334455',
      },
      appendAdminIfMissing: true,
    });
    expect(dupRes.adminAction).toBe('kept_existing');
    expect(fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows).toHaveLength(3);
  });

  it('handles non_resident_owner admin, collision-free RES-ADMIN IDs, and partial upgrade from legacy 7-tab sheets', async () => {
    const fake = new FakeSheetsClient();
    // Simulate legacy 7-tab spreadsheet
    for (const legacyTab of [
      SHEET_TABS.RESIDENTS,
      SHEET_TABS.BOOKINGS,
      SHEET_TABS.SETTINGS,
      SHEET_TABS.PHOTO_CHECKPOINTS,
      SHEET_TABS.INSPECTION_PHOTOS,
      SHEET_TABS.TEXTS,
      SHEET_TABS.AUDIT_LOG,
    ]) {
      fake.tabs.set(legacyTab, { frozenRowCount: 1, rows: [[]] });
    }
    // Pre-populate an existing RES-ADMIN-2 to verify collision avoidance
    fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows.push([
      'RES-ADMIN-2',
      'Existing',
      '1א',
      'first@oakwood.house',
      '+972501111111',
      'admin',
      'active',
      'email',
      '',
      'owner_resident',
      'true',
      '',
      '',
      '',
      '',
    ]);

    const res = await bootstrapGoogleSheet(fake, 'SHEET-LEGACY', {
      admin: {
        fullName: 'בעל נכס',
        apartment: '8ב',
        email: 'landlord@oakwood.house',
        phoneE164: '+972508889900',
        occupancyRole: 'non_resident_owner',
      },
      appendAdminIfMissing: true,
    });

    // Only the 5 new tabs were created
    expect(res.createdTabs.sort()).toEqual(
      [
        SHEET_TABS.ACCESS_CREDENTIALS,
        SHEET_TABS.APARTMENTS,
        SHEET_TABS.APARTMENT_STATS,
        SHEET_TABS.REGISTRATION_REQUESTS,
        SHEET_TABS.RESOURCE_LOANS,
      ].sort()
    );
    expect(res.adminAction).toBe('appended_admin');
    const addedRow = fake.tabs.get(SHEET_TABS.RESIDENTS)!.rows[2];
    expect(addedRow[0]).toBe('RES-ADMIN-3'); // avoided collision with RES-ADMIN-2!
    expect(addedRow[9]).toBe('non_resident_owner');
    expect(addedRow[10]).toBe('false');
    const aptRow = fake.tabs.get(SHEET_TABS.APARTMENTS)!.rows[1];
    expect(aptRow[0]).toBe('8ב');
    expect(aptRow[3]).toBe('vacant');
  });
});
