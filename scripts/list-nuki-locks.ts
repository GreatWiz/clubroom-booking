import path from 'path';
import { loadEnvFile } from './lib/env';
import { discoverNukiLocks } from '../src/lib/nuki/discover';

async function main() {
  loadEnvFile(path.join(process.cwd(), '.env.local'));
  const token = process.env.NUKI_API_TOKEN;
  if (!token) {
    console.error('Set NUKI_API_TOKEN in .env.local first.');
    process.exit(1);
  }

  const locks = await discoverNukiLocks(token);
  if (locks.length === 0) {
    console.log('No Smart Locks found on this Nuki Web account.');
    return;
  }

  console.log('\nAvailable Nuki Smart Locks:\n');
  for (const lock of locks) {
    const keypad = lock.keypadPaired ? 'Keypad paired' : 'No keypad (use app_invite)';
    const online = lock.online ? 'Online' : 'Offline';
    const battery = lock.batteryCharge !== null ? ` | Battery: ${lock.batteryCharge}%` : '';
    console.log(
      `- ID: ${lock.smartlockId} | Name: "${lock.name}" | ${online} | ${keypad}${battery}`
    );
  }
  console.log('\nCopy the ID above into NUKI_SMARTLOCK_ID in .env.local\n');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
