import type { AccessCredential, AccessGate, Apartment } from '@/lib/types';

/**
 * Normalizes Israeli mobile/landline phone numbers (05X-..., 9725..., +9725...)
 * or international E.164 numbers into canonical `+9725XXXXXXXX` format.
 * Returns null if the input does not look like a valid phone number.
 */
export function normalizeIsraeliPhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/^'+/, '').replace(/[\s\-().]/g, '');
  if (!cleaned) return null;

  // +97205X... or 97205X... (accidental trunk 0 after country code)
  const trunk972 = cleaned.match(/^\+?9720(5\d{8}|7\d{8}|[23489]\d{7})$/);
  if (trunk972) {
    return `+972${trunk972[1]}`;
  }
  // 05X-XXXXXXX (10 digits), 07X-XXXXXXX (10 digits), or 0[23489]-XXXXXXX (9 digits)
  if (/^0(?:5\d{8}|7\d{8}|[23489]\d{7})$/.test(cleaned)) {
    return `+972${cleaned.slice(1)}`;
  }
  // 972... without leading +
  if (/^972(?:5\d{8}|7\d{8}|[23489]\d{7})$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  // Explicit +972... must match a valid Israeli subscriber prefix & length
  if (cleaned.startsWith('+972')) {
    return /^\+972(?:5\d{8}|7\d{8}|[23489]\d{7})$/.test(cleaned) ? cleaned : null;
  }
  // Other international E.164 (+ followed by non-zero country code, 8-15 digits)
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/** Formats E.164 phone for PalGate portal (portal.pal-es.com uses digits without leading +, e.g. 972501234567). */
export function formatPalGatePhone(e164: string): string {
  const norm = normalizeIsraeliPhone(e164) ?? e164;
  return norm.replace(/^\+/, '');
}

/** Normalizes Israeli 7- or 8-digit license plates (strips dashes/spaces). */
export function normalizeLicensePlate(raw: string): string | null {
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits.length === 7 || digits.length === 8) {
    return digits;
  }
  return null;
}

/** Formula-injection-safe CSV cell escaping (SEC-16). */
export function csvEscapeCell(value: string): string {
  let safe = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(safe)) {
    safe = `'${safe}`;
  }
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Generates a UTF-8 BOM CSV formatted for PalGate Web Portal (`portal.pal-es.com`) Excel/CSV import.
 */
export function formatPalGateCsv(
  credentials: AccessCredential[],
  gateMap: Map<string, AccessGate>
): string {
  const header = ['First Name', 'Last Name', 'Phone Number', 'Apartment', 'Gate', 'Parking Spot', 'Status'];
  const rows = credentials
    .filter((c) => c.system === 'parking' && c.credential_type === 'gate_phone')
    .map((c) => {
      const gateName = gateMap.get(c.gate_id)?.name ?? c.gate_id;
      const parts = (c.label || '').trim().split(/\s+/);
      const firstName = parts[0] || `Apt ${c.apartment}`;
      const lastName = parts.slice(1).join(' ') || `דירה ${c.apartment}`;
      return [
        csvEscapeCell(firstName),
        csvEscapeCell(lastName),
        csvEscapeCell(formatPalGatePhone(c.value)),
        csvEscapeCell(c.apartment),
        csvEscapeCell(gateName),
        csvEscapeCell(c.parking_spot),
        csvEscapeCell(c.status),
      ].join(',');
    });
  return `\uFEFF${[header.join(','), ...rows].join('\n')}`;
}

export interface ParsedPalGateRow {
  phoneE164: string;
  rawLabel: string;
}

/**
 * Parses a CSV/TSV export downloaded from `portal.pal-es.com`.
 * Automatically locates phone numbers in each row regardless of column order or localized headers.
 */
export function parsePalGateExportText(text: string): ParsedPalGateRow[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results: ParsedPalGateRow[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const delimiter = line.includes('\t') ? '\t' : line.includes(';') && !line.includes(',') ? ';' : ',';
    const cells = parseCsvLine(line, delimiter).map((c) => c.trim());
    let foundPhone: string | null = null;
    const labelParts: string[] = [];

    for (const cell of cells) {
      const candidate = normalizeIsraeliPhone(cell);
      if (candidate && !foundPhone) {
        foundPhone = candidate;
      } else if (cell && !/^(active|inactive|admin|user|true|false|0|1)$/i.test(cell)) {
        labelParts.push(cell);
      }
    }

    if (foundPhone && !seen.has(foundPhone)) {
      seen.add(foundPhone);
      results.push({
        phoneE164: foundPhone,
        rawLabel: labelParts.slice(0, 3).join(' · ') || foundPhone,
      });
    }
  }

  return results;
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export interface PalGateDriftReport {
  gateId: string;
  matchedCount: number;
  ghostInPalGate: ParsedPalGateRow[];
  missingInPalGate: AccessCredential[];
}

/**
 * Compares a PalGate controller's exported user list against the Registry's expected active
 * phone credentials for that specific gate.
 */
export function computePalGateDrift(params: {
  gateId: string;
  palgateRows: ParsedPalGateRow[];
  credentials: AccessCredential[];
}): PalGateDriftReport {
  const expected = params.credentials.filter(
    (c) =>
      c.system === 'parking' &&
      c.credential_type === 'gate_phone' &&
      c.gate_id === params.gateId &&
      (c.status === 'active' || c.status === 'approved_to_provision')
  );

  const expectedByPhone = new Map<string, AccessCredential>();
  for (const cred of expected) {
    const norm = normalizeIsraeliPhone(cred.value) ?? cred.value;
    expectedByPhone.set(norm, cred);
  }

  const palgatePhones = new Set<string>();
  const ghostInPalGate: ParsedPalGateRow[] = [];
  let matchedCount = 0;

  for (const row of params.palgateRows) {
    palgatePhones.add(row.phoneE164);
    if (expectedByPhone.has(row.phoneE164)) {
      matchedCount++;
    } else {
      ghostInPalGate.push(row);
    }
  }

  const missingInPalGate = expected.filter((c) => {
    const norm = normalizeIsraeliPhone(c.value) ?? c.value;
    return !palgatePhones.has(norm);
  });

  return {
    gateId: params.gateId,
    matchedCount,
    ghostInPalGate,
    missingInPalGate,
  };
}

/** Pluggable hardware integration boundary (Tier 1: manual_queue; Tier 2: webhook/PalGate API). */
export interface AccessHardwareAdapter {
  readonly mode: 'manual_queue' | 'webhook';
  provisionCredential(
    cred: AccessCredential,
    apt: Apartment | null,
    gate: AccessGate | null
  ): Promise<{
    status: 'active' | 'approved_to_provision';
    externalRef?: string;
  }>;
  revokeCredential(
    cred: AccessCredential,
    apt: Apartment | null,
    gate: AccessGate | null
  ): Promise<{
    status: 'revoked' | 'pending_revocation';
  }>;
}

class ManualQueueHardwareAdapter implements AccessHardwareAdapter {
  readonly mode = 'manual_queue' as const;

  async provisionCredential(): Promise<{ status: 'approved_to_provision' }> {
    return { status: 'approved_to_provision' };
  }

  async revokeCredential(): Promise<{ status: 'pending_revocation' }> {
    return { status: 'pending_revocation' };
  }
}

export function getAccessHardwareAdapter(): AccessHardwareAdapter {
  return new ManualQueueHardwareAdapter();
}
