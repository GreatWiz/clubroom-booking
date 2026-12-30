#!/usr/bin/env tsx
/**
 * One-time PalGate Linked-Device QR pairing CLI (`npm run palgate:link`).
 *
 * Uses PalGate's native Linked Devices feature (Menu -> Linked Devices -> Link a Device)
 * so the committee admin's own phone stays logged in and no paid web portal credentials are needed.
 *
 * Security hygiene:
 * - Never prints raw PALGATE_SESSION_TOKEN to stdout/stderr.
 * - Writes secrets atomically with 0600 permissions to gitignored .env.local.
 * - Uses hardcoded HTTPS api1.pal-es.com endpoint with redirect: 'error'.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkGitIgnored, writeSecretFileAtomic } from './lib/env';
import { LivePalGateClient } from '../src/lib/access/palgate-client';
import { maskPalGatePhone, type PalGateTokenType } from '../src/lib/access/palgate-token';

const LINK_INIT_BASE = 'https://api1.pal-es.com/v1/bt/un/secondary/init/';
const LINK_TIMEOUT_MS = 120_000;

function upsertEnvKeys(existingContent: string, updates: Record<string, string>): string {
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const updateKeys = new Set(Object.keys(updates));
  const remaining = new Map(Object.entries(updates));
  const out: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && updateKeys.has(m[1])) {
      if (remaining.has(m[1])) {
        const k = m[1];
        out.push(`${k}=${remaining.get(k)!}`);
        remaining.delete(k);
      }
      // Drop any duplicate occurrences of the updated key
      continue;
    }
    out.push(line);
  }
  if (remaining.size > 0) {
    if (out.length > 0 && out[out.length - 1] !== '') out.push('');
    out.push('# PalGate Linked-Device App API (added by npm run palgate:link)');
    for (const [k, v] of remaining.entries()) {
      out.push(`${k}=${v}`);
    }
  }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}

function tryRenderTerminalQr(payload: string): boolean {
  const probe = spawnSync('qrencode', ['-t', 'ANSIUTF8', '-m', '1', payload], {
    shell: false,
    encoding: 'utf8',
  });
  if (probe.status === 0 && probe.stdout) {
    console.log(probe.stdout);
    return true;
  }
  return false;
}

async function main() {
  const envTarget = path.resolve(process.cwd(), '.env.local');
  const ignoreInfo = checkGitIgnored(envTarget);
  if (ignoreInfo.inGitRepo && !ignoreInfo.ignored) {
    console.error('Refusing to run: .env.local is not gitignored! Add .env.local to .gitignore first.');
    process.exit(1);
  }

  const uniqueId = crypto.randomUUID();
  const qrPayload = JSON.stringify({ id: uniqueId });

  console.log('\n=== PalGate Linked-Device Pairing (קישור מכשיר משני ל-PalGate) ===');
  console.log('הקישור אינו מנתק את אפליקציית PalGate מהטלפון שלך (Linked Device).\n');
  console.log('1. פתח את אפליקציית PalGate בטלפון של מנהל השער (ועד הבית).');
  console.log('2. תפריט (⋮) -> מכשירים מקושרים (Linked Devices) -> קשר מכשיר (Link a Device).');
  console.log('3. סרוק את קוד ה-QR שלהלן (תוקף: 2 דקות):\n');

  const rendered = tryRenderTerminalQr(qrPayload);
  if (!rendered) {
    console.log('(טיפ: התקינו qrencode להצגת QR ישירות בטרמינל, או צרו QR מהמחרוזת הבאה:)');
    console.log(`QR Payload: ${qrPayload}\n`);
  }

  console.log('ממתין לסריקת ה-QR באפליקציית PalGate...');

  const res = await fetch(`${LINK_INIT_BASE}${encodeURIComponent(uniqueId)}`, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
    headers: { Accept: 'application/json' },
  });

  if (!res.ok) {
    console.error(`Pairing failed (HTTP ${res.status}). Make sure Linked Devices is enabled on your gate.`);
    process.exit(1);
  }

  const data = (await res.json()) as {
    err?: unknown;
    msg?: string;
    user?: { id?: string | number; token?: string };
    secondary?: number;
  };

  if (data.err || !data.user?.id || !data.user?.token) {
    console.error(`Pairing rejected by PalGate: ${data.msg || 'missing session payload'}`);
    process.exit(1);
  }

  const phoneDigits = String(data.user.id).replace(/\D/g, '');
  const sessionToken = String(data.user.token).trim();
  const rawSecondary = Number(data.secondary ?? 2);
  const tokenType: PalGateTokenType =
    rawSecondary === 0 || rawSecondary === 1 || rawSecondary === 2 ? rawSecondary : 2;

  if (!/^\d{8,15}$/.test(phoneDigits)) {
    console.error('Unexpected phone number format returned by PalGate.');
    process.exit(1);
  }
  if (!/^[0-9a-fA-F]{32}$/.test(sessionToken)) {
    console.error('Unexpected session token format returned by PalGate.');
    process.exit(1);
  }

  // Persist atomically with 0600 permissions to .env.local (never print raw token to stdout)
  const existing = fs.existsSync(envTarget) ? fs.readFileSync(envTarget, 'utf8') : '';
  const nextContent = upsertEnvKeys(existing, {
    PALGATE_PHONE: phoneDigits,
    PALGATE_SESSION_TOKEN: sessionToken,
    PALGATE_TOKEN_TYPE: String(tokenType),
  });
  writeSecretFileAtomic(envTarget, nextContent);

  console.log(`\n✓ הקישור הצליח! נשמר באופן מאובטח ב-.env.local (הרשאות 0600).`);
  console.log(`  טלפון מקושר: ${maskPalGatePhone(phoneDigits)} (tokenType=${tokenType})`);
  console.log('  לפריסה ב-Vercel: העתיקו את PALGATE_PHONE, PALGATE_SESSION_TOKEN ו-PALGATE_TOKEN_TYPE מ-.env.local ל-Vercel Environment Variables.\n');

  // Probe discovered gate devices so admin sees controller IDs right away
  try {
    const client = new LivePalGateClient({
      phoneDigits,
      sessionTokenHex: sessionToken,
      tokenType,
    });
    const devices = await client.listDevices();
    if (devices.length === 0) {
      console.log('לא נמצאו בקרי PalGate בחשבון זה.');
    } else {
      console.log('בקרי PalGate שהתגלו (זמינים לשיוך במסך /admin?tab=provisioning):');
      for (const d of devices) {
        const outs = d.outputs.map((o) => `relay ${o.relay}: ${o.name}`).join(' | ');
        console.log(`  - ${d.deviceId} (${d.name}) [${d.isAdmin ? 'Admin ✓' : 'No Admin ✗'}] — ${outs}`);
      }
    }
  } catch (err) {
    console.warn(
      `הקישור נשמר, אך שליפת רשימת הבקרים נכשלה: ${err instanceof Error ? err.message : 'שגיאה'}`
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'PalGate pairing failed.');
  process.exit(1);
});
