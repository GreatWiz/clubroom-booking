import type {
  AccessCredential,
  AccessCredentialType,
  AccessGate,
  AccessSystem,
  Apartment,
  BuildingSettings,
} from '@/lib/types';
import { parseAccessGates } from '@/lib/types';

/**
 * Resolves the active hardware gates assigned to an apartment for a given system.
 * - For `parking`: uses `apartment.allowed_gates` (falling back to the first active parking gate if unset).
 * - For `intercom`: matches the apartment's `entrance` (falling back to the first active intercom).
 */
export function resolveGatesForApartment(
  apartment: Apartment | null,
  settings: BuildingSettings,
  system: AccessSystem
): AccessGate[] {
  const allGates = parseAccessGates(settings.access_gates_json).filter(
    (g) => g.active && g.system === system
  );
  if (allGates.length === 0) return [];

  if (system === 'parking') {
    if (apartment && apartment.allowed_gates.length > 0) {
      const allowedSet = new Set(apartment.allowed_gates);
      const matched = allGates.filter((g) => allowedSet.has(g.gate_id));
      if (matched.length > 0) return matched;
    }
    return [allGates[0]];
  }

  // Intercom: match entrance if configured, else first active door intercom
  if (apartment?.entrance) {
    const matched = allGates.find(
      (g) => g.entrance && g.entrance.trim() === apartment.entrance.trim()
    );
    if (matched) return [matched];
  }
  return [allGates[0]];
}

export function isValidSystemCredentialPair(
  system: AccessSystem,
  credentialType: AccessCredentialType
): boolean {
  if (system === 'intercom') {
    return credentialType === 'intercom_phone' || credentialType === 'intercom_label';
  }
  return (
    credentialType === 'gate_phone' ||
    credentialType === 'license_plate' ||
    credentialType === 'remote_fob'
  );
}

/**
 * Counts unique active/pending-provision values for an apartment, system, and credential type.
 * Fanning one phone number across multiple PalGate gates counts as ONE slot toward the quota.
 */
export function countUniqueQuotaUsage(params: {
  credentials: AccessCredential[];
  apartment: string;
  system: AccessSystem;
  credentialType: AccessCredentialType;
  excludeCredentialIds?: Set<string>;
  excludeValues?: Set<string>;
}): number {
  const unique = new Set<string>();
  for (const c of params.credentials) {
    if (c.apartment !== params.apartment) continue;
    if (c.system !== params.system || c.credential_type !== params.credentialType) continue;
    if (
      c.status !== 'active' &&
      c.status !== 'approved_to_provision' &&
      c.status !== 'pending_approval'
    ) {
      continue;
    }
    if (params.excludeCredentialIds?.has(c.credential_id)) continue;
    if (params.excludeValues?.has(c.value)) continue;
    unique.add(c.value);
  }
  return unique.size;
}

export function getApartmentQuotaLimit(
  apartment: Apartment | null,
  settings: BuildingSettings,
  system: AccessSystem,
  credentialType: AccessCredentialType
): number {
  if (system === 'intercom') {
    return apartment?.max_intercom_phones ?? settings.default_max_intercom_phones ?? 2;
  }
  if (credentialType === 'license_plate') {
    return apartment?.max_parking_plates ?? settings.default_max_parking_plates_per_spot ?? 2;
  }
  return apartment?.max_parking_phones ?? settings.default_max_parking_phones_per_spot ?? 2;
}

export function validateQuotaForAddition(params: {
  apartment: Apartment | null;
  apartmentId: string;
  settings: BuildingSettings;
  existingCredentials: AccessCredential[];
  system: AccessSystem;
  credentialType: AccessCredentialType;
  addingValues: string[];
  replacingCredentialIds?: string[];
}): { valid: boolean; used: number; limit: number; projected: number; error?: string } {
  const limit = getApartmentQuotaLimit(
    params.apartment,
    params.settings,
    params.system,
    params.credentialType
  );
  const replacingIds = new Set(params.replacingCredentialIds ?? []);
  const replacingValues = new Set<string>();
  for (const c of params.existingCredentials) {
    if (
      replacingIds.has(c.credential_id) &&
      c.apartment === params.apartmentId &&
      c.system === params.system &&
      c.credential_type === params.credentialType
    ) {
      replacingValues.add(c.value);
    }
  }

  const remaining = new Set<string>();
  for (const c of params.existingCredentials) {
    if (c.apartment !== params.apartmentId) continue;
    if (c.system !== params.system || c.credential_type !== params.credentialType) continue;
    if (
      c.status !== 'active' &&
      c.status !== 'approved_to_provision' &&
      c.status !== 'pending_approval'
    ) {
      continue;
    }
    if (replacingIds.has(c.credential_id) || replacingValues.has(c.value)) continue;
    remaining.add(c.value);
  }

  const usedBefore = countUniqueQuotaUsage({
    credentials: params.existingCredentials,
    apartment: params.apartmentId,
    system: params.system,
    credentialType: params.credentialType,
  });

  const projectedSet = new Set(remaining);
  for (const val of params.addingValues) {
    if (val) projectedSet.add(val);
  }

  const projected = projectedSet.size;
  if (projected > limit) {
    return {
      valid: false,
      used: usedBefore,
      limit,
      projected,
      error: `חריגה ממכסת הדירה (${usedBefore}/${limit}). יש לבחור מספר קיים להחלפה.`,
    };
  }
  return { valid: true, used: usedBefore, limit, projected };
}
