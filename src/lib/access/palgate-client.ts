import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AppConfig } from '@/lib/config';
import { formatPalGatePhone } from '@/lib/access/palgate';
import {
  PALGATE_DEVICE_ID_REGEX,
  type PalGateDeviceSummary,
  type PalGateRemoteUser,
} from '@/lib/access/palgate-sync';
import {
  derivePalGateToken,
  scrubPalGateSecrets,
  type PalGateTokenType,
} from '@/lib/access/palgate-token';

/**
 * Server-only PalGate Linked-Device HTTP Client (`api1.pal-es.com/v1/bt/`).
 *
 * SECURITY INVARIANT: This client intentionally NEVER implements `openGate`, relay latching,
 * or arbitrary-path proxying. It exposes only user/device discovery & user CRUD.
 */

const PROD_PALGATE_BASE_URL = 'https://api1.pal-es.com/v1/bt';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MB cap
const PAGE_LIMIT = 50;
const MAX_USER_PAGES = 40; // up to 2,000 users per controller

export class PalGateAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PalGateAuthError';
  }
}

export class PalGateApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = 'PalGateApiError';
  }
}

export interface PalGateAddUserInput {
  id: string; // 9725XXXXXXXX
  firstname: string;
  lastname: string;
  output1: boolean;
  output2: boolean;
  dialToOpen: boolean;
}

export interface PalGateUpdateUserInput {
  id: string;
  firstname?: string;
  lastname?: string;
  output1?: boolean;
  output2?: boolean;
  dialToOpen?: boolean;
}

export interface PalGateClient {
  readonly mode: 'live' | 'demo';
  readonly linkedPhone: string;
  listDevices(): Promise<PalGateDeviceSummary[]>;
  getDevice(deviceId: string): Promise<PalGateDeviceSummary>;
  listAllDeviceUsers(deviceId: string): Promise<PalGateRemoteUser[]>;
  addDeviceUser(deviceId: string, user: PalGateAddUserInput): Promise<void>;
  updateDeviceUser(deviceId: string, user: PalGateUpdateUserInput): Promise<void>;
  deleteDeviceUser(deviceId: string, remoteUserId: string): Promise<void>;
}

const rawDeviceSchema = z
  .object({
    _id: z.string().optional(),
    id: z.string().optional(),
    name1: z.string().optional(),
    name2: z.string().optional(),
    output1: z.boolean().optional(),
    output2: z.boolean().optional(),
    admin: z.boolean().optional(),
  })
  .passthrough();

const rawUserSchema = z
  .object({
    id: z.union([z.string(), z.number()]).transform((v) => String(v)),
    firstname: z.string().optional(),
    lastname: z.string().optional(),
    admin: z.boolean().optional(),
    output1: z.boolean().optional(),
    output2: z.boolean().optional(),
    dialToOpen: z.boolean().optional(),
  })
  .passthrough();

const devicesResponseSchema = z
  .object({
    err: z.unknown().optional(),
    msg: z.string().optional(),
    devices: z.array(rawDeviceSchema).optional(),
  })
  .passthrough();

const singleDeviceResponseSchema = z
  .object({
    err: z.unknown().optional(),
    msg: z.string().optional(),
    device: rawDeviceSchema.optional(),
  })
  .passthrough();

const usersPageResponseSchema = z
  .object({
    err: z.unknown().optional(),
    msg: z.string().optional(),
    users: z.array(rawUserSchema).optional(),
    list: z.array(rawUserSchema).optional(),
    count: z.number().optional(),
  })
  .passthrough();

const mutationResponseSchema = z
  .object({
    err: z.unknown().optional(),
    msg: z.string().optional(),
  })
  .passthrough();

function mapRawDevice(raw: z.infer<typeof rawDeviceSchema>): PalGateDeviceSummary {
  const deviceId = String(raw.id || raw._id || '').trim();
  const outputs: Array<{ relay: '1' | '2'; name: string }> = [];
  outputs.push({ relay: '1', name: raw.name1 || `${deviceId} (יציאה 1)` });
  if (raw.output2 !== undefined || raw.name2) {
    outputs.push({ relay: '2', name: raw.name2 || `${deviceId} (יציאה 2)` });
  }
  return {
    deviceId,
    name: raw.name1 || deviceId,
    outputs,
    isAdmin: Boolean(raw.admin),
  };
}

function assertValidDeviceId(deviceId: string): string {
  const trimmed = deviceId.trim();
  if (!PALGATE_DEVICE_ID_REGEX.test(trimmed)) {
    throw new PalGateApiError('מזהה בקר PalGate אינו תקין.');
  }
  return encodeURIComponent(trimmed);
}

function resolveAllowedBaseUrl(rawOverride: string | undefined, isProd: boolean): string {
  const trimmed = (rawOverride ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return PROD_PALGATE_BASE_URL;
  if (isProd) {
    throw new PalGateApiError('PALGATE_API_BASE_URL override is forbidden in production.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PalGateApiError('Invalid PALGATE_API_BASE_URL.');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')
  ) {
    throw new PalGateApiError(
      'PALGATE_API_BASE_URL override is restricted to localhost / 127.0.0.1 (http/https) in non-production.'
    );
  }
  return trimmed;
}

export class LivePalGateClient implements PalGateClient {
  readonly mode = 'live' as const;
  readonly linkedPhone: string;
  private readonly sessionTokenHex: string;
  private readonly tokenType: PalGateTokenType;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: {
    phoneDigits: string;
    sessionTokenHex: string;
    tokenType: PalGateTokenType;
    baseUrlOverride?: string;
    isProductionRuntime?: boolean;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }) {
    this.linkedPhone = formatPalGatePhone(opts.phoneDigits);
    this.sessionTokenHex = opts.sessionTokenHex.trim();
    this.tokenType = opts.tokenType;
    this.baseUrl = resolveAllowedBaseUrl(opts.baseUrlOverride, Boolean(opts.isProductionRuntime));
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 4500;
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    relPath: string,
    schema: z.ZodType<T>,
    body?: Record<string, unknown>
  ): Promise<T> {
    const derived = derivePalGateToken({
      sessionTokenHex: this.sessionTokenHex,
      phoneDigits: this.linkedPhone,
      tokenType: this.tokenType,
    });
    const secrets = [this.sessionTokenHex, derived];
    const url = `${this.baseUrl}/${relPath.replace(/^\/+/, '')}`;

    try {
      const res = await this.fetchImpl(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-bt-token': derived,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

      if (res.status === 401 || res.status === 403) {
        throw new PalGateAuthError(
          'חיבור המכשיר המקושר ל-PalGate פג תוקף או בוטל. יש לקשר מחדש באמצעות npm run palgate:link.'
        );
      }

      const contentLength = Number(res.headers.get('content-length') ?? '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
        throw new PalGateApiError('תגובת שרת PalGate גדולה מדי.', res.status);
      }

      const rawText = await res.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) {
        throw new PalGateApiError('תגובת שרת PalGate גדולה מדי.', res.status);
      }

      if (!res.ok) {
        throw new PalGateApiError(
          scrubPalGateSecrets(`שגיאת PalGate (HTTP ${res.status}).`, secrets),
          res.status
        );
      }

      let parsedJson: unknown;
      try {
        parsedJson = rawText ? JSON.parse(rawText) : {};
      } catch {
        throw new PalGateApiError('תגובה לא תקינה משרת PalGate.', res.status);
      }

      const validated = schema.safeParse(parsedJson);
      if (!validated.success) {
        throw new PalGateApiError('מבנה תגובה לא צפוי משרת PalGate.', res.status);
      }

      const data = validated.data as Record<string, unknown>;
      if (data.err) {
        const msg = typeof data.msg === 'string' ? data.msg : 'שגיאת בקר PalGate';
        if (/unauthoriz|token|secondary/i.test(msg)) {
          throw new PalGateAuthError(
            scrubPalGateSecrets(`שגיאת הרשאת PalGate: ${msg}`, secrets)
          );
        }
        throw new PalGateApiError(scrubPalGateSecrets(`שגיאת PalGate: ${msg}`, secrets), res.status);
      }

      return validated.data;
    } catch (err) {
      if (err instanceof PalGateAuthError || err instanceof PalGateApiError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : 'שגיאת תקשורת מול PalGate';
      throw new PalGateApiError(scrubPalGateSecrets(`תקשורת מול PalGate נכשלה: ${msg}`, secrets));
    }
  }

  async listDevices(): Promise<PalGateDeviceSummary[]> {
    const data = await this.requestJson('GET', 'devices/', devicesResponseSchema);
    return (data.devices ?? []).map(mapRawDevice).filter((d) => Boolean(d.deviceId));
  }

  async getDevice(deviceId: string): Promise<PalGateDeviceSummary> {
    const safeId = assertValidDeviceId(deviceId);
    const data = await this.requestJson('GET', `device/${safeId}`, singleDeviceResponseSchema);
    const raw = data.device ?? (data as unknown as z.infer<typeof rawDeviceSchema>);
    return mapRawDevice(raw);
  }

  async listAllDeviceUsers(deviceId: string): Promise<PalGateRemoteUser[]> {
    const safeId = assertValidDeviceId(deviceId);
    const allUsers: PalGateRemoteUser[] = [];
    const seenIds = new Set<string>();
    let truncated = false;

    for (let page = 0; page < MAX_USER_PAGES; page++) {
      const skip = page * PAGE_LIMIT;
      const data = await this.requestJson(
        'GET',
        `device/${safeId}/users-v2?skip=${skip}&limit=${PAGE_LIMIT}`,
        usersPageResponseSchema
      );
      const batch = data.users ?? data.list ?? [];
      let addedInPage = 0;
      for (const u of batch) {
        if (seenIds.has(u.id)) continue;
        seenIds.add(u.id);
        addedInPage++;
        allUsers.push({
          id: u.id,
          firstname: u.firstname,
          lastname: u.lastname,
          admin: u.admin,
          output1: u.output1,
          output2: u.output2,
          dialToOpen: u.dialToOpen,
        });
      }
      if (batch.length < PAGE_LIMIT || addedInPage === 0) {
        break;
      }
      if (typeof data.count === 'number' && allUsers.length >= data.count) {
        break;
      }
      if (page === MAX_USER_PAGES - 1) {
        truncated = true;
      }
    }

    if (truncated) {
      throw new PalGateApiError(
        `רשימת המשתמשים בבקר ${deviceId} חורגת ממגבלת הבטיחות (${MAX_USER_PAGES * PAGE_LIMIT}) ולכן הסנכרון לבקר זה נעצר.`
      );
    }

    return allUsers;
  }

  async addDeviceUser(deviceId: string, user: PalGateAddUserInput): Promise<void> {
    const safeId = assertValidDeviceId(deviceId);
    const cleanPhone = formatPalGatePhone(user.id);
    if (!/^\d{9,15}$/.test(cleanPhone)) {
      throw new PalGateApiError('מספר טלפון לא תקין להוספה ב-PalGate.');
    }
    await this.requestJson('POST', `device/${safeId}/user`, mutationResponseSchema, {
      id: cleanPhone,
      firstname: user.firstname,
      lastname: user.lastname,
      output1: user.output1,
      output2: user.output2,
      dialToOpen: user.dialToOpen,
      admin: false,
    });
  }

  async updateDeviceUser(deviceId: string, user: PalGateUpdateUserInput): Promise<void> {
    const safeId = assertValidDeviceId(deviceId);
    const cleanId = user.id.trim();
    if (!cleanId) {
      throw new PalGateApiError('מזהה משתמש ריק לעדכון ב-PalGate.');
    }
    // Intentionally omit `admin` on PUT so PalGate preserves existing admin status untouched.
    const body: Record<string, unknown> = { id: cleanId };
    if (user.firstname !== undefined) body.firstname = user.firstname;
    if (user.lastname !== undefined) body.lastname = user.lastname;
    if (user.output1 !== undefined) body.output1 = user.output1;
    if (user.output2 !== undefined) body.output2 = user.output2;
    if (user.dialToOpen !== undefined) body.dialToOpen = user.dialToOpen;

    await this.requestJson('PUT', `device/${safeId}/user`, mutationResponseSchema, body);
  }

  async deleteDeviceUser(deviceId: string, remoteUserId: string): Promise<void> {
    const safeId = assertValidDeviceId(deviceId);
    const cleanId = remoteUserId.trim();
    if (!cleanId) {
      throw new PalGateApiError('מזהה משתמש ריק להסרה מ-PalGate.');
    }
    await this.requestJson(
      'DELETE',
      `device/${safeId}/user?pn=${encodeURIComponent(cleanId)}`,
      mutationResponseSchema
    );
  }
}

/* ============================================================================
 * Disk-Backed Demo Simulator (DEMO_MODE=true)
 * Stored in `.demo-data/palgate-sim.json` (auto-wiped by e2e/global-setup.ts)
 * ============================================================================ */

interface DemoPalGateStore {
  devices: PalGateDeviceSummary[];
  usersByDevice: Record<string, PalGateRemoteUser[]>;
}

export const DEMO_PALGATE_LINKED_PHONE = '972501111111';

export function buildDefaultDemoPalGateStore(): DemoPalGateStore {
  return {
    devices: [
      {
        deviceId: 'PAL-DEMO-CTRL-1',
        name: 'בקר חניה ראשי + מפלס -1',
        outputs: [
          { relay: '1', name: 'שער חניה ראשי' },
          { relay: '2', name: 'שער חניה מפלס -1' },
        ],
        isAdmin: true,
      },
      {
        deviceId: 'PAL-DEMO-CTRL-2',
        name: 'בקר חניה מפלס -2',
        outputs: [{ relay: '1', name: 'שער חניה מפלס -2' }],
        isAdmin: true,
      },
    ],
    usersByDevice: {
      'PAL-DEMO-CTRL-1': [
        {
          id: '972501111111',
          firstname: 'דירה 1א',
          lastname: 'מאיה לוי (ועד)',
          admin: true,
          output1: true,
          output2: true,
          dialToOpen: true,
        },
        {
          id: '972502222222',
          firstname: 'דירה 4ב',
          lastname: 'דנה כהן',
          admin: false,
          output1: true,
          output2: true,
          dialToOpen: true,
        },
        {
          id: '972508889999',
          firstname: 'שוכר לשעבר',
          lastname: '(מספר רפאים)',
          admin: false,
          output1: true,
          output2: true,
          dialToOpen: true,
        },
      ],
      'PAL-DEMO-CTRL-2': [
        {
          id: '972501111111',
          firstname: 'דירה 1א',
          lastname: 'מאיה לוי (ועד)',
          admin: true,
          output1: true,
          output2: false,
          dialToOpen: true,
        },
        {
          id: '972503333333',
          firstname: 'דירה 7ג',
          lastname: 'עומר שפירא',
          admin: false,
          output1: true,
          output2: false,
          dialToOpen: true,
        },
        {
          id: '972526665544',
          firstname: 'דירה 7ג',
          lastname: 'גיא מזרחי (שוכר קודם)',
          admin: false,
          output1: true,
          output2: false,
          dialToOpen: true,
        },
      ],
    },
  };
}

export class DemoPalGateClient implements PalGateClient {
  readonly mode = 'demo' as const;
  readonly linkedPhone = DEMO_PALGATE_LINKED_PHONE;
  private readonly filePath: string;

  constructor(demoDir = path.join(process.cwd(), '.demo-data')) {
    this.filePath = path.join(demoDir, 'palgate-sim.json');
  }

  private readStore(): DemoPalGateStore {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as DemoPalGateStore;
        if (Array.isArray(parsed.devices) && parsed.usersByDevice) {
          return parsed;
        }
      }
    } catch {
      // fall through to seed
    }
    const seeded = buildDefaultDemoPalGateStore();
    this.writeStore(seeded);
    return seeded;
  }

  private writeStore(store: DemoPalGateStore): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(store, null, 2), 'utf8');
  }

  async listDevices(): Promise<PalGateDeviceSummary[]> {
    return this.readStore().devices;
  }

  async getDevice(deviceId: string): Promise<PalGateDeviceSummary> {
    const found = this.readStore().devices.find((d) => d.deviceId === deviceId);
    if (!found) throw new PalGateApiError(`בקר ${deviceId} לא נמצא בסימולטור.`);
    return found;
  }

  async listAllDeviceUsers(deviceId: string): Promise<PalGateRemoteUser[]> {
    const store = this.readStore();
    return [...(store.usersByDevice[deviceId] ?? [])];
  }

  async addDeviceUser(deviceId: string, user: PalGateAddUserInput): Promise<void> {
    const store = this.readStore();
    const list = store.usersByDevice[deviceId] ?? [];
    const idx = list.findIndex((u) => u.id === user.id);
    const next: PalGateRemoteUser = {
      id: user.id,
      firstname: user.firstname,
      lastname: user.lastname,
      output1: user.output1,
      output2: user.output2,
      dialToOpen: user.dialToOpen,
      admin: false,
    };
    if (idx >= 0) list[idx] = { ...list[idx], ...next, admin: list[idx].admin };
    else list.push(next);
    store.usersByDevice[deviceId] = list;
    this.writeStore(store);
  }

  async updateDeviceUser(deviceId: string, user: PalGateUpdateUserInput): Promise<void> {
    const store = this.readStore();
    const list = store.usersByDevice[deviceId] ?? [];
    const idx = list.findIndex((u) => u.id === user.id);
    if (idx < 0) throw new PalGateApiError(`משתמש ${user.id} לא נמצא בבקר ${deviceId}.`, 404);
    list[idx] = {
      ...list[idx],
      ...(user.firstname !== undefined ? { firstname: user.firstname } : {}),
      ...(user.lastname !== undefined ? { lastname: user.lastname } : {}),
      ...(user.output1 !== undefined ? { output1: user.output1 } : {}),
      ...(user.output2 !== undefined ? { output2: user.output2 } : {}),
      ...(user.dialToOpen !== undefined ? { dialToOpen: user.dialToOpen } : {}),
    };
    store.usersByDevice[deviceId] = list;
    this.writeStore(store);
  }

  async deleteDeviceUser(deviceId: string, remoteUserId: string): Promise<void> {
    const store = this.readStore();
    const list = store.usersByDevice[deviceId] ?? [];
    store.usersByDevice[deviceId] = list.filter((u) => u.id !== remoteUserId);
    this.writeStore(store);
  }
}

/**
 * Factory with hard DEMO_MODE kill-switch:
 * - When DEMO_MODE=true, NEVER talks to real api1.pal-es.com even if env vars exist.
 * - When DEMO_MODE=false and env vars are unset, returns null (unconfigured; never mocks).
 */
export function getPalGateClient(cfg: AppConfig): PalGateClient | null {
  if (cfg.DEMO_MODE) {
    return new DemoPalGateClient();
  }
  const phone = cfg.PALGATE_PHONE?.trim();
  const sessionToken = cfg.PALGATE_SESSION_TOKEN?.trim();
  if (!phone || !sessionToken) {
    return null;
  }
  const parsedType = Number(cfg.PALGATE_TOKEN_TYPE || '2');
  const tokenType: PalGateTokenType =
    parsedType === 0 || parsedType === 1 || parsedType === 2 ? parsedType : 2;

  return new LivePalGateClient({
    phoneDigits: phone,
    sessionTokenHex: sessionToken,
    tokenType,
    baseUrlOverride: cfg.PALGATE_API_BASE_URL,
    isProductionRuntime: cfg.IS_PRODUCTION_RUNTIME,
  });
}
