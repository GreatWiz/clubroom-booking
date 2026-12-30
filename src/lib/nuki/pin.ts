import crypto from 'crypto';

/**
 * Nuki Keypad PIN rules:
 * 1. Exactly 6 digits
 * 2. Digits 1-9 ONLY (zero '0' is forbidden on Nuki Keypad)
 * 3. Cannot start with '12'
 * 4. Must be unique among active codes currently on the Smart Lock
 */
export function isValidNukiPin(code: string | number): boolean {
  const str = String(code);
  if (!/^[1-9]{6}$/.test(str)) return false;
  if (str.startsWith('12')) return false;
  return true;
}

export function generateNukiPin(existingCodes: Iterable<string | number> = []): number {
  const taken = new Set<string>();
  for (const c of existingCodes) {
    taken.add(String(c));
  }

  for (let attempt = 0; attempt < 500; attempt++) {
    let digits = '';
    for (let i = 0; i < 6; i++) {
      digits += String(crypto.randomInt(1, 10)); // 1..9 inclusive
    }
    if (digits.startsWith('12')) continue;
    if (taken.has(digits)) continue;
    return Number(digits);
  }

  throw new Error('Unable to generate a unique Nuki Keypad PIN after 500 attempts');
}

export type NukiAuthPurpose =
  | 'clubroom'
  | 'chairs_pickup'
  | 'chairs_return'
  | 'fridge_dropoff'
  | 'fridge_pickup';

const PURPOSE_TAG: Record<Exclude<NukiAuthPurpose, 'clubroom'>, string> = {
  chairs_pickup: 'CP',
  chairs_return: 'CR',
  fridge_dropoff: 'FP',
  fridge_pickup: 'FR',
};

/**
 * Nuki limits keypad authorization names to 20 characters.
 * Uses distinct tags (`CP`/`CR`/`FP`/`FR`) for chair & fridge windows so they never collide
 * with Club Room booking names in `app_invite` lookups or Nuki Web audit logs.
 */
export function formatNukiAuthName(
  apartment: string,
  date: string,
  startTime: string,
  purpose: NukiAuthPurpose = 'clubroom'
): string {
  const shortDate = date.slice(5); // MM-DD
  if (purpose === 'clubroom') {
    return `Apt${apartment} ${shortDate} ${startTime}`.slice(0, 20);
  }
  const tag = PURPOSE_TAG[purpose];
  return `A${apartment} ${tag} ${shortDate} ${startTime}`.slice(0, 20);
}
