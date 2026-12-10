import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import {
  HEADERS,
  SHEET_TABS,
  checkpointToRow,
  settingsToRows,
} from '../src/lib/sheets/schema';
import { DEFAULT_CHECKPOINTS, DEFAULT_SETTINGS } from '../src/lib/types';
import { DEFAULT_TEXTS } from '../src/lib/i18n/texts';

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadEnvFile(path.join(process.cwd(), '.env.local'));
  loadEnvFile(path.join(process.cwd(), '.env'));

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const privateKey = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;

  if (!email || !privateKey || !spreadsheetId) {
    console.error(
      'Missing GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY, or GOOGLE_SPREADSHEET_ID in .env.local'
    );
    process.exit(1);
  }

  const auth = new google.auth.JWT({
    email,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const sheets = google.sheets({ version: 'v4', auth });

  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const existingTitles = new Set(
    (meta.data.sheets ?? []).map((s) => s.properties?.title).filter(Boolean) as string[]
  );

  const requiredTabs: Array<{ title: string; headers: readonly string[] }> = [
    { title: SHEET_TABS.RESIDENTS, headers: HEADERS.RESIDENTS },
    { title: SHEET_TABS.BOOKINGS, headers: HEADERS.BOOKINGS },
    { title: SHEET_TABS.SETTINGS, headers: HEADERS.SETTINGS },
    { title: SHEET_TABS.PHOTO_CHECKPOINTS, headers: HEADERS.PHOTO_CHECKPOINTS },
    { title: SHEET_TABS.INSPECTION_PHOTOS, headers: HEADERS.INSPECTION_PHOTOS },
    { title: SHEET_TABS.TEXTS, headers: HEADERS.TEXTS },
    { title: SHEET_TABS.AUDIT_LOG, headers: HEADERS.AUDIT_LOG },
    { title: SHEET_TABS.APARTMENT_STATS, headers: HEADERS.APARTMENT_STATS },
  ];

  // 1. Create missing tabs
  const addRequests = requiredTabs
    .filter((t) => !existingTitles.has(t.title))
    .map((t) => ({
      addSheet: {
        properties: {
          title: t.title,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    }));

  if (addRequests.length > 0) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: { requests: addRequests },
    });
    console.log(`Created ${addRequests.length} tab(s).`);
  }

  // 2. Write headers on row 1 of each tab
  for (const tab of requiredTabs) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${tab.title}!A1`,
      valueInputOption: 'RAW',
      requestBody: { values: [[...tab.headers]] },
    });
    console.log(`Ensured headers on "${tab.title}".`);
  }

  // 3. Seed default Settings only if empty
  const existingSettings = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_TABS.SETTINGS}!A2:B`,
  });
  if (!existingSettings.data.values || existingSettings.data.values.length === 0) {
    const rows = settingsToRows(DEFAULT_SETTINGS);
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SHEET_TABS.SETTINGS}!A2`,
      valueInputOption: 'RAW',
      requestBody: { values: rows },
    });
    console.log('Seeded default Settings.');
  }

  // 4. Seed default PhotoCheckpoints only if empty
  const existingCheckpoints = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_TABS.PHOTO_CHECKPOINTS}!A2:H`,
  });
  if (!existingCheckpoints.data.values || existingCheckpoints.data.values.length === 0) {
    const rows = DEFAULT_CHECKPOINTS.map(checkpointToRow);
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SHEET_TABS.PHOTO_CHECKPOINTS}!A2`,
      valueInputOption: 'RAW',
      requestBody: { values: rows },
    });
    console.log('Seeded default PhotoCheckpoints.');
  }

  // 5. Seed default Texts only if empty
  const existingTexts = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_TABS.TEXTS}!A2:B`,
  });
  if (!existingTexts.data.values || existingTexts.data.values.length === 0) {
    const rows = Object.entries(DEFAULT_TEXTS).map(([k, v]) => [k, v]);
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${SHEET_TABS.TEXTS}!A2`,
      valueInputOption: 'RAW',
      requestBody: { values: rows },
    });
    console.log(`Seeded ${rows.length} editable Texts.`);
  }

  // 6. Seed example admin row in Residents only if empty
  const existingResidents = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${SHEET_TABS.RESIDENTS}!A2:I`,
  });
  if (!existingResidents.data.values || existingResidents.data.values.length === 0) {
    await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${SHEET_TABS.RESIDENTS}!A2`,
      valueInputOption: 'RAW',
      requestBody: {
        values: [
          [
            'RES-ADMIN',
            'ועד הבית',
            '1א',
            'admin@example.com',
            '+972500000000',
            'admin',
            'active',
            'email',
            'החליפו במייל ובטלפון של נציג הוועד',
          ],
        ],
      },
    });
    console.log('Added starter admin placeholder row in Residents.');
  }

  console.log('\nGoogle Sheet initialization complete!');
  console.log(`Open your sheet: https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`);
}

main().catch((err) => {
  console.error('Initialization failed:', err);
  process.exit(1);
});
