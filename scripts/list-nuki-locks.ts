import fs from 'fs';
import path from 'path';

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

async function main() {
  loadEnvFile(path.join(process.cwd(), '.env.local'));
  const token = process.env.NUKI_API_TOKEN;
  if (!token) {
    console.error('Set NUKI_API_TOKEN in .env.local first.');
    process.exit(1);
  }

  const res = await fetch('https://api.nuki.io/smartlock', {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    console.error(`Nuki API error (${res.status}):`, await res.text());
    process.exit(1);
  }

  const locks = (await res.json()) as Array<{
    smartlockId: number;
    name: string;
    serverState: number;
    config?: { keypadPaired?: boolean; keypad2Paired?: boolean };
  }>;

  if (locks.length === 0) {
    console.log('No Smart Locks found on this Nuki Web account.');
    return;
  }

  console.log('\nAvailable Nuki Smart Locks:\n');
  for (const lock of locks) {
    const keypad = lock.config?.keypadPaired || lock.config?.keypad2Paired ? 'Keypad paired' : 'No keypad';
    const online = lock.serverState === 0 ? 'Online' : 'Offline';
    console.log(`- ID: ${lock.smartlockId} | Name: "${lock.name}" | ${online} | ${keypad}`);
  }
  console.log('\nCopy the ID above into NUKI_SMARTLOCK_ID in .env.local\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
