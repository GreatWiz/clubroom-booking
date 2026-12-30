import type { AccessCredential, AccessGate } from '@/lib/types';
import { formatPalGatePhone, normalizeIsraeliPhone } from '@/lib/access/palgate';

/**
 * Pure, runtime-agnostic PalGate controller-grouped sync planner.
 * Zero Node built-ins so both server routes and GitHub Pages static-demo.ts share exact logic.
 */

export const PALGATE_DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{3,64}$/;

export interface PalGateDeviceSummary {
  /** Base physical controller ID (e.g. '4G123456789' or 'PAL-DEMO-CTRL-1'). */
  deviceId: string;
  name: string;
  /** Available relay outputs discovered on the controller (1, or 1 & 2). */
  outputs: Array<{ relay: '1' | '2'; name: string }>;
  isAdmin: boolean;
}

export interface PalGateRemoteUser {
  /** Raw ID as returned by api1.pal-es.com (typically international digits '972501234567'). */
  id: string;
  firstname?: string;
  lastname?: string;
  admin?: boolean;
  output1?: boolean;
  output2?: boolean;
  dialToOpen?: boolean;
}

export type PalGateSyncOpKind = 'add' | 'update' | 'remove' | 'reconcile_sheet_only';

export interface PalGateSyncOperation {
  /** Deterministic operation key: `<deviceId>:<phoneDigits>:<kind>` */
  opKey: string;
  kind: PalGateSyncOpKind;
  physicalDeviceId: string;
  /** Raw remote user ID for PUT/DELETE, or PalGate digits (`9725...`) for POST. */
  remoteUserId: string;
  /** Canonical E.164 phone (`+9725...`). */
  phoneE164: string;
  /** Apartment(s) and human label for UI display. */
  apartment: string;
  label: string;
  firstname: string;
  lastname: string;
  desiredOutput1: boolean;
  desiredOutput2: boolean;
  /** Affected logical gate IDs in Settings.access_gates_json. */
  gateIds: string[];
  gateNames: string[];
  /** Sheet AccessCredential IDs to transition to `active` upon success. */
  activateCredentialIds: string[];
  /** Sheet AccessCredential IDs to transition to `revoked` upon success. */
  revokeCredentialIds: string[];
  /** Concise Hebrew reason shown in Preview UI. */
  reasonHe: string;
}

export interface PalGateGhostUser {
  physicalDeviceId: string;
  gateIds: string[];
  gateNames: string[];
  remoteUserId: string;
  phoneE164: string;
  remoteLabel: string;
  output1: boolean;
  output2: boolean;
}

export interface PalGateProtectedUser {
  physicalDeviceId: string;
  phoneE164: string;
  remoteLabel: string;
  reason: 'linked_admin_phone' | 'controller_admin';
}

export interface PalGateUnmappedGateNotice {
  gateId: string;
  gateName: string;
  reasonHe: string;
}

export interface PalGateControllerSummary {
  physicalDeviceId: string;
  gateIds: string[];
  gateNames: string[];
  remoteUserCount: number;
  expectedActivePhonesCount: number;
  error?: string;
}

export interface PalGateSyncPlan {
  controllers: PalGateControllerSummary[];
  unmappedGates: PalGateUnmappedGateNotice[];
  operations: PalGateSyncOperation[];
  ghosts: PalGateGhostUser[];
  protectedUsers: PalGateProtectedUser[];
  counts: {
    add: number;
    update: number;
    remove: number;
    reconcileSheetOnly: number;
    ghosts: number;
    protected: number;
    totalHardwareWrites: number;
  };
  /** Canonical deterministic string representing the exact executable plan (for HMAC signing). */
  canonicalPayload: string;
}

export interface ParsedPhysicalDeviceRef {
  physicalDeviceId: string;
  relay: '1' | '2';
}

/**
 * Parses `AccessGate.palgate_device_id` (supporting optional `:1` / `:2` suffix) and `gate.relay`.
 * Returns `{ error }` if invalid or conflicting.
 */
export function parsePhysicalDeviceRef(
  rawDeviceId: string | undefined,
  rawRelay: string | undefined
): { ref?: ParsedPhysicalDeviceRef; error?: string } {
  const trimmed = (rawDeviceId ?? '').trim();
  if (!trimmed) return { error: 'לא הוגדר מזהה בקר PalGate לשער זה.' };

  let baseId = trimmed;
  let suffixRelay: '1' | '2' | null = null;
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) {
      return { error: `מזהה בקר PalGate לא תקין: ${trimmed}` };
    }
    baseId = parts[0].trim();
    const s = parts[1].trim();
    if (s !== '1' && s !== '2') {
      return { error: `מספר יציאה (relay) לא תקין במזהה ${trimmed} (נתמך 1 או 2 בלבד).` };
    }
    suffixRelay = s;
  }

  if (!PALGATE_DEVICE_ID_REGEX.test(baseId)) {
    return { error: `מזהה בקר PalGate מכיל תווים לא תקינים: ${baseId}` };
  }

  const normalizedRelay = (rawRelay ?? '').trim();
  if (normalizedRelay && normalizedRelay !== '1' && normalizedRelay !== '2') {
    return { error: `מספר יציאה לא תקין (${normalizedRelay}) — נתמך 1 או 2 בלבד.` };
  }
  if (suffixRelay && normalizedRelay && suffixRelay !== normalizedRelay) {
    return {
      error: `סתירה במספר היציאה עבור ${baseId}: מזהה מציין ${suffixRelay} אך השדה relay הוא ${normalizedRelay}.`,
    };
  }

  const relay: '1' | '2' = suffixRelay ?? (normalizedRelay === '2' ? '2' : '1');
  return { ref: { physicalDeviceId: baseId, relay } };
}

/** Formats an apartment-prefixed name for PalGate mobile app readability (data-minimized). */
export function formatPalGateUserName(
  apartment: string,
  label: string
): { firstname: string; lastname: string } {
  const cleanApt = apartment
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 16);
  const cleanLabel = label
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 32);

  if (cleanApt && cleanApt !== 'לא משויך') {
    const firstname = `דירה ${cleanApt}`.slice(0, 24);
    const lastname = !cleanLabel || cleanLabel === firstname || cleanLabel === cleanApt ? '' : cleanLabel;
    return {
      firstname,
      lastname,
    };
  }
  const parts = cleanLabel.split(/\s+/).filter(Boolean);
  return {
    firstname: (parts[0] || 'דייר').slice(0, 24),
    lastname: parts.slice(1).join(' ').slice(0, 32),
  };
}

function normalizeRemoteLabel(u: PalGateRemoteUser): string {
  return [u.firstname, u.lastname]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

function isRemoteRelayEnabled(u: PalGateRemoteUser, relay: '1' | '2'): boolean {
  if (relay === '1') {
    // Only treat omitted `output1` as true on single-output controllers where `output2` is also omitted
    return u.output1 === undefined ? u.output2 === undefined : Boolean(u.output1);
  }
  return Boolean(u.output2);
}

/**
 * Pure controller-grouped PalGate sync planner.
 * Enforces:
 * - Strict scope: parking + gate_phone + active mapped gates only.
 * - Multi-output relay union across sibling gates sharing a physical controller.
 * - Preservation of unmanaged relays on remote users.
 * - Immutable admin protection (linkedAdminPhone + remote admin===true).
 * - Unmanaged remote users classified as read-only ghosts (never auto-deleted).
 */
export function computePalGateSyncPlan(params: {
  gates: AccessGate[];
  credentials: AccessCredential[];
  remoteByDevice: Record<string, { users: PalGateRemoteUser[]; error?: string }>;
  linkedAdminPhone?: string;
  /** Optional single logical gate filter (still considers sibling relays on the same controller safely). */
  gateFilterId?: string;
}): PalGateSyncPlan {
  const activeParkingGates = params.gates.filter((g) => g.active && g.system === 'parking');
  const linkedAdminNorm = params.linkedAdminPhone
    ? normalizeIsraeliPhone(params.linkedAdminPhone)
    : null;

  const unmappedGates: PalGateUnmappedGateNotice[] = [];
  const controllerMap = new Map<
    string,
    {
      physicalDeviceId: string;
      relayGates: Partial<Record<'1' | '2', AccessGate>>;
      gates: AccessGate[];
    }
  >();

  for (const gate of activeParkingGates) {
    if (params.gateFilterId && params.gateFilterId !== 'all' && gate.gate_id !== params.gateFilterId) {
      // If another gate shares the same physical controller as the filtered gate, we STILL need its
      // active credentials so we never clobber its relay! Include all active parking gates mapped to
      // the same physical controller below.
    }
    const parsed = parsePhysicalDeviceRef(gate.palgate_device_id, gate.relay);
    if (!parsed.ref) {
      if (!params.gateFilterId || params.gateFilterId === 'all' || gate.gate_id === params.gateFilterId) {
        unmappedGates.push({
          gateId: gate.gate_id,
          gateName: gate.name,
          reasonHe: parsed.error || 'לא משויך לבקר PalGate.',
        });
      }
      continue;
    }

    const { physicalDeviceId, relay } = parsed.ref;
    let ctrl = controllerMap.get(physicalDeviceId);
    if (!ctrl) {
      ctrl = { physicalDeviceId, relayGates: {}, gates: [] };
      controllerMap.set(physicalDeviceId, ctrl);
    }
    if (ctrl.relayGates[relay]) {
      unmappedGates.push({
        gateId: gate.gate_id,
        gateName: gate.name,
        reasonHe: `התנגשות שיוך: בקר ${physicalDeviceId} יציאה ${relay} כבר משויך לשער ${ctrl.relayGates[relay]!.name}.`,
      });
      continue;
    }
    ctrl.relayGates[relay] = gate;
    ctrl.gates.push(gate);
  }

  // Filter controllers if a specific gateId was requested (keep sibling gates on that controller intact for relay union!)
  const targetControllers = Array.from(controllerMap.values()).filter((ctrl) => {
    if (!params.gateFilterId || params.gateFilterId === 'all') return true;
    return ctrl.gates.some((g) => g.gate_id === params.gateFilterId);
  });

  const parkingPhoneCreds = params.credentials.filter(
    (c) => c.system === 'parking' && c.credential_type === 'gate_phone'
  );

  const controllers: PalGateControllerSummary[] = [];
  const operations: PalGateSyncOperation[] = [];
  const ghosts: PalGateGhostUser[] = [];
  const protectedUsers: PalGateProtectedUser[] = [];

  for (const ctrl of targetControllers) {
    const remoteEntry = params.remoteByDevice[ctrl.physicalDeviceId];
    const ctrlGateIds = new Set(ctrl.gates.map((g) => g.gate_id));
    const ctrlCreds = parkingPhoneCreds.filter((c) => ctrlGateIds.has(c.gate_id));

    // Count expected active/approved unique phones on this controller (for empty-sheet circuit breaker)
    const expectedPhoneSet = new Set<string>();
    for (const c of ctrlCreds) {
      if (c.status === 'active' || c.status === 'approved_to_provision') {
        const norm = normalizeIsraeliPhone(c.value);
        if (norm) expectedPhoneSet.add(norm);
      }
    }

    if (!remoteEntry || remoteEntry.error) {
      controllers.push({
        physicalDeviceId: ctrl.physicalDeviceId,
        gateIds: ctrl.gates.map((g) => g.gate_id),
        gateNames: ctrl.gates.map((g) => g.name),
        remoteUserCount: 0,
        expectedActivePhonesCount: expectedPhoneSet.size,
        error: remoteEntry?.error || 'לא התקבלו נתונים מבקר PalGate.',
      });
      continue;
    }

    const remoteByNormPhone = new Map<string, PalGateRemoteUser>();
    for (const ru of remoteEntry.users) {
      const norm = normalizeIsraeliPhone(ru.id);
      if (norm && !remoteByNormPhone.has(norm)) {
        remoteByNormPhone.set(norm, ru);
      }
    }

    controllers.push({
      physicalDeviceId: ctrl.physicalDeviceId,
      gateIds: ctrl.gates.map((g) => g.gate_id),
      gateNames: ctrl.gates.map((g) => g.name),
      remoteUserCount: remoteByNormPhone.size,
      expectedActivePhonesCount: expectedPhoneSet.size,
    });

    // Group credentials on this controller by normalized phone
    const credsByPhone = new Map<string, AccessCredential[]>();
    for (const c of ctrlCreds) {
      if (
        c.status !== 'active' &&
        c.status !== 'approved_to_provision' &&
        c.status !== 'pending_revocation'
      ) {
        continue;
      }
      const norm = normalizeIsraeliPhone(c.value);
      if (!norm) continue;
      const arr = credsByPhone.get(norm) ?? [];
      arr.push(c);
      credsByPhone.set(norm, arr);
    }

    // 1. Evaluate every phone managed in Sheets on this controller
    for (const [phoneE164, rows] of credsByPhone.entries()) {
      const remote = remoteByNormPhone.get(phoneE164);
      const isLinkedAdmin = linkedAdminNorm !== null && phoneE164 === linkedAdminNorm;
      const isControllerAdmin = Boolean(remote?.admin);

      const isSingleGateFilter = Boolean(params.gateFilterId && params.gateFilterId !== 'all');
      const scopeRow = (r: AccessCredential) =>
        !isSingleGateFilter || r.gate_id === params.gateFilterId;

      const activateRows = rows.filter((r) => r.status === 'approved_to_provision' && scopeRow(r));
      const revokeRows = rows.filter((r) => r.status === 'pending_revocation' && scopeRow(r));
      const activeRows = rows.filter((r) => r.status === 'active' && scopeRow(r));

      // Compute desired state per relay, preserving any unmanaged or non-filtered sibling relay on remote
      const gate1 = ctrl.relayGates['1'];
      const gate2 = ctrl.relayGates['2'];

      const hasDesiredOnGate = (gate: AccessGate | undefined): boolean => {
        if (!gate) return false;
        return rows.some(
          (r) =>
            r.gate_id === gate.gate_id &&
            (r.status === 'active' || r.status === 'approved_to_provision')
        );
      };
      const hasActiveOnlyOnGate = (gate: AccessGate | undefined): boolean => {
        if (!gate) return false;
        return rows.some((r) => r.gate_id === gate.gate_id && r.status === 'active');
      };

      const gate1InScope = Boolean(gate1 && (!isSingleGateFilter || gate1.gate_id === params.gateFilterId));
      const gate2InScope = Boolean(gate2 && (!isSingleGateFilter || gate2.gate_id === params.gateFilterId));

      const desiredOut1 = gate1InScope
        ? hasDesiredOnGate(gate1)
        : remote
          ? isRemoteRelayEnabled(remote, '1')
          : hasActiveOnlyOnGate(gate1);
      const desiredOut2 = gate2InScope
        ? hasDesiredOnGate(gate2)
        : remote
          ? isRemoteRelayEnabled(remote, '2')
          : hasActiveOnlyOnGate(gate2);

      // Primary row for display metadata (prefer in-scope active/approved over revocation)
      const primaryRow = activateRows[0] ?? activeRows[0] ?? revokeRows[0] ?? rows[0];
      const { firstname, lastname } = formatPalGateUserName(
        primaryRow.apartment,
        primaryRow.label
      );

      const hasQueuedTransition = activateRows.length > 0 || revokeRows.length > 0;

      // Check if an in-scope active Sheet credential is missing or mismatched on remote controller
      const activeMissingRemotely =
        !remote && activeRows.length > 0 && (desiredOut1 || desiredOut2);
      const activeRelayMismatch =
        Boolean(remote) &&
        activeRows.length > 0 &&
        ((gate1InScope && desiredOut1 !== isRemoteRelayEnabled(remote!, '1')) ||
          (gate2InScope && desiredOut2 !== isRemoteRelayEnabled(remote!, '2')));

      if (!hasQueuedTransition && !activeMissingRemotely && !activeRelayMismatch) {
        continue;
      }

      const affectedGateIds = Array.from(
        new Set(
          (isSingleGateFilter ? rows.filter(scopeRow) : rows).map((r) => r.gate_id)
        )
      );
      const affectedGateNames = affectedGateIds.map(
        (id) => ctrl.gates.find((g) => g.gate_id === id)?.name ?? id
      );
      const phoneDigits = formatPalGatePhone(phoneE164);

      // Admin Self-Lockout Shield: never DELETE or strip relays from linked admin phone or remote admin===true
      const wouldRemoveOrStrip =
        (!desiredOut1 && !desiredOut2) ||
        (remote &&
          ((isRemoteRelayEnabled(remote, '1') && !desiredOut1) ||
            (isRemoteRelayEnabled(remote, '2') && !desiredOut2)));

      if ((isLinkedAdmin || isControllerAdmin) && wouldRemoveOrStrip) {
        protectedUsers.push({
          physicalDeviceId: ctrl.physicalDeviceId,
          phoneE164,
          remoteLabel: remote ? normalizeRemoteLabel(remote) : primaryRow.label,
          reason: isLinkedAdmin ? 'linked_admin_phone' : 'controller_admin',
        });
        continue;
      }

      // Case 1: Remote absent & desired active -> ADD (POST)
      if (!remote && (desiredOut1 || desiredOut2)) {
        operations.push({
          opKey: `${ctrl.physicalDeviceId}:${phoneDigits}:add`,
          kind: 'add',
          physicalDeviceId: ctrl.physicalDeviceId,
          remoteUserId: phoneDigits,
          phoneE164,
          apartment: primaryRow.apartment,
          label: primaryRow.label,
          firstname,
          lastname,
          desiredOutput1: desiredOut1,
          desiredOutput2: desiredOut2,
          gateIds: affectedGateIds,
          gateNames: affectedGateNames,
          activateCredentialIds: activateRows.map((r) => r.credential_id),
          revokeCredentialIds: revokeRows.map((r) => r.credential_id),
          reasonHe:
            activateRows.length > 0
              ? 'הוספה מאושרת לבקר PalGate'
              : 'שחזור מספר פעיל שחסר בבקר PalGate',
        });
        continue;
      }

      // Case 2: Remote absent & desired inactive -> Sheet-only reconcile (already gone from PalGate!)
      if (!remote && !desiredOut1 && !desiredOut2) {
        if (revokeRows.length > 0) {
          operations.push({
            opKey: `${ctrl.physicalDeviceId}:${phoneDigits}:reconcile_sheet_only`,
            kind: 'reconcile_sheet_only',
            physicalDeviceId: ctrl.physicalDeviceId,
            remoteUserId: phoneDigits,
            phoneE164,
            apartment: primaryRow.apartment,
            label: primaryRow.label,
            firstname,
            lastname,
            desiredOutput1: false,
            desiredOutput2: false,
            gateIds: affectedGateIds,
            gateNames: affectedGateNames,
            activateCredentialIds: [],
            revokeCredentialIds: revokeRows.map((r) => r.credential_id),
            reasonHe: 'כבר הוסר מ-PalGate — עדכון סטטוס בגיליון בלבד',
          });
        }
        continue;
      }

      // Case 3: Remote present & all outputs false -> REMOVE (DELETE) — ONLY if explicitly queued!
      if (remote && !desiredOut1 && !desiredOut2) {
        if (revokeRows.length > 0) {
          operations.push({
            opKey: `${ctrl.physicalDeviceId}:${phoneDigits}:remove`,
            kind: 'remove',
            physicalDeviceId: ctrl.physicalDeviceId,
            remoteUserId: remote.id,
            phoneE164,
            apartment: primaryRow.apartment,
            label: primaryRow.label || normalizeRemoteLabel(remote),
            firstname,
            lastname,
            desiredOutput1: false,
            desiredOutput2: false,
            gateIds: affectedGateIds,
            gateNames: affectedGateNames,
            activateCredentialIds: [],
            revokeCredentialIds: revokeRows.map((r) => r.credential_id),
            reasonHe: 'הסרה מאושרת מבקר PalGate',
          });
        }
        continue;
      }

      // Case 4: Remote present & at least one output desired -> UPDATE (PUT) or Sheet-only reconcile
      if (remote && (desiredOut1 || desiredOut2)) {
        const remoteOut1 = isRemoteRelayEnabled(remote, '1');
        const remoteOut2 = isRemoteRelayEnabled(remote, '2');
        const relayChanged =
          (gate1 && desiredOut1 !== remoteOut1) || (gate2 && desiredOut2 !== remoteOut2);

        const remoteNameNorm = normalizeRemoteLabel(remote).replace(/\s+/g, ' ').trim();
        const desiredNameNorm = `${firstname} ${lastname}`.replace(/\s+/g, ' ').trim();
        const nameChanged =
          activateRows.length > 0 &&
          Boolean(desiredNameNorm) &&
          remoteNameNorm !== desiredNameNorm;

        if (relayChanged || nameChanged) {
          operations.push({
            opKey: `${ctrl.physicalDeviceId}:${phoneDigits}:update`,
            kind: 'update',
            physicalDeviceId: ctrl.physicalDeviceId,
            remoteUserId: remote.id,
            phoneE164,
            apartment: primaryRow.apartment,
            label: primaryRow.label,
            firstname,
            lastname,
            desiredOutput1: desiredOut1,
            desiredOutput2: desiredOut2,
            gateIds: affectedGateIds,
            gateNames: affectedGateNames,
            activateCredentialIds: activateRows.map((r) => r.credential_id),
            revokeCredentialIds: revokeRows.map((r) => r.credential_id),
            reasonHe:
              revokeRows.length > 0
                ? 'עדכון יציאת שער (שומר גישה לשער השני בבקר)'
                : relayChanged
                  ? 'פתיחת שער נוסף בבקר PalGate'
                  : 'עדכון שם/פרטים בבקר PalGate',
          });
        } else if (activateRows.length > 0 || revokeRows.length > 0) {
          operations.push({
            opKey: `${ctrl.physicalDeviceId}:${phoneDigits}:reconcile_sheet_only`,
            kind: 'reconcile_sheet_only',
            physicalDeviceId: ctrl.physicalDeviceId,
            remoteUserId: remote.id,
            phoneE164,
            apartment: primaryRow.apartment,
            label: primaryRow.label,
            firstname,
            lastname,
            desiredOutput1: desiredOut1,
            desiredOutput2: desiredOut2,
            gateIds: affectedGateIds,
            gateNames: affectedGateNames,
            activateCredentialIds: activateRows.map((r) => r.credential_id),
            revokeCredentialIds: revokeRows.map((r) => r.credential_id),
            reasonHe: 'כבר מעודכן ב-PalGate — עדכון סטטוס בגיליון בלבד',
          });
        }
      }
    }

    // 2. Identify remote users NOT in our Sheet (read-only ghosts or protected controller admins)
    for (const [phoneE164, remote] of remoteByNormPhone.entries()) {
      if (credsByPhone.has(phoneE164)) continue;
      const isLinkedAdmin = linkedAdminNorm !== null && phoneE164 === linkedAdminNorm;
      if (isLinkedAdmin || remote.admin) {
        protectedUsers.push({
          physicalDeviceId: ctrl.physicalDeviceId,
          phoneE164,
          remoteLabel: normalizeRemoteLabel(remote) || remote.id,
          reason: isLinkedAdmin ? 'linked_admin_phone' : 'controller_admin',
        });
        continue;
      }
      const rOut1 = isRemoteRelayEnabled(remote, '1');
      const rOut2 = isRemoteRelayEnabled(remote, '2');
      const ghostGates = ctrl.gates.filter((g) => {
        const ref = parsePhysicalDeviceRef(g.palgate_device_id, g.relay).ref;
        return (ref?.relay === '1' && rOut1) || (ref?.relay === '2' && rOut2);
      });
      if (
        params.gateFilterId &&
        params.gateFilterId !== 'all' &&
        !ghostGates.some((g) => g.gate_id === params.gateFilterId)
      ) {
        continue;
      }
      ghosts.push({
        physicalDeviceId: ctrl.physicalDeviceId,
        gateIds: (ghostGates.length > 0 ? ghostGates : ctrl.gates).map((g) => g.gate_id),
        gateNames: (ghostGates.length > 0 ? ghostGates : ctrl.gates).map((g) => g.name),
        remoteUserId: remote.id,
        phoneE164,
        remoteLabel: normalizeRemoteLabel(remote) || remote.id,
        output1: rOut1,
        output2: rOut2,
      });
    }
  }

  // Deterministic ordering for stable UI & plan hashing
  operations.sort((a, b) => a.opKey.localeCompare(b.opKey));
  ghosts.sort((a, b) =>
    `${a.physicalDeviceId}:${a.phoneE164}`.localeCompare(`${b.physicalDeviceId}:${b.phoneE164}`)
  );
  protectedUsers.sort((a, b) =>
    `${a.physicalDeviceId}:${a.phoneE164}`.localeCompare(`${b.physicalDeviceId}:${b.phoneE164}`)
  );

  const counts = {
    add: operations.filter((o) => o.kind === 'add').length,
    update: operations.filter((o) => o.kind === 'update').length,
    remove: operations.filter((o) => o.kind === 'remove').length,
    reconcileSheetOnly: operations.filter((o) => o.kind === 'reconcile_sheet_only').length,
    ghosts: ghosts.length,
    protected: protectedUsers.length,
    totalHardwareWrites: operations.filter((o) => o.kind !== 'reconcile_sheet_only').length,
  };

  const canonicalPayload = JSON.stringify(
    operations.map((o) => ({
      opKey: o.opKey,
      rid: o.remoteUserId,
      fn: o.firstname,
      ln: o.lastname,
      o1: o.desiredOutput1,
      o2: o.desiredOutput2,
      act: [...o.activateCredentialIds].sort(),
      rev: [...o.revokeCredentialIds].sort(),
    }))
  );

  return {
    controllers,
    unmappedGates,
    operations,
    ghosts,
    protectedUsers,
    counts,
    canonicalPayload,
  };
}
