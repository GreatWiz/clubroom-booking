import { getConfig } from '@/lib/config';
import { formatNukiAuthName, generateNukiPin } from '@/lib/nuki/pin';
import type { NukiAuthType, NukiMode } from '@/lib/types';

const NUKI_BASE_URL = 'https://api.nuki.io';

export interface NukiAuthRecord {
  id: string;
  smartlockId: number;
  name: string;
  type: number; // 0 = app, 13 = keypad
  code?: number;
  enabled: boolean;
  allowedFromDate?: string;
  allowedUntilDate?: string;
  accountUserId?: number;
}

export interface NukiLockHealth {
  configured: boolean;
  mockMode: boolean;
  smartlockId: string;
  name: string;
  online: boolean;
  batteryCharge: number | null;
  batteryCritical: boolean;
  keypadPaired: boolean;
  activeAuthCount: number;
  stateName: string;
}

export interface ProvisionKeyInput {
  mode: NukiMode;
  apartment: string;
  residentName: string;
  residentEmail: string;
  date: string;
  startTime: string;
  allowedFromIso: string;
  allowedUntilIso: string;
  purpose?: import('@/lib/nuki/pin').NukiAuthPurpose;
}

export interface ProvisionKeyResult {
  authId: string;
  authType: NukiAuthType;
  accessCode: string; // 6-digit PIN for keypad_pin, or "APP-INVITE-SENT" for app_invite
  status: 'issued' | 'scheduled' | 'not_required';
}

export interface NukiClientInterface {
  getLockHealth(): Promise<NukiLockHealth>;
  listAuthorizations(): Promise<NukiAuthRecord[]>;
  provisionAccess(input: ProvisionKeyInput, now?: Date): Promise<ProvisionKeyResult>;
  revokeAccess(authId: string): Promise<void>;
}

const APP_INVITE_LEAD_WINDOW_MS = 36 * 60 * 60 * 1000; // Nuki app invites expire after 48h; issue within 36h of start

function shouldScheduleAppInvite(allowedFromIso: string, now: Date): boolean {
  const startMs = new Date(allowedFromIso).getTime();
  return startMs - now.getTime() > APP_INVITE_LEAD_WINDOW_MS;
}

class MockNukiClient implements NukiClientInterface {
  private auths = new Map<string, NukiAuthRecord>();

  async getLockHealth(): Promise<NukiLockHealth> {
    return {
      configured: false,
      mockMode: true,
      smartlockId: 'DEMO-LOCK-01',
      name: 'Club Room Door (Demo Simulator)',
      online: true,
      batteryCharge: 86,
      batteryCritical: false,
      keypadPaired: true,
      activeAuthCount: this.auths.size,
      stateName: 'Locked',
    };
  }

  async listAuthorizations(): Promise<NukiAuthRecord[]> {
    return Array.from(this.auths.values());
  }

  async provisionAccess(input: ProvisionKeyInput, now = new Date()): Promise<ProvisionKeyResult> {
    if (input.mode === 'disabled') {
      return { authId: '', authType: 'none', accessCode: '', status: 'not_required' };
    }

    if (input.mode === 'app_invite' && shouldScheduleAppInvite(input.allowedFromIso, now)) {
      return {
        authId: '',
        authType: 'app_invite',
        accessCode: 'SCHEDULED-24H-BEFORE',
        status: 'scheduled',
      };
    }

    const name = formatNukiAuthName(input.apartment, input.date, input.startTime, input.purpose);
    const id = `mock-auth-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    if (input.mode === 'keypad_pin') {
      const existingCodes = Array.from(this.auths.values())
        .map((a) => a.code)
        .filter((c): c is number => typeof c === 'number');
      const pin = generateNukiPin(existingCodes);
      this.auths.set(id, {
        id,
        smartlockId: 0,
        name,
        type: 13,
        code: pin,
        enabled: true,
        allowedFromDate: input.allowedFromIso,
        allowedUntilDate: input.allowedUntilIso,
      });
      return {
        authId: id,
        authType: 'keypad_pin',
        accessCode: String(pin),
        status: 'issued',
      };
    }

    // app_invite mode
    const inviteCode = `NUKI-${Math.floor(100000000 + Math.random() * 900000000)}`;
    this.auths.set(id, {
      id,
      smartlockId: 0,
      name,
      type: 0,
      enabled: true,
      allowedFromDate: input.allowedFromIso,
      allowedUntilDate: input.allowedUntilIso,
    });
    return {
      authId: id,
      authType: 'app_invite',
      accessCode: inviteCode,
      status: 'issued',
    };
  }

  async revokeAccess(authId: string): Promise<void> {
    if (!authId) return;
    this.auths.delete(authId);
  }
}

class LiveNukiWebApiClient implements NukiClientInterface {
  constructor(
    private readonly token: string,
    private readonly smartlockId: string
  ) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${NUKI_BASE_URL}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Nuki API ${init?.method ?? 'GET'} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return undefined as T;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) return undefined as T;
    return (await res.json()) as T;
  }

  async getLockHealth(): Promise<NukiLockHealth> {
    const lock = await this.request<{
      smartlockId: number;
      name: string;
      serverState: number;
      state?: {
        batteryChargeState?: number;
        batteryCritical?: boolean;
        keypadBatteryCritical?: boolean;
        state?: number;
      };
      config?: { keypadPaired?: boolean; keypad2Paired?: boolean };
    }>(`/smartlock/${this.smartlockId}`);

    const auths = await this.listAuthorizations();
    const stateMap: Record<number, string> = {
      0: 'Uncalibrated',
      1: 'Locked',
      2: 'Unlocking',
      3: 'Unlocked',
      4: 'Locking',
      5: 'Unlatched',
    };

    return {
      configured: true,
      mockMode: false,
      smartlockId: String(lock.smartlockId),
      name: lock.name,
      online: lock.serverState === 0,
      batteryCharge: lock.state?.batteryChargeState ?? null,
      batteryCritical: Boolean(lock.state?.batteryCritical),
      keypadPaired: Boolean(lock.config?.keypadPaired || lock.config?.keypad2Paired),
      activeAuthCount: auths.length,
      stateName: stateMap[lock.state?.state ?? -1] ?? 'Unknown',
    };
  }

  async listAuthorizations(): Promise<NukiAuthRecord[]> {
    return this.request<NukiAuthRecord[]>(`/smartlock/${this.smartlockId}/auth`);
  }

  private async ensureAccountUser(name: string, email: string): Promise<number> {
    const users = await this.request<Array<{ accountUserId: number; email: string }>>('/account/user');
    const existing = users.find((u) => u.email.toLowerCase() === email.toLowerCase());
    if (existing) return existing.accountUserId;

    const created = await this.request<{ accountUserId: number }>('/account/user', {
      method: 'PUT',
      body: JSON.stringify({ email, name: name.slice(0, 32) }),
    });
    return created.accountUserId;
  }

  private async findCreatedAuth(name: string, code?: number): Promise<NukiAuthRecord | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 1500));
      }
      const auths = await this.listAuthorizations();
      const match = auths.find((a) => {
        if (code !== undefined) return a.type === 13 && a.code === code;
        return a.name === name;
      });
      if (match) return match;
    }
    return null;
  }

  async provisionAccess(input: ProvisionKeyInput, now = new Date()): Promise<ProvisionKeyResult> {
    if (input.mode === 'disabled') {
      return { authId: '', authType: 'none', accessCode: '', status: 'not_required' };
    }

    if (input.mode === 'app_invite' && shouldScheduleAppInvite(input.allowedFromIso, now)) {
      return {
        authId: '',
        authType: 'app_invite',
        accessCode: 'SCHEDULED-24H-BEFORE',
        status: 'scheduled',
      };
    }

    const name = formatNukiAuthName(input.apartment, input.date, input.startTime, input.purpose);

    if (input.mode === 'keypad_pin') {
      const existing = await this.listAuthorizations();
      const existingCodes = existing
        .map((a) => a.code)
        .filter((c): c is number => typeof c === 'number');
      const pin = generateNukiPin(existingCodes);

      await this.request<void>(`/smartlock/${this.smartlockId}/auth`, {
        method: 'PUT',
        body: JSON.stringify({
          name,
          type: 13,
          code: pin,
          allowedFromDate: input.allowedFromIso,
          allowedUntilDate: input.allowedUntilIso,
          allowedWeekDays: 127,
          allowedFromTime: 0,
          allowedUntilTime: 0,
          remoteAllowed: false,
          smartActionsEnabled: false,
        }),
      });

      const created = await this.findCreatedAuth(name, pin);
      return {
        authId: created?.id ?? '',
        authType: 'keypad_pin',
        accessCode: String(pin),
        status: 'issued',
      };
    }

    // app_invite mode (type: 0)
    const accountUserId = await this.ensureAccountUser(input.residentName, input.residentEmail);
    await this.request<void>(`/smartlock/${this.smartlockId}/auth`, {
      method: 'PUT',
      body: JSON.stringify({
        name,
        type: 0,
        accountUserId,
        allowedFromDate: input.allowedFromIso,
        allowedUntilDate: input.allowedUntilIso,
        allowedWeekDays: 127,
        allowedFromTime: 0,
        allowedUntilTime: 0,
        remoteAllowed: false,
        smartActionsEnabled: false,
      }),
    });

    const created = await this.findCreatedAuth(name);
    return {
      authId: created?.id ?? '',
      authType: 'app_invite',
      accessCode: 'NUKI-APP-INVITE-EMAILED',
      status: 'issued',
    };
  }

  async revokeAccess(authId: string): Promise<void> {
    if (!authId) return;
    try {
      await this.request<void>(`/smartlock/${this.smartlockId}/auth/${authId}`, {
        method: 'DELETE',
      });
    } catch (err) {
      // HTTP 404 means the authorization was already expired/removed in Nuki Web (idempotent success)
      if (err instanceof Error && err.message.includes('(404)')) {
        return;
      }
      throw err;
    }
  }
}

let singletonClient: NukiClientInterface | null = null;

export function setNukiClientForTests(client: NukiClientInterface | null): void {
  singletonClient = client;
}

export function getNukiClient(): NukiClientInterface {
  if (singletonClient) return singletonClient;
  const cfg = getConfig();
  if (!cfg.DEMO_MODE && cfg.NUKI_API_TOKEN && cfg.NUKI_SMARTLOCK_ID) {
    singletonClient = new LiveNukiWebApiClient(cfg.NUKI_API_TOKEN, cfg.NUKI_SMARTLOCK_ID);
  } else {
    singletonClient = new MockNukiClient();
  }
  return singletonClient;
}
