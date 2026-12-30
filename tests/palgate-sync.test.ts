import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  computePalGateSyncPlan,
  formatPalGateUserName,
  parsePhysicalDeviceRef,
  type PalGateDeviceSummary,
  type PalGateRemoteUser,
} from '@/lib/access/palgate-sync';
import {
  LivePalGateClient,
  PalGateApiError,
  PalGateAuthError,
  getPalGateClient,
  type PalGateAddUserInput,
  type PalGateClient,
  type PalGateUpdateUserInput,
} from '@/lib/access/palgate-client';
import {
  executePalGateSync,
  previewPalGateSync,
  signPalGatePlanToken,
  verifyPalGatePlanToken,
} from '@/lib/access/palgate-service';
import { offboardResident, reviewRegistrationRequest } from '@/lib/registry/service';
import { setRepositoryForTests } from '@/lib/sheets/repository';
import { parseConfig } from '@/lib/config';
import { InMemoryRepo } from './helpers/in-memory-repo';
import type { AccessCredential, AccessGate, Resident } from '@/lib/types';

const TEST_GATES: AccessGate[] = [
  {
    gate_id: 'GATE-MAIN',
    name: 'שער חניה ראשי',
    system: 'parking',
    palgate_device_id: 'CTRL-DUAL-1',
    relay: '1',
    active: true,
  },
  {
    gate_id: 'GATE-L1',
    name: 'שער חניה מפלס -1',
    system: 'parking',
    palgate_device_id: 'CTRL-DUAL-1',
    relay: '2',
    active: true,
  },
  {
    gate_id: 'GATE-L2',
    name: 'שער חניה מפלס -2',
    system: 'parking',
    palgate_device_id: 'CTRL-SINGLE-2',
    relay: '1',
    active: true,
  },
  {
    gate_id: 'INTERCOM-MAIN',
    name: 'אינטרקום דלת כניסה',
    system: 'intercom',
    palgate_device_id: '',
    relay: '',
    active: true,
  },
];

function makeCred(overrides: Partial<AccessCredential>): AccessCredential {
  const now = '2026-12-30T10:00:00.000Z';
  return {
    credential_id: overrides.credential_id ?? 'ACC-1',
    apartment: overrides.apartment ?? '4ב',
    resident_id: overrides.resident_id ?? 'RES-001',
    system: overrides.system ?? 'parking',
    gate_id: overrides.gate_id ?? 'GATE-MAIN',
    credential_type: overrides.credential_type ?? 'gate_phone',
    value: overrides.value ?? '+972502222222',
    label: overrides.label ?? 'דנה כהן',
    parking_spot: overrides.parking_spot ?? 'P-14',
    status: overrides.status ?? 'approved_to_provision',
    external_ref: overrides.external_ref ?? '',
    requested_at: overrides.requested_at ?? now,
    provisioned_at: overrides.provisioned_at ?? '',
    provisioned_by: overrides.provisioned_by ?? '',
    revoked_at: overrides.revoked_at ?? '',
    notes: overrides.notes ?? '',
  };
}

class FakePalGateClient implements PalGateClient {
  readonly mode = 'live' as const;
  readonly linkedPhone: string;
  devices: PalGateDeviceSummary[];
  usersByDevice: Record<string, PalGateRemoteUser[]>;
  calls: Array<{ op: string; deviceId?: string; payload?: unknown }> = [];
  failOn?: (op: string, deviceId: string, payload?: unknown) => Error | null;

  constructor(params: {
    linkedPhone?: string;
    devices?: PalGateDeviceSummary[];
    usersByDevice?: Record<string, PalGateRemoteUser[]>;
  }) {
    this.linkedPhone = params.linkedPhone ?? '972501111111';
    this.devices = params.devices ?? [
      {
        deviceId: 'CTRL-DUAL-1',
        name: 'בקר ראשי + -1',
        outputs: [
          { relay: '1', name: 'ראשי' },
          { relay: '2', name: 'מפלס -1' },
        ],
        isAdmin: true,
      },
      {
        deviceId: 'CTRL-SINGLE-2',
        name: 'בקר -2',
        outputs: [{ relay: '1', name: 'מפלס -2' }],
        isAdmin: true,
      },
    ];
    this.usersByDevice = structuredClone(params.usersByDevice ?? {});
  }

  async listDevices(): Promise<PalGateDeviceSummary[]> {
    this.calls.push({ op: 'listDevices' });
    return structuredClone(this.devices);
  }

  async getDevice(deviceId: string): Promise<PalGateDeviceSummary> {
    this.calls.push({ op: 'getDevice', deviceId });
    const found = this.devices.find((d) => d.deviceId === deviceId);
    if (!found) throw new PalGateApiError('Not found', 404);
    return structuredClone(found);
  }

  async listAllDeviceUsers(deviceId: string): Promise<PalGateRemoteUser[]> {
    this.calls.push({ op: 'listAllDeviceUsers', deviceId });
    const err = this.failOn?.('listAllDeviceUsers', deviceId);
    if (err) throw err;
    return structuredClone(this.usersByDevice[deviceId] ?? []);
  }

  async addDeviceUser(deviceId: string, user: PalGateAddUserInput): Promise<void> {
    this.calls.push({ op: 'addDeviceUser', deviceId, payload: user });
    const err = this.failOn?.('addDeviceUser', deviceId, user);
    if (err) throw err;
    const list = this.usersByDevice[deviceId] ?? [];
    list.push({
      id: user.id,
      firstname: user.firstname,
      lastname: user.lastname,
      admin: false,
      output1: user.output1,
      output2: user.output2,
      dialToOpen: user.dialToOpen,
    });
    this.usersByDevice[deviceId] = list;
  }

  async updateDeviceUser(deviceId: string, user: PalGateUpdateUserInput): Promise<void> {
    this.calls.push({ op: 'updateDeviceUser', deviceId, payload: user });
    const err = this.failOn?.('updateDeviceUser', deviceId, user);
    if (err) throw err;
    const list = this.usersByDevice[deviceId] ?? [];
    const target = list.find((u) => u.id === user.id);
    if (!target) throw new PalGateApiError('Not found', 404);
    if (user.firstname !== undefined) target.firstname = user.firstname;
    if (user.lastname !== undefined) target.lastname = user.lastname;
    if (user.output1 !== undefined) target.output1 = user.output1;
    if (user.output2 !== undefined) target.output2 = user.output2;
    if (user.dialToOpen !== undefined) target.dialToOpen = user.dialToOpen;
  }

  async deleteDeviceUser(deviceId: string, remoteUserId: string): Promise<void> {
    this.calls.push({ op: 'deleteDeviceUser', deviceId, payload: remoteUserId });
    const err = this.failOn?.('deleteDeviceUser', deviceId, remoteUserId);
    if (err) throw err;
    this.usersByDevice[deviceId] = (this.usersByDevice[deviceId] ?? []).filter(
      (u) => u.id !== remoteUserId
    );
  }
}

describe('PalGate pure sync planner (dual-relay, safety shields, ghosts, decoupling)', () => {
  it('parses physical device refs, rejects invalid IDs and relay conflicts', () => {
    expect(parsePhysicalDeviceRef('CTRL-1', '2').ref).toEqual({
      physicalDeviceId: 'CTRL-1',
      relay: '2',
    });
    expect(parsePhysicalDeviceRef('CTRL-1:2', '').ref).toEqual({
      physicalDeviceId: 'CTRL-1',
      relay: '2',
    });
    expect(parsePhysicalDeviceRef('CTRL-1:1', '2').error).toMatch(/סתירה/);
    expect(parsePhysicalDeviceRef('../etc/passwd', '1').error).toMatch(/לא תקינים/);
  });

  it('formats apartment-prefixed PalGate names cleanly without duplicating apartment', () => {
    expect(formatPalGateUserName('4ב', 'דנה כהן')).toEqual({
      firstname: 'דירה 4ב',
      lastname: 'דנה כהן',
    });
    expect(formatPalGateUserName('4ב', 'דירה 4ב')).toEqual({
      firstname: 'דירה 4ב',
      lastname: '',
    });
  });

  it('merges dual-relay gates on one physical controller into a single ADD with output1=true & output2=true', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({ credential_id: 'A1', gate_id: 'GATE-MAIN', value: '+972541112233' }),
        makeCred({ credential_id: 'A2', gate_id: 'GATE-L1', value: '+972541112233' }),
      ],
      remoteByDevice: { 'CTRL-DUAL-1': { users: [] }, 'CTRL-SINGLE-2': { users: [] } },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(1);
    const op = plan.operations[0];
    expect(op.kind).toBe('add');
    expect(op.physicalDeviceId).toBe('CTRL-DUAL-1');
    expect(op.phoneE164).toBe('+972541112233');
    expect(op.remoteUserId).toBe('972541112233');
    expect(op.desiredOutput1).toBe(true);
    expect(op.desiredOutput2).toBe(true);
    expect(op.activateCredentialIds).toEqual(['A1', 'A2']);
    expect(op.revokeCredentialIds).toEqual([]);
  });

  it('issues UPDATE (never DELETE) when revoking one relay while another relay on the same controller remains active', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({ credential_id: 'A1', gate_id: 'GATE-MAIN', status: 'active' }),
        makeCred({ credential_id: 'A2', gate_id: 'GATE-L1', status: 'pending_revocation' }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': {
          users: [
            {
              id: '972502222222',
              firstname: 'דירה 4ב',
              lastname: 'דנה כהן',
              admin: false,
              output1: true,
              output2: true,
              dialToOpen: true,
            },
          ],
        },
        'CTRL-SINGLE-2': { users: [] },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(1);
    const op = plan.operations[0];
    expect(op.kind).toBe('update');
    expect(op.desiredOutput1).toBe(true);
    expect(op.desiredOutput2).toBe(false);
    expect(op.revokeCredentialIds).toEqual(['A2']);
    expect(op.activateCredentialIds).toEqual([]);
  });

  it('preserves an unmanaged relay (output2=true) via UPDATE instead of DELETE on a single-mapped controller', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({
          credential_id: 'B1',
          gate_id: 'GATE-L2',
          value: '+972503333333',
          status: 'pending_revocation',
        }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': { users: [] },
        'CTRL-SINGLE-2': {
          users: [
            {
              id: '972503333333',
              firstname: 'דירה 7ג',
              lastname: 'עומר',
              admin: false,
              output1: true,
              output2: true, // Unmanaged relay 2 on CTRL-SINGLE-2 must be preserved!
              dialToOpen: true,
            },
          ],
        },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].kind).toBe('update');
    expect(plan.operations[0].desiredOutput1).toBe(false);
    expect(plan.operations[0].desiredOutput2).toBe(true);
  });

  it('issues DELETE only when both outputs become false and explicitly queued', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({
          credential_id: 'B1',
          gate_id: 'GATE-L2',
          value: '+972526665544',
          status: 'pending_revocation',
        }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': { users: [] },
        'CTRL-SINGLE-2': {
          users: [
            {
              id: '972526665544',
              firstname: 'דירה 7ג',
              lastname: 'שוכר קודם',
              admin: false,
              output1: true,
              output2: false,
              dialToOpen: true,
            },
          ],
        },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].kind).toBe('remove');
    expect(plan.operations[0].revokeCredentialIds).toEqual(['B1']);
  });

  it('emits reconcile_sheet_only when controller already matches desired state (crash recovery)', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({
          credential_id: 'A1',
          gate_id: 'GATE-L2',
          value: '+972503333333',
          status: 'approved_to_provision',
        }),
        makeCred({
          credential_id: 'A2',
          gate_id: 'GATE-L2',
          value: '+972509990000',
          status: 'pending_revocation',
        }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': { users: [] },
        'CTRL-SINGLE-2': {
          users: [
            {
              id: '972503333333',
              firstname: 'דירה 4ב',
              lastname: 'דנה כהן',
              admin: false,
              output1: true,
              output2: false,
              dialToOpen: true,
            },
          ],
        },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(2);
    expect(plan.operations.every((o) => o.kind === 'reconcile_sheet_only')).toBe(true);
    expect(plan.counts.reconcileSheetOnly).toBe(2);
    expect(plan.counts.add).toBe(0);
    expect(plan.counts.remove).toBe(0);
  });

  it('hard-shields linkedAdminPhone and any remote admin:true user from removal/demotion', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({
          credential_id: 'ADM-1',
          gate_id: 'GATE-MAIN',
          value: '+972501111111',
          status: 'pending_revocation',
        }),
        makeCred({
          credential_id: 'ADM-2',
          gate_id: 'GATE-MAIN',
          value: '+972501112222',
          status: 'pending_revocation',
        }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': {
          users: [
            {
              id: '972501111111',
              firstname: 'ועד 1',
              lastname: '',
              admin: false, // Even if flag omitted, linkedAdminPhone is shielded!
              output1: true,
              output2: false,
              dialToOpen: true,
            },
            {
              id: '972501112222',
              firstname: 'ועד 2',
              lastname: '',
              admin: true,
              output1: true,
              output2: false,
              dialToOpen: true,
            },
          ],
        },
        'CTRL-SINGLE-2': { users: [] },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(0);
    expect(plan.protectedUsers).toHaveLength(2);
    expect(plan.counts.protected).toBe(2);
  });

  it('surfaces unmanaged remote users as read-only ghosts (never auto-deletes) and ignores intercom/license_plate credentials', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({
          credential_id: 'IC-1',
          system: 'intercom',
          gate_id: 'INTERCOM-MAIN',
          credential_type: 'intercom_phone',
          value: '+972507777777',
          status: 'approved_to_provision',
        }),
        makeCred({
          credential_id: 'PL-1',
          system: 'parking',
          gate_id: 'GATE-MAIN',
          credential_type: 'license_plate',
          value: '12-345-67',
          status: 'approved_to_provision',
        }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': {
          users: [
            {
              id: '972508889999',
              firstname: 'שוכר לשעבר',
              lastname: '',
              admin: false,
              output1: true,
              output2: true,
              dialToOpen: true,
            },
          ],
        },
        'CTRL-SINGLE-2': { users: [] },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(0);
    expect(plan.ghosts).toHaveLength(1);
    expect(plan.ghosts[0].phoneE164).toBe('+972508889999');
    expect(plan.ghosts[0].remoteUserId).toBe('972508889999');
  });
});

describe('LivePalGateClient & getPalGateClient safety invariants', () => {
  const SESSION_HEX = '000102030405060708090a0b0c0d0e0f';

  it('never exposes an openGate method and paginates >50 remote users exhaustively with x-bt-token', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const seenUrls: string[] = [];
    const seenRedirects: Array<string | undefined> = [];

    const page1 = Array.from({ length: 50 }, (_, i) => ({
      id: `9725000000${String(i).padStart(2, '0')}`,
      firstname: `U${i}`,
      lastname: '',
      admin: false,
      output1: true,
      output2: false,
      dialToOpen: true,
    }));
    const page2 = [
      {
        id: '972509999999',
        firstname: 'LastUser',
        lastname: '',
        admin: false,
        output1: true,
        output2: false,
        dialToOpen: true,
      },
    ];

    const stubFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      seenRedirects.push(init?.redirect);
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      if (url.includes('skip=0')) {
        return new Response(JSON.stringify({ users: page1, count: 51 }), { status: 200 });
      }
      return new Response(JSON.stringify({ users: page2, count: 51 }), { status: 200 });
    });

    const client = new LivePalGateClient({
      phoneDigits: '972501111111',
      sessionTokenHex: SESSION_HEX,
      tokenType: 2,
      fetchImpl: stubFetch as unknown as typeof fetch,
    });

    // Security invariant: NO openGate / latch method exists anywhere on the client
    expect('openGate' in client).toBe(false);
    expect('latchGate' in client).toBe(false);

    const users = await client.listAllDeviceUsers('CTRL-1');
    expect(users).toHaveLength(51);
    expect(seenUrls).toHaveLength(2);
    expect(seenUrls[0]).toContain('https://api1.pal-es.com/v1/bt/device/CTRL-1/users-v2?skip=0&limit=50');
    expect(seenUrls[1]).toContain('skip=50&limit=50');
    expect(seenRedirects.every((r) => r === 'error')).toBe(true);
    expect(seenHeaders[0]['x-bt-token']).toMatch(/^[0-9A-F]{46}$/);
  });

  it('throws PalGateAuthError on 401/403 and scrubs tokens from error messages', async () => {
    const stubFetch = vi.fn(async () => {
      return new Response(`Unauthorized token=${SESSION_HEX}`, { status: 401 });
    });
    const client = new LivePalGateClient({
      phoneDigits: '972501111111',
      sessionTokenHex: SESSION_HEX,
      tokenType: 2,
      fetchImpl: stubFetch as unknown as typeof fetch,
    });

    await expect(client.listDevices()).rejects.toThrow(PalGateAuthError);
    try {
      await client.listDevices();
    } catch (err) {
      expect((err as Error).message).not.toContain(SESSION_HEX);
    }
  });

  it('refuses non-localhost baseUrlOverride (SSRF guard) and enforces DEMO_MODE network kill-switch', () => {
    expect(
      () =>
        new LivePalGateClient({
          phoneDigits: '972501111111',
          sessionTokenHex: SESSION_HEX,
          tokenType: 2,
          baseUrlOverride: 'https://evil.example.com/v1/bt',
        })
    ).toThrow(/localhost/);

    // Even when live PALGATE_* env vars exist, DEMO_MODE=true MUST return DemoPalGateClient (never LivePalGateClient)
    const demoCfg = parseConfig({
      NODE_ENV: 'development',
      DEMO_MODE: 'true',
      PALGATE_PHONE: '972501111111',
      PALGATE_SESSION_TOKEN: SESSION_HEX,
      PALGATE_TOKEN_TYPE: '2',
    } as NodeJS.ProcessEnv);
    const client = getPalGateClient(demoCfg);
    expect(client?.mode).toBe('demo');

    // Non-demo without PALGATE_* returns null (never silently mocks!)
    const prodUnconfigured = parseConfig({
      NODE_ENV: 'development',
      DEMO_MODE: 'false',
      GOOGLE_SPREADSHEET_ID: 'sheet-1',
    } as NodeJS.ProcessEnv);
    expect(getPalGateClient(prodUnconfigured)).toBeNull();
  });
});

describe('PalGate sync service (two-phase HMAC token, decoupling, batching, resilience)', () => {
  let repo: InMemoryRepo;
  let admin: Resident;
  let dana: Resident;
  let omer: Resident;

  beforeEach(async () => {
    repo = new InMemoryRepo();
    setRepositoryForTests(repo);
    admin = (await repo.listResidents()).find((r) => r.role === 'admin')!;
    dana = (await repo.listResidents()).find((r) => r.resident_id === 'RES-001')!;
    omer = await repo.upsertResident({
      resident_id: 'RES-002',
      full_name: 'עומר שפירא',
      apartment: '7ג',
      email: 'omer@oakwood.house',
      phone_e164: '+972503333333',
      role: 'resident',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
      occupancy_role: 'tenant',
      clubroom_enabled: true,
    });
    await repo.updateSettings({ access_gates_json: JSON.stringify(TEST_GATES) });
    await repo.upsertApartment({
      apartment_id: '4ב',
      entrance: 'א',
      floor: '4',
      occupancy_status: 'owner_occupied',
      parking_spots: 'P-14',
      max_parking_phones: 4,
      max_parking_plates: 2,
      allowed_gates: ['GATE-MAIN', 'GATE-L1'],
      intercom_display_name: 'משפחת כהן',
      max_intercom_phones: 2,
      notes: '',
      updated_at: '2026-12-30T09:00:00Z',
    });
  });

  afterEach(() => {
    setRepositoryForTests(null);
  });

  it('keeps resident registration approval and offboarding strictly decoupled (0 PalGate API calls)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const req = await repo.upsertRegistrationRequest({
      request_id: 'REQ-TEST-1',
      request_type: 'new_owner',
      apartment: '4ב',
      applicant_name: 'איתן מור',
      applicant_email: 'eitan@oakwood.house',
      applicant_phone: '+972547778899',
      claimed_role: 'owner_resident',
      lease_start: '',
      lease_end: '',
      requested_clubroom: true,
      requested_intercom_json: '',
      requested_parking_json: JSON.stringify({
        phones: [{ value: '+972547778899', label: 'איתן מור' }],
      }),
      replaces_credential_ids: '',
      proof_file_id: '',
      proof_type: '',
      owner_approval_status: 'not_required',
      owner_approved_by: '',
      committee_status: 'pending',
      reviewed_by: '',
      review_note: '',
      created_at: '2026-12-30T09:00:00Z',
      updated_at: '2026-12-30T09:00:00Z',
    });

    const reviewRes = await reviewRegistrationRequest(admin, req.request_id, 'approve');
    expect(reviewRes.error).toBeUndefined();

    const credsAfterApprove = await repo.listAccessCredentials();
    expect(
      credsAfterApprove.filter(
        (c) => c.value === '+972547778899' && c.status === 'approved_to_provision'
      ).length
    ).toBeGreaterThanOrEqual(1);

    await offboardResident(admin, dana.resident_id, 'עזיבה');

    // Zero calls to api1.pal-es.com during web approval or offboarding
    const palgateCalls = fetchSpy.mock.calls.filter(([u]) => String(u).includes('pal-es.com'));
    expect(palgateCalls).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it('executes Preview -> Apply, writes Sheets in 1 batch, preserves ghosts, and becomes idempotent', async () => {
    await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-DANA-1',
        apartment: '4ב',
        resident_id: dana.resident_id,
        gate_id: 'GATE-MAIN',
        value: '+972502222222',
        status: 'approved_to_provision',
      })
    );
    await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-DANA-2',
        apartment: '4ב',
        resident_id: dana.resident_id,
        gate_id: 'GATE-L1',
        value: '+972502222222',
        status: 'approved_to_provision',
      })
    );
    await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-EX-1',
        apartment: '7ג',
        resident_id: omer.resident_id,
        gate_id: 'GATE-L2',
        value: '+972526665544',
        label: 'שוכר קודם',
        status: 'pending_revocation',
        provisioned_at: '2026-12-20T09:00:00Z',
        provisioned_by: admin.resident_id,
      })
    );

    const client = new FakePalGateClient({
      usersByDevice: {
        'CTRL-DUAL-1': [
          {
            id: '972501111111',
            firstname: 'דירה 1א',
            lastname: 'ועד',
            admin: true,
            output1: true,
            output2: true,
            dialToOpen: true,
          },
          {
            id: '972508889999',
            firstname: 'רפאים',
            lastname: '',
            admin: false,
            output1: true,
            output2: false,
            dialToOpen: true,
          },
        ],
        'CTRL-SINGLE-2': [
          {
            id: '972526665544',
            firstname: 'דירה 7ג',
            lastname: 'שוכר קודם',
            admin: false,
            output1: true,
            output2: false,
            dialToOpen: true,
          },
        ],
      },
    });

    const batchSpy = vi.spyOn(repo, 'batchUpdateAccessCredentials');

    const preview = await previewPalGateSync({ repo, actor: admin, client });
    expect(preview.configured).toBe(true);
    expect(preview.plan?.counts.add).toBe(1);
    expect(preview.plan?.counts.remove).toBe(1);
    expect(preview.plan?.ghosts).toHaveLength(1);
    expect(preview.planToken).toBeTruthy();

    const apply = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: preview.planToken!,
      paceMs: 0,
    });

    expect(apply.ok).toBe(true);
    expect(apply.counts?.added).toBe(1);
    expect(apply.counts?.removed).toBe(1);
    expect(apply.counts?.failed).toBe(0);
    // Single batched Sheets write instead of per-credential round-trips
    expect(batchSpy).toHaveBeenCalledTimes(1);

    // Ghost untouched on controller!
    expect(client.usersByDevice['CTRL-DUAL-1'].some((u) => u.id === '972508889999')).toBe(true);
    // Dana added with both relays!
    const remoteDana = client.usersByDevice['CTRL-DUAL-1'].find((u) => u.id === '972502222222');
    expect(remoteDana?.output1).toBe(true);
    expect(remoteDana?.output2).toBe(true);
    // Ex-tenant deleted!
    expect(client.usersByDevice['CTRL-SINGLE-2'].some((u) => u.id === '972526665544')).toBe(false);

    // Re-preview is 100% idempotent (0 pending ops)
    const after = await previewPalGateSync({ repo, actor: admin, client });
    expect(after.plan?.operations).toHaveLength(0);
    expect(after.plan?.ghosts).toHaveLength(1);
  });

  it('rejects tampered, expired, wrong-admin, replayed, and TOCTOU-drifted planTokens with 400/403/409', async () => {
    await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-DANA-1',
        apartment: '4ב',
        resident_id: dana.resident_id,
        gate_id: 'GATE-MAIN',
        value: '+972502222222',
        status: 'approved_to_provision',
      })
    );

    const client = new FakePalGateClient({
      usersByDevice: { 'CTRL-DUAL-1': [], 'CTRL-SINGLE-2': [] },
    });

    // 1. Tampered token -> 400
    const tampered = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: 'invalid.token',
      paceMs: 0,
    });
    expect(tampered.ok).toBe(false);
    expect(tampered.statusCode).toBe(400);

    // 2. Expired token -> null on verify
    const expired = signPalGatePlanToken({
      adminId: admin.resident_id,
      gateFilter: 'all',
      canonicalPayload: '[]',
      ttlMs: -1000,
    });
    expect(verifyPalGatePlanToken(expired.token)).toBeNull();

    // 3. Wrong admin -> 403
    const preview = await previewPalGateSync({ repo, actor: admin, client });
    const otherAdmin: Resident = { ...admin, resident_id: 'RES-OTHER-ADMIN' };
    const wrongAdmin = await executePalGateSync({
      repo,
      actor: otherAdmin,
      client,
      planToken: preview.planToken!,
      paceMs: 0,
    });
    expect(wrongAdmin.ok).toBe(false);
    expect(wrongAdmin.statusCode).toBe(403);

    // 4. TOCTOU drift between preview & apply -> 409
    await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-OMER-1',
        apartment: '7ג',
        resident_id: omer.resident_id,
        gate_id: 'GATE-L2',
        value: '+972503333333',
        label: 'עומר שפירא',
        status: 'approved_to_provision',
      })
    );
    const drifted = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: preview.planToken!,
      paceMs: 0,
    });
    expect(drifted.ok).toBe(false);
    expect(drifted.statusCode).toBe(409);

    // 5. Fresh preview succeeds once, then replay of the same token is rejected with 409
    const fresh = await previewPalGateSync({ repo, actor: admin, client });
    const first = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: fresh.planToken!,
      paceMs: 0,
    });
    expect(first.ok).toBe(true);

    const replay = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: fresh.planToken!,
      paceMs: 0,
    });
    expect(replay.ok).toBe(false);
    expect(replay.statusCode).toBe(409);
  });

  it('checkpoints successful operations on partial failure and fails fast on 401 auth expiration', async () => {
    const c1 = await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-P1',
        apartment: '4ב',
        resident_id: dana.resident_id,
        gate_id: 'GATE-MAIN',
        value: '+972502222222',
        status: 'approved_to_provision',
      })
    );
    const c2 = await repo.upsertAccessCredential(
      makeCred({
        credential_id: 'ACC-P2',
        apartment: '7ג',
        resident_id: omer.resident_id,
        gate_id: 'GATE-L2',
        value: '+972503333333',
        label: 'עומר שפירא',
        status: 'approved_to_provision',
      })
    );

    let addCount = 0;
    const client = new FakePalGateClient({
      usersByDevice: { 'CTRL-DUAL-1': [], 'CTRL-SINGLE-2': [] },
    });
    client.failOn = (op) => {
      if (op === 'addDeviceUser') {
        addCount += 1;
        if (addCount === 2) return new PalGateAuthError('Session expired');
      }
      return null;
    };

    const preview = await previewPalGateSync({ repo, actor: admin, client });
    const res = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: preview.planToken!,
      paceMs: 0,
    });

    expect(res.ok).toBe(false);
    expect(res.counts?.added).toBe(1);
    expect(res.counts?.failed).toBe(1);
    expect(res.authExpired).toBe(true);

    // First credential was still checkpointed to `active` in Sheets!
    const allCreds = await repo.listAccessCredentials();
    expect(allCreds.find((c) => c.credential_id === c1.credential_id)?.status).toBe('active');
    expect(allCreds.find((c) => c.credential_id === c2.credential_id)?.status).toBe(
      'approved_to_provision'
    );
  });

  it('triggers empty-sheet bulk-delete circuit breaker when 0 active credentials exist yet >=3 removals are queued', async () => {
    for (const [i, phone] of ['+972521000001', '+972521000002', '+972521000003'].entries()) {
      await repo.upsertAccessCredential(
        makeCred({
          credential_id: `ACC-BULK-${i}`,
          apartment: '7ג',
          resident_id: omer.resident_id,
          gate_id: 'GATE-L2',
          value: phone,
          label: 'הסרה',
          status: 'pending_revocation',
          provisioned_at: '2026-12-20T09:00:00Z',
          provisioned_by: admin.resident_id,
        })
      );
    }

    const client = new FakePalGateClient({
      usersByDevice: {
        'CTRL-DUAL-1': [],
        'CTRL-SINGLE-2': [
          { id: '972521000001', firstname: 'A', lastname: '', admin: false, output1: true, output2: false, dialToOpen: true },
          { id: '972521000002', firstname: 'B', lastname: '', admin: false, output1: true, output2: false, dialToOpen: true },
          { id: '972521000003', firstname: 'C', lastname: '', admin: false, output1: true, output2: false, dialToOpen: true },
        ],
      },
    });

    const preview = await previewPalGateSync({ repo, actor: admin, client });
    const res = await executePalGateSync({
      repo,
      actor: admin,
      client,
      planToken: preview.planToken!,
      paceMs: 0,
    });

    expect(res.ok).toBe(false);
    expect(res.statusCode).toBe(409);
    expect(res.error).toMatch(/מנגנון הגנה/);
    expect(client.usersByDevice['CTRL-SINGLE-2']).toHaveLength(3);
  });

  it('never grants unmanaged Relay 1 when revoking a sparse dual-relay remote record ({ output2: true })', () => {
    const relay2OnlyGates: AccessGate[] = [
      {
        gate_id: 'GATE-R2',
        name: 'שער מפלס -1',
        system: 'parking',
        palgate_device_id: 'CTRL-SPARSE',
        relay: '2',
        active: true,
      },
    ];
    const plan = computePalGateSyncPlan({
      gates: relay2OnlyGates,
      credentials: [
        makeCred({
          credential_id: 'SP-1',
          gate_id: 'GATE-R2',
          value: '+972541112233',
          status: 'pending_revocation',
        }),
      ],
      remoteByDevice: {
        'CTRL-SPARSE': {
          users: [
            {
              id: '972541112233',
              firstname: 'דירה 4ב',
              lastname: 'דנה',
              admin: false,
              // output1 omitted, output2 true -> must NOT default output1 to true!
              output2: true,
              dialToOpen: true,
            },
          ],
        },
      },
      linkedAdminPhone: '972501111111',
    });

    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].kind).toBe('remove');
    expect(plan.operations[0].desiredOutput1).toBe(false);
    expect(plan.operations[0].desiredOutput2).toBe(false);
  });

  it('isolates single-gate filter on dual-relay controller without leaking sibling relay changes', () => {
    const plan = computePalGateSyncPlan({
      gates: TEST_GATES,
      credentials: [
        makeCred({
          credential_id: 'A1',
          gate_id: 'GATE-MAIN',
          value: '+972502222222',
          status: 'active',
        }),
        makeCred({
          credential_id: 'A2',
          gate_id: 'GATE-L1',
          value: '+972502222222',
          status: 'approved_to_provision',
        }),
      ],
      remoteByDevice: {
        'CTRL-DUAL-1': {
          users: [
            {
              id: '972502222222',
              firstname: 'דירה 4ב',
              lastname: 'דנה כהן',
              admin: false,
              output1: true,
              output2: false,
              dialToOpen: true,
            },
          ],
        },
        'CTRL-SINGLE-2': { users: [] },
      },
      linkedAdminPhone: '972501111111',
      gateFilterId: 'GATE-MAIN',
    });

    // Filtering to GATE-MAIN (already active & synced) must NOT touch sibling GATE-L1
    expect(plan.operations).toHaveLength(0);
  });

  it('prioritizes reconcile_sheet_only before hardware writes, enforces maxOpsPerBatch, and sends 1 consolidated resident email across 2 gates', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      // Dana has 2 approved_to_provision gates on CTRL-DUAL-1 (will merge into 1 ADD -> 1 consolidated email)
      await repo.upsertAccessCredential(
        makeCred({
          credential_id: 'CONSOL-1',
          apartment: '4ב',
          resident_id: dana.resident_id,
          gate_id: 'GATE-MAIN',
          value: '+972502222222',
          status: 'approved_to_provision',
        })
      );
      await repo.upsertAccessCredential(
        makeCred({
          credential_id: 'CONSOL-2',
          apartment: '4ב',
          resident_id: dana.resident_id,
          gate_id: 'GATE-L1',
          value: '+972502222222',
          status: 'approved_to_provision',
        })
      );
      // Omer is already present on CTRL-SINGLE-2 -> reconcile_sheet_only (priority 0, 0 hardware calls!)
      await repo.upsertAccessCredential(
        makeCred({
          credential_id: 'REC-1',
          apartment: '7ג',
          resident_id: omer.resident_id,
          gate_id: 'GATE-L2',
          value: '+972503333333',
          label: 'עומר שפירא',
          status: 'approved_to_provision',
        })
      );

      const client = new FakePalGateClient({
        usersByDevice: {
          'CTRL-DUAL-1': [],
          'CTRL-SINGLE-2': [
            {
              id: '972503333333',
              firstname: 'דירה 7ג',
              lastname: 'עומר שפירא',
              admin: false,
              output1: true,
              output2: false,
              dialToOpen: true,
            },
          ],
        },
      });

      // Run with maxOpsPerBatch = 1: reconcile_sheet_only MUST execute first with 0 hardware writes and remaining = 1
      const preview1 = await previewPalGateSync({ repo, actor: admin, client });
      expect(preview1.plan?.operations).toHaveLength(2);
      const batch1 = await executePalGateSync({
        repo,
        actor: admin,
        client,
        planToken: preview1.planToken!,
        maxOpsPerBatch: 1,
        paceMs: 0,
      });
      expect(batch1.ok).toBe(true);
      expect(batch1.partial).toBe(true);
      expect(batch1.counts?.reconciled).toBe(1);
      expect(batch1.counts?.added).toBe(0);
      expect(batch1.counts?.remaining).toBe(1);
      expect(client.calls.filter((c) => c.op === 'addDeviceUser')).toHaveLength(0);

      // Second pass executes Dana's dual-relay ADD and sends exactly 1 consolidated email mentioning both gates
      logSpy.mockClear();
      const preview2 = await previewPalGateSync({ repo, actor: admin, client });
      const batch2 = await executePalGateSync({
        repo,
        actor: admin,
        client,
        planToken: preview2.planToken!,
        paceMs: 0,
      });
      expect(batch2.ok).toBe(true);
      expect(batch2.counts?.added).toBe(1);
      const danaEmailLogs = logSpy.mock.calls
        .map((args) => args.join(' '))
        .filter((s) => s.includes(dana.email) && s.includes('הופעלה'));
      expect(danaEmailLogs).toHaveLength(1);
      expect(danaEmailLogs[0]).toContain('שער חניה ראשי');
      expect(danaEmailLogs[0]).toContain('שער חניה מפלס -1');
    } finally {
      logSpy.mockRestore();
    }
  });

  it('breaks on duplicate pagination pages and fails closed when remote roster exceeds 2,000-user safety cap', async () => {
    const SESSION_HEX = '000102030405060708090a0b0c0d0e0f';

    // 1. Duplicate page (upstream ignores skip) stops after 2 calls instead of 40
    const dupPage = Array.from({ length: 50 }, (_, i) => ({
      id: `9725000000${String(i).padStart(2, '0')}`,
      output1: true,
    }));
    const dupFetch = vi.fn(async () => new Response(JSON.stringify({ users: dupPage }), { status: 200 }));
    const dupClient = new LivePalGateClient({
      phoneDigits: '972501111111',
      sessionTokenHex: SESSION_HEX,
      tokenType: 2,
      fetchImpl: dupFetch as unknown as typeof fetch,
    });
    const dupUsers = await dupClient.listAllDeviceUsers('CTRL-DUP');
    expect(dupUsers).toHaveLength(50);
    expect(dupFetch).toHaveBeenCalledTimes(2);

    // 2. > 2,000 distinct users fails closed with PalGateApiError instead of truncating
    let pageIdx = 0;
    const hugeFetch = vi.fn(async () => {
      const start = pageIdx++ * 50;
      const users = Array.from({ length: 50 }, (_, i) => ({
        id: `9725${String(10000000 + start + i)}`,
        output1: true,
      }));
      return new Response(JSON.stringify({ users, count: 2500 }), { status: 200 });
    });
    const hugeClient = new LivePalGateClient({
      phoneDigits: '972501111111',
      sessionTokenHex: SESSION_HEX,
      tokenType: 2,
      fetchImpl: hugeFetch as unknown as typeof fetch,
    });
    await expect(hugeClient.listAllDeviceUsers('CTRL-HUGE')).rejects.toThrow(PalGateApiError);
  });
});
