import path from 'path';
import { google } from 'googleapis';
import { loadEnvFile } from './lib/env';
import { bootstrapGoogleSheet } from '../src/lib/sheets/bootstrap';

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
    console.error('Tip: Run `npm run setup` for guided interactive setup.');
    process.exit(1);
  }

  const auth = new google.auth.JWT({
    email,
    key: privateKey,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const sheets = google.sheets({ version: 'v4', auth });

  const hasNuki = Boolean(process.env.NUKI_API_TOKEN && process.env.NUKI_SMARTLOCK_ID);
  const result = await bootstrapGoogleSheet(sheets, spreadsheetId, {
    nukiMode: hasNuki ? 'keypad_pin' : 'disabled',
  });

  if (result.createdTabs.length > 0) {
    console.log(`Created ${result.createdTabs.length} tab(s): ${result.createdTabs.join(', ')}`);
  }
  console.log(`Ensured headers on all ${result.ensuredHeaders.length} tabs.`);
  if (result.seededSettings) console.log('Seeded default Settings.');
  if (result.seededCheckpoints) console.log('Seeded default PhotoCheckpoints.');
  if (result.seededTexts) console.log('Seeded editable Hebrew Texts.');
  if (result.adminAction === 'seeded_placeholder') {
    console.log('Added starter admin placeholder row in Residents (replace admin@example.com with real committee admin).');
  }

  console.log(`\nGoogle Sheet initialization complete ("${result.spreadsheetTitle}")!`);
  console.log(`Open your sheet: https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`);
}

main().catch((err) => {
  console.error('Initialization failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
