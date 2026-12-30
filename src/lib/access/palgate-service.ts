import crypto from 'node:crypto';
import type { DataRepository } from '@/lib/sheets/types';
import { SHEET_TABS } from '@/lib/sheets/schema';
import { getConfig } from '@/lib/config';
import { getRateLimitStore, withDistributedLock } from '@/lib/security/rate-limit';
import { sendCredentialUpdatedEmail } from '@/lib/notifications/registry';
import { parseAccessGates, type AccessCredential, type Resident } from '@/lib/types';
import {
  PalGateApiError,
  PalGateAuthError,
  type PalGateClient,
} from '@/lib/access/palgate-client';
import {
  computePalGateSyncPlan,
  parsePhysicalDeviceRef,
  type PalGateDeviceSummary,
  type PalGateRemoteUser,
  type PalGateSyncOperation,
  type PalGateSyncPlan,
} from '@/lib/access/palgate-sync';
import { maskPalGatePhone } from '@/lib/access/palgate-token';

/**
 * Server-only PalGate Sync Service (Preview + Locked Two-Phase Apply).
 * Strictly admin-only and decoupled from resident/approval web flows.
 */

export const MAX_PALGATE_OPS_PER_BATCH = 15;
export const MAX_PALGATE_DELETES_PER_BATCH = 10;
const APPLY_WALL_CLOCK_BUDGET_MS = 6500;
const PLAN_TOKEN_TTL_MS = 5 * 60 * 1000; // 5 minutes
const LIVE_WRITE_PACE_MS = 150;

export interface PalGatePlanTokenPayload {
  jti: string;
  adminId: string;
  gateFilter: string;
  planSha256: string;
  exp: number;
}

export function computePlanSha256(canonicalPayload: string): string {
  return crypto.createHash('sha256').update(canonicalPayload).digest('hex');
}

export function signPalGatePlanToken(params: {
  adminId: string;
  gateFilter: string;
  canonicalPayload: string;
  secret?: string;
  ttlMs?: number;
}): { token: string; planSha256: string } {
  const secret = params.secret ?? getConfig().AUTH_SECRET;
  const planSha256 = computePlanSha256(params.canonicalPayload);
  const payload: PalGatePlanTokenPayload = {
    jti: crypto.randomBytes(12).toString('hex'),
    adminId: params.adminId,
    gateFilter: params.gateFilter || 'all',
    planSha256,
    exp: Date.now() + (params.ttlMs ?? PLAN_TOKEN_TTL_MS),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`pgplan:${encoded}`).digest('base64url');
  return { token: `${encoded}.${sig}`, planSha256 };
}

export function verifyPalGatePlanToken(
  token: string,
  secret = getConfig().AUTH_SECRET
): PalGatePlanTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`pgplan:${encoded}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as PalGatePlanTokenPayload;
    if (
      !parsed ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.adminId !== 'string' ||
      typeof parsed.planSha256 !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchRemoteUsersForGates(params: {
  client: PalGateClient;
  gates: ReturnType<typeof parseAccessGates>;
  gateFilterId?: string;
}): Promise<Record<string, { users: PalGateRemoteUser[]; error?: string }>> {
  const activeParkingGates = params.gates.filter((g) => g.active && g.system === 'parking');
  const deviceIds = new Set<string>();

  for (const gate of activeParkingGates) {
    const parsed = parsePhysicalDeviceRef(gate.palgate_device_id, gate.relay);
    if (!parsed.ref) continue;
    if (
      !params.gateFilterId ||
      params.gateFilterId === 'all' ||
      gate.gate_id === params.gateFilterId
    ) {
      deviceIds.add(parsed.ref.physicalDeviceId);
    }
  }

  const remoteByDevice: Record<string, { users: PalGateRemoteUser[]; error?: string }> = {};
  const ids = Array.from(deviceIds);

  // Bounded concurrency (2 controllers at a time)
  for (let i = 0; i < ids.length; i += 2) {
    const slice = ids.slice(i, i + 2);
    await Promise.all(
      slice.map(async (deviceId) => {
        try {
          // Verify admin permission + fetch exhaustive paginated user list
          const device = await params.client.getDevice(deviceId);
          if (!device.isAdmin) {
            remoteByDevice[deviceId] = {
              users: [],
              error: `למכשיר המקושר אין הרשאת מנהל (Admin) בבקר ${deviceId}.`,
            };
            return;
          }
          const users = await params.client.listAllDeviceUsers(deviceId);
          remoteByDevice[deviceId] = { users };
        } catch (err) {
          if (err instanceof PalGateAuthError) {
            throw err;
          }
          remoteByDevice[deviceId] = {
            users: [],
            error: err instanceof Error ? err.message : `שגיאה בטעינת משתמשים מבקר ${deviceId}.`,
          };
        }
      })
    );
  }

  return remoteByDevice;
}

export interface PalGatePreviewResult {
  configured: boolean;
  mode: 'live' | 'demo' | 'unconfigured';
  linkedPhoneMasked: string | null;
  devices: PalGateDeviceSummary[];
  plan: PalGateSyncPlan | null;
  planToken: string | null;
  planSha256: string | null;
  authError?: string;
  lastSyncAt?: string | null;
}

export async function previewPalGateSync(params: {
  repo: DataRepository;
  client: PalGateClient | null;
  actor: Resident;
  gateFilterId?: string;
  includeDevices?: boolean;
  secret?: string;
}): Promise<PalGatePreviewResult> {
  if (params.actor.role !== 'admin') {
    throw new Error('נדרשת הרשאת ועד הבית.');
  }

  await params.repo.prefetchTabs?.([
    SHEET_TABS.SETTINGS,
    SHEET_TABS.ACCESS_CREDENTIALS,
    SHEET_TABS.AUDIT_LOG,
  ]);
  const [settings, credentials, auditLogs] = await Promise.all([
    params.repo.getSettings(),
    params.repo.listAccessCredentials(),
    params.repo.listAuditLogs(40),
  ]);

  const lastSyncLog = auditLogs.find((a) => a.action === 'PALGATE_SYNC_COMPLETED');
  const lastSyncAt = lastSyncLog?.timestamp ?? null;

  if (!params.client) {
    return {
      configured: false,
      mode: 'unconfigured',
      linkedPhoneMasked: null,
      devices: [],
      plan: null,
      planToken: null,
      planSha256: null,
      lastSyncAt,
    };
  }

  const gates = parseAccessGates(settings.access_gates_json);
  let devices: PalGateDeviceSummary[] = [];

  try {
    if (params.includeDevices !== false) {
      devices = await params.client.listDevices();
    }
    const remoteByDevice = await fetchRemoteUsersForGates({
      client: params.client,
      gates,
      gateFilterId: params.gateFilterId,
    });

    const plan = computePalGateSyncPlan({
      gates,
      credentials,
      remoteByDevice,
      linkedAdminPhone: params.client.linkedPhone,
      gateFilterId: params.gateFilterId,
    });

    const { token, planSha256 } = signPalGatePlanToken({
      adminId: params.actor.resident_id,
      gateFilter: params.gateFilterId || 'all',
      canonicalPayload: plan.canonicalPayload,
      secret: params.secret,
    });

    return {
      configured: true,
      mode: params.client.mode,
      linkedPhoneMasked: maskPalGatePhone(params.client.linkedPhone),
      devices,
      plan,
      planToken: token,
      planSha256,
      lastSyncAt,
    };
  } catch (err) {
    if (err instanceof PalGateAuthError) {
      await params.repo.appendAudit({
        timestamp: new Date().toISOString(),
        actor_id: params.actor.resident_id,
        action: 'PALGATE_SYNC_AUTH_FAILED',
        booking_id: 'PALGATE-SYNC',
        status: 'error',
        details: `preview auth failed (${params.client.mode})`,
      });
      return {
        configured: true,
        mode: params.client.mode,
        linkedPhoneMasked: maskPalGatePhone(params.client.linkedPhone),
        devices: [],
        plan: null,
        planToken: null,
        planSha256: null,
        authError: err.message,
        lastSyncAt,
      };
    }
    throw err;
  }
}

export interface PalGateSyncOpOutcome {
  opKey: string;
  kind: PalGateSyncOperation['kind'];
  physicalDeviceId: string;
  phoneE164: string;
  apartment: string;
  ok: boolean;
  error?: string;
}

export interface PalGateApplyResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  authExpired?: boolean;
  mode?: 'live' | 'demo';
  counts?: {
    added: number;
    updated: number;
    removed: number;
    reconciled: number;
    failed: number;
    remaining: number;
  };
  results?: PalGateSyncOpOutcome[];
  partial?: boolean;
  durationMs?: number;
  deliverNotifications?: () => Promise<void>;
}

export async function executePalGateSync(params: {
  repo: DataRepository;
  client: PalGateClient | null;
  actor: Resident;
  planToken: string;
  gateFilterId?: string;
  secret?: string;
  paceMs?: number;
  budgetMs?: number;
  maxOpsPerBatch?: number;
  deferNotifications?: boolean;
}): Promise<PalGateApplyResult> {
  if (params.actor.role !== 'admin') {
    return { ok: false, statusCode: 403, error: 'נדרשת הרשאת ועד הבית.' };
  }
  if (!params.client) {
    return {
      ok: false,
      statusCode: 503,
      error: 'חיבור PalGate אינו מוגדר בשרת. הגדירו PALGATE_PHONE ו-PALGATE_SESSION_TOKEN או השתמשו בתור הידני.',
    };
  }

  const parsedToken = verifyPalGatePlanToken(params.planToken, params.secret);
  if (!parsedToken) {
    return {
      ok: false,
      statusCode: 400,
      error: 'אסימון התצוגה המקדימה פג תוקף או אינו תקין. נא להריץ תצוגה מקדימה מחדש.',
    };
  }
  if (parsedToken.adminId !== params.actor.resident_id) {
    return {
      ok: false,
      statusCode: 403,
      error: 'אסימון הסנכרון שייך למנהל אחר. נא להריץ תצוגה מקדימה מחדש.',
    };
  }
  const effectiveGateFilter = params.gateFilterId || 'all';
  if (parsedToken.gateFilter !== effectiveGateFilter) {
    return {
      ok: false,
      statusCode: 409,
      error: 'סינון השערים השתנה מאז התצוגה המקדימה. נא להריץ תצוגה מקדימה מחדש.',
    };
  }

  const startedAt = Date.now();
  const client = params.client;
  const paceMs = params.paceMs ?? (client.mode === 'live' ? LIVE_WRITE_PACE_MS : 0);
  const budgetMs = params.budgetMs ?? APPLY_WALL_CLOCK_BUDGET_MS;
  const maxOps = params.maxOpsPerBatch ?? MAX_PALGATE_OPS_PER_BATCH;

  // Post-lock notification data (1 consolidated email per resident)
  const notificationsToSend: Array<{
    resident: Resident;
    cred: AccessCredential;
    gateNames: string[];
  }> = [];
  let cachedSettings: Awaited<ReturnType<DataRepository['getSettings']>> | null = null;

  const lockedResult = await withDistributedLock(
    'registry',
    async (): Promise<PalGateApplyResult> => {
      const [settings, freshCreds, residents] = await Promise.all([
        params.repo.getSettings(),
        params.repo.listAccessCredentials(undefined, { fresh: true }),
        params.repo.listResidents({ fresh: true }),
      ]);
      cachedSettings = settings;
      const gates = parseAccessGates(settings.access_gates_json);
      const gateNameById = new Map(gates.map((g) => [g.gate_id, g.name]));
      const credById = new Map(freshCreds.map((c) => [c.credential_id, c]));
      const residentById = new Map(residents.map((r) => [r.resident_id, r]));

      let remoteByDevice: Record<string, { users: PalGateRemoteUser[]; error?: string }>;
      try {
        remoteByDevice = await fetchRemoteUsersForGates({
          client,
          gates,
          gateFilterId: effectiveGateFilter,
        });
      } catch (err) {
        if (err instanceof PalGateAuthError) {
          await params.repo.appendAudit({
            timestamp: new Date().toISOString(),
            actor_id: params.actor.resident_id,
            action: 'PALGATE_SYNC_AUTH_FAILED',
            booking_id: 'PALGATE-SYNC',
            status: 'error',
            details: `apply pre-check auth failed (${client.mode})`,
          });
          return { ok: false, statusCode: 401, authExpired: true, error: err.message };
        }
        throw err;
      }

      const freshPlan = computePalGateSyncPlan({
        gates,
        credentials: freshCreds,
        remoteByDevice,
        linkedAdminPhone: client.linkedPhone,
        gateFilterId: effectiveGateFilter,
      });

      const freshSha = computePlanSha256(freshPlan.canonicalPayload);
      if (freshSha !== parsedToken.planSha256) {
        return {
          ok: false,
          statusCode: 409,
          error: 'נתוני הגיליון או בקר PalGate השתנו מאז התצוגה המקדימה. נא להריץ תצוגה מקדימה מחדש לפני סנכרון.',
        };
      }

      // Empty-sheet bulk-delete circuit breaker: refuse bulk deletions (>= 3 removes)
      // when a controller has remote users while the Sheet reports 0 expected active/approved phones.
      const removeOps = freshPlan.operations.filter((o) => o.kind === 'remove');
      for (const ctrl of freshPlan.controllers) {
        const ctrlRemoves = removeOps.filter((o) => o.physicalDeviceId === ctrl.physicalDeviceId);
        if (
          ctrlRemoves.length >= 3 &&
          ctrl.expectedActivePhonesCount === 0 &&
          ctrl.remoteUserCount >= 3
        ) {
          return {
            ok: false,
            statusCode: 409,
            error: `מנגנון הגנה: בגיליון אין אף מספר פעיל לבקר ${ctrl.physicalDeviceId} בעוד שבבקר קיימים ${ctrl.remoteUserCount} משתמשים. ההסרה ההמונית נחסמה.`,
          };
        }
      }

      // Single-use claim on planToken JTI
      const claimed = await getRateLimitStore().setIfAbsent(
        `pgplan:jti:${parsedToken.jti}`,
        '1',
        PLAN_TOKEN_TTL_MS
      );
      if (!claimed) {
        return {
          ok: false,
          statusCode: 409,
          error: 'תוכנית סנכרון זו כבר בוצעה. נא להריץ תצוגה מקדימה חדשה.',
        };
      }

      // Select bounded batch prioritized: reconcile_sheet_only -> add -> update -> up to MAX_PALGATE_DELETES_PER_BATCH removes
      const KIND_PRIORITY: Record<PalGateSyncOperation['kind'], number> = {
        reconcile_sheet_only: 0,
        add: 1,
        update: 2,
        remove: 3,
      };
      const prioritizedOps = [...freshPlan.operations].sort(
        (a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] || a.opKey.localeCompare(b.opKey)
      );
      const batchOps: PalGateSyncOperation[] = [];
      let deleteCountInBatch = 0;
      for (const op of prioritizedOps) {
        if (batchOps.length >= maxOps) break;
        if (op.kind === 'remove') {
          if (deleteCountInBatch >= MAX_PALGATE_DELETES_PER_BATCH) continue;
          deleteCountInBatch++;
        }
        batchOps.push(op);
      }

      const results: PalGateSyncOpOutcome[] = [];
      const updatedCredsToFlush: AccessCredential[] = [];
      const activatedByResident = new Map<
        string,
        { resident: Resident; cred: AccessCredential; gateNames: Set<string> }
      >();

      let added = 0;
      let updated = 0;
      let removed = 0;
      let reconciled = 0;
      let failed = 0;
      let authExpired = false;
      let authErrorMessage = '';
      let flushWarning = '';
      let executedCount = 0;
      const nowIso = new Date().toISOString();

      try {
        for (const op of batchOps) {
          const elapsed = Date.now() - startedAt;
          if (
            executedCount > 0 &&
            (elapsed >= budgetMs || (op.kind !== 'reconcile_sheet_only' && budgetMs - elapsed < 1500))
          ) {
            break;
          }
          executedCount++;

          try {
            if (op.kind === 'add') {
              await client.addDeviceUser(op.physicalDeviceId, {
                id: op.remoteUserId,
                firstname: op.firstname,
                lastname: op.lastname,
                output1: op.desiredOutput1,
                output2: op.desiredOutput2,
                dialToOpen: true,
              });
              added++;
            } else if (op.kind === 'update') {
              await client.updateDeviceUser(op.physicalDeviceId, {
                id: op.remoteUserId,
                firstname: op.firstname,
                lastname: op.lastname,
                output1: op.desiredOutput1,
                output2: op.desiredOutput2,
                dialToOpen: true,
              });
              updated++;
            } else if (op.kind === 'remove') {
              await client.deleteDeviceUser(op.physicalDeviceId, op.remoteUserId);
              removed++;
            } else {
              reconciled++;
            }

            // Stage Sheet transitions for every succeeded operation
            for (const cid of op.activateCredentialIds) {
              const existing = credById.get(cid);
              if (!existing) continue;
              const nextCred: AccessCredential = {
                ...existing,
                status: 'active',
                external_ref: `palgate:${op.physicalDeviceId}:${op.remoteUserId}`,
                provisioned_at: nowIso,
                provisioned_by: params.actor.resident_id,
              };
              updatedCredsToFlush.push(nextCred);
              const resObj = existing.resident_id ? residentById.get(existing.resident_id) : null;
              if (resObj?.email && resObj.status === 'active') {
                const entry = activatedByResident.get(resObj.resident_id) ?? {
                  resident: resObj,
                  cred: nextCred,
                  gateNames: new Set<string>(),
                };
                entry.gateNames.add(gateNameById.get(existing.gate_id) ?? existing.gate_id);
                activatedByResident.set(resObj.resident_id, entry);
              }
            }

            for (const cid of op.revokeCredentialIds) {
              const existing = credById.get(cid);
              if (!existing) continue;
              updatedCredsToFlush.push({
                ...existing,
                status: 'revoked',
                external_ref: existing.external_ref || `palgate:${op.physicalDeviceId}:${op.remoteUserId}`,
                revoked_at: nowIso,
              });
            }

            results.push({
              opKey: op.opKey,
              kind: op.kind,
              physicalDeviceId: op.physicalDeviceId,
              phoneE164: op.phoneE164,
              apartment: op.apartment,
              ok: true,
            });

            if (paceMs > 0 && op.kind !== 'reconcile_sheet_only') {
              await new Promise((r) => setTimeout(r, paceMs));
            }
          } catch (err) {
            failed++;
            const errMsg =
              err instanceof PalGateAuthError || err instanceof PalGateApiError
                ? err.message
                : err instanceof Error
                  ? err.message
                  : 'שגיאה בסנכרון מול PalGate';
            results.push({
              opKey: op.opKey,
              kind: op.kind,
              physicalDeviceId: op.physicalDeviceId,
              phoneE164: op.phoneE164,
              apartment: op.apartment,
              ok: false,
              error: errMsg,
            });
            if (err instanceof PalGateAuthError) {
              authExpired = true;
              authErrorMessage = err.message;
              break; // Fail-fast on 401/403
            }
          }
        }
      } finally {
        // Flush ALL succeeded credential updates in ONE batched Sheets call (no 429 quota bomb!)
        if (updatedCredsToFlush.length > 0) {
          try {
            if (params.repo.batchUpdateAccessCredentials) {
              await params.repo.batchUpdateAccessCredentials(updatedCredsToFlush);
            } else {
              for (const c of updatedCredsToFlush) {
                await params.repo.upsertAccessCredential(c);
              }
            }
          } catch {
            flushWarning =
              'השינויים בוצעו ב-PalGate אך עדכון הגיליון נכשל זמנית — הריצו תצוגה מקדימה ואשרו שוב לסנכרון הגיליון ללא כתיבה נוספת לבקר.';
          }
        }

        try {
          const durationMs = Date.now() - startedAt;
          const remaining = Math.max(0, freshPlan.operations.length - executedCount);
          await params.repo.appendAudit({
            timestamp: new Date().toISOString(),
            actor_id: params.actor.resident_id,
            action: authExpired ? 'PALGATE_SYNC_AUTH_FAILED' : 'PALGATE_SYNC_COMPLETED',
            booking_id: effectiveGateFilter === 'all' ? 'PALGATE-SYNC' : effectiveGateFilter,
            status: authExpired || flushWarning ? 'error' : failed > 0 ? 'warn' : 'ok',
            details: `mode=${client.mode} plan=${freshSha.slice(0, 10)} added=${added} updated=${updated} removed=${removed} reconciled=${reconciled} failed=${failed} remaining=${remaining} ghosts=${freshPlan.counts.ghosts} protected=${freshPlan.counts.protected} durationMs=${durationMs}${flushWarning ? ' sheetFlushError=1' : ''}`,
          });
        } catch {
          // Never mask completed PalGate writes on audit-append failure
        }
      }

      if (!flushWarning) {
        for (const entry of activatedByResident.values()) {
          notificationsToSend.push({
            resident: entry.resident,
            cred: entry.cred,
            gateNames: Array.from(entry.gateNames),
          });
        }
      }

      const remaining = Math.max(0, freshPlan.operations.length - executedCount);
      const durationMs = Date.now() - startedAt;

      return {
        ok: !authExpired && !flushWarning && failed === 0,
        statusCode: authExpired ? 401 : 200,
        error: authExpired ? authErrorMessage : flushWarning || undefined,
        authExpired,
        mode: client.mode,
        counts: { added, updated, removed, reconciled, failed, remaining },
        results,
        partial: remaining > 0 || (failed > 0 && added + updated + removed + reconciled > 0),
        durationMs,
      };
    },
    { ttlMs: 30_000, waitMs: 10_000 }
  );

  // Send 1 consolidated email per activated resident AFTER releasing lock:registry
  const deliverNotifications = async (): Promise<void> => {
    if (cachedSettings && notificationsToSend.length > 0) {
      const settingsForMail = cachedSettings;
      await Promise.allSettled(
        notificationsToSend.map((n) =>
          sendCredentialUpdatedEmail(n.resident, n.cred, n.gateNames.join(' + '), settingsForMail)
        )
      );
    }
  };

  if (params.deferNotifications) {
    return { ...lockedResult, deliverNotifications };
  }

  await deliverNotifications();
  return lockedResult;
}
