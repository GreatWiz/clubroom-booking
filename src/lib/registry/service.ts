import crypto from 'crypto';
import { getConfig } from '@/lib/config';
import { getRepository } from '@/lib/sheets/repository';
import { getPhotoStorage } from '@/lib/storage/adapter';
import {
  createOtpChallenge,
  decodeOtpChallenge,
  otpCodeMatches,
} from '@/lib/auth/otp';
import {
  LIMITS,
  checkLimit,
  consume,
  getRateLimitStore,
  hashKey,
  withDistributedLock,
} from '@/lib/security/rate-limit';
import {
  revokeResidentAccessCredentials,
  suspendResidentAccess,
} from '@/lib/bookings/service';
import {
  getAccessHardwareAdapter,
  normalizeIsraeliPhone,
  normalizeLicensePlate,
} from '@/lib/access/palgate';
import {
  isValidSystemCredentialPair,
  resolveGatesForApartment,
  validateQuotaForAddition,
} from '@/lib/access/quotas';
import {
  notifyAdminsNewRegistryRequest,
  sendCredentialUpdatedEmail,
  sendLeaseExpiryWarningEmail,
  sendOwnerEndorsementRequestEmail,
  sendRegistrationOtpEmail,
  sendRequestDecisionEmail,
} from '@/lib/notifications/registry';
import { sendAdminAlertNotification } from '@/lib/notifications/router';
import {
  parseAccessGates,
  type AccessCredential,
  type Apartment,
  type OccupancyRole,
  type RegistrationRequest,
  type RegistrationRequestType,
  type RequestedIntercomPayload,
  type RequestedParkingPayload,
  type Resident,
} from '@/lib/types';

const REG_TOKEN_TTL_MS = 15 * 60 * 1000;
const REG_OTP_TTL_MS = 10 * 60 * 1000;

function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function signRegistrationToken(email: string, now = Date.now()): string {
  const secret = getConfig().AUTH_SECRET;
  const jti = crypto.randomBytes(12).toString('hex');
  const body = Buffer.from(
    JSON.stringify({ email: email.trim().toLowerCase(), exp: now + REG_TOKEN_TTL_MS, jti }),
    'utf8'
  ).toString('base64url');
  return `${body}.${hmacHex(secret, `reg:${body}`)}`;
}

export function verifyRegistrationToken(
  token: string,
  now = Date.now()
): { valid: true; email: string; jti: string; exp: number } | { valid: false } {
  const secret = getConfig().AUTH_SECRET;
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false };
  const [body, sig] = parts;
  if (!safeEqualHex(sig, hmacHex(secret, `reg:${body}`))) return { valid: false };
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      email?: string;
      exp?: number;
      jti?: string;
    };
    if (!parsed.email || !parsed.exp || now > parsed.exp) return { valid: false };
    return {
      valid: true,
      email: parsed.email.toLowerCase(),
      jti: parsed.jti || hashKey(body),
      exp: parsed.exp,
    };
  } catch {
    return { valid: false };
  }
}

/**
 * Verifies a registration token AND atomically claims its single-use `jti`
 * so one verified OTP token cannot be replayed across repeated registration submissions.
 */
export async function consumeRegistrationToken(
  token: string,
  expectedEmail: string,
  now = Date.now()
): Promise<{ valid: true; email: string } | { valid: false; error: string }> {
  const verified = verifyRegistrationToken(token, now);
  if (!verified.valid || verified.email !== expectedEmail.trim().toLowerCase()) {
    return { valid: false, error: 'אסימון האימות פג תוקף או אינו תואם לאימייל שהוזן.' };
  }
  const store = getRateLimitStore();
  const claimed = await store.setIfAbsent(
    `reg:tok:used:${verified.jti}`,
    '1',
    Math.max(1000, verified.exp - now)
  );
  if (!claimed) {
    return { valid: false, error: 'אסימון האימות כבר נוצל. יש לבקש קוד אימות חדש.' };
  }
  return { valid: true, email: verified.email };
}

export async function requestRegistrationOtp(
  emailRaw: string,
  ip: string
): Promise<{
  ok: boolean;
  challengeToken?: string;
  demoCode?: string;
  resendAfterSeconds?: number;
  retryAfterSeconds?: number;
  error?: string;
  status?: number;
}> {
  const email = emailRaw.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    return { ok: false, error: 'כתובת אימייל לא תקינה.', status: 400 };
  }

  const cfg = getConfig();
  const ipHash = hashKey(ip);
  const emailHash = hashKey(email);
  const day = new Date().toISOString().slice(0, 10);

  const [ipHour, ipDay, idCooldown, idHour, idDay, globalDay] = await Promise.all([
    checkLimit(`reg:otp:ip:h:${ipHash}`, LIMITS.otpIpHour),
    checkLimit(`reg:otp:ip:d:${ipHash}`, LIMITS.otpIpDay),
    checkLimit(`reg:otp:cd:${emailHash}`, LIMITS.otpIdentifierCooldown),
    checkLimit(`reg:otp:id:h:${emailHash}`, LIMITS.otpIdentifierHour),
    checkLimit(`reg:otp:id:d:${emailHash}`, LIMITS.otpIdentifierDay),
    checkLimit(`otp:global:${day}`, {
      limit: cfg.OTP_DAILY_GLOBAL_LIMIT,
      windowMs: 24 * 60 * 60 * 1000,
    }),
  ]);

  if (!idCooldown.allowed) {
    return {
      ok: false,
      error: `כבר נשלח קוד לאחרונה. נסו שוב בעוד ${idCooldown.retryAfterSeconds} שניות.`,
      status: 429,
      retryAfterSeconds: idCooldown.retryAfterSeconds,
    };
  }
  const blocked = [ipHour, ipDay, idHour, idDay, globalDay].find((r) => !r.allowed);
  if (blocked) {
    return {
      ok: false,
      error: 'בוצעו יותר מדי ניסיונות. נסו שוב מאוחר יותר.',
      status: 429,
      retryAfterSeconds: blocked.retryAfterSeconds,
    };
  }

  await Promise.all([
    consume(`reg:otp:ip:h:${ipHash}`, LIMITS.otpIpHour),
    consume(`reg:otp:ip:d:${ipHash}`, LIMITS.otpIpDay),
    consume(`reg:otp:cd:${emailHash}`, LIMITS.otpIdentifierCooldown),
    consume(`reg:otp:id:h:${emailHash}`, LIMITS.otpIdentifierHour),
    consume(`reg:otp:id:d:${emailHash}`, LIMITS.otpIdentifierDay),
    consume(`otp:global:${day}`, {
      limit: cfg.OTP_DAILY_GLOBAL_LIMIT,
      windowMs: 24 * 60 * 60 * 1000,
    }),
  ]);

  const challenge = createOtpChallenge(`REG:${email}`);
  await getRateLimitStore().set(`reg:latest:${emailHash}`, challenge.jti, REG_OTP_TTL_MS);
  const settings = await getRepository().getSettings();
  await sendRegistrationOtpEmail(email, challenge.code, settings);

  return {
    ok: true,
    challengeToken: challenge.challengeToken,
    demoCode: cfg.DEMO_MODE && cfg.EMAIL_PROVIDER === 'console' ? challenge.code : undefined,
    resendAfterSeconds: 60,
  };
}

export async function verifyRegistrationOtp(
  challengeToken: string,
  code: string,
  ip: string
): Promise<{
  ok: boolean;
  registrationToken?: string;
  email?: string;
  retryAfterSeconds?: number;
  error?: string;
  status?: number;
}> {
  const ipCheck = await checkLimit(`reg:verify:ip:${hashKey(ip)}`, LIMITS.verifyFailIpHour);
  if (!ipCheck.allowed) {
    return {
      ok: false,
      error: 'יותר מדי ניסיונות אימות. נסו שוב מאוחר יותר.',
      status: 429,
      retryAfterSeconds: ipCheck.retryAfterSeconds,
    };
  }

  const decoded = decodeOtpChallenge(challengeToken);
  if (!decoded.ok || !decoded.challenge.rid.startsWith('REG:')) {
    return { ok: false, error: 'קוד האימות אינו תקין או שפג תוקפו.', status: 400 };
  }

  const email = decoded.challenge.rid.slice(4);
  const emailHash = hashKey(email);
  const store = getRateLimitStore();
  const usedKey = `reg:used:${decoded.challenge.jti}`;
  if (await store.get(usedKey)) {
    return { ok: false, error: 'כבר נעשה שימוש בקוד זה. בקשו קוד חדש.', status: 400 };
  }

  const latest = await store.get(`reg:latest:${emailHash}`);
  if (latest && latest !== decoded.challenge.jti) {
    return { ok: false, error: 'נשלח קוד חדש יותר. יש להשתמש בקוד האחרון שנשלח.', status: 400 };
  }

  const attempts = await consume(`reg:att:${decoded.challenge.jti}`, {
    limit: LIMITS.verifyPerChallenge,
    windowMs: REG_OTP_TTL_MS,
  });
  if (!attempts.allowed) {
    return {
      ok: false,
      error: 'חרגתם ממספר הניסיונות לקוד זה. בקשו קוד חדש.',
      status: 429,
      retryAfterSeconds: attempts.retryAfterSeconds,
    };
  }

  if (!otpCodeMatches(decoded.challenge, code)) {
    await consume(`reg:verify:ip:${hashKey(ip)}`, LIMITS.verifyFailIpHour);
    return { ok: false, error: 'הקוד שגוי. נסו שוב.', status: 401 };
  }

  const claimed = await store.setIfAbsent(
    usedKey,
    '1',
    Math.max(1000, decoded.challenge.exp - Date.now())
  );
  if (!claimed) {
    return { ok: false, error: 'כבר נעשה שימוש בקוד זה. בקשו קוד חדש.', status: 400 };
  }
  const registrationToken = signRegistrationToken(email);
  return { ok: true, registrationToken, email };
}

function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

export interface SubmitRegistrationInput {
  request_type: RegistrationRequestType;
  apartment: string;
  applicant_name: string;
  applicant_email: string;
  applicant_phone: string;
  claimed_role: OccupancyRole;
  lease_start?: string;
  lease_end?: string;
  requested_clubroom: boolean;
  intercom?: RequestedIntercomPayload;
  parking?: RequestedParkingPayload;
  replaces_credential_ids?: string[];
  proof_file_id?: string;
  proof_type?: string;
  /** Set when submitted directly by a verified Owner registering their tenant or household */
  initiatedByOwner?: Resident;
}

export async function submitRegistrationRequest(
  input: SubmitRegistrationInput
): Promise<{ request?: RegistrationRequest; error?: string }> {
  const repo = getRepository();
  const [settings, apartments, residents] = await Promise.all([
    repo.getSettings(),
    repo.listApartments(),
    repo.listResidents(),
  ]);

  const aptId = input.apartment.trim();
  const apt = apartments.find((a) => a.apartment_id === aptId);
  if (!apt) {
    return { error: 'מספר הדירה שנבחר לא נמצא ברשימת דירות הבניין.' };
  }

  // Server-side enforcement of mandatory proof document policy (cannot be bypassed by raw POST)
  if (!input.initiatedByOwner && input.request_type !== 'access_change' && input.request_type !== 'move_out') {
    const isOwnerClaim =
      input.claimed_role === 'owner_resident' || input.claimed_role === 'non_resident_owner';
    if (isOwnerClaim && settings.require_proof_for_owner && !input.proof_file_id) {
      return { error: 'בהתאם למדיניות הבניין יש לצרף אסמכתת בעלות (מושחרת) לפני שליחת הבקשה.' };
    }
    if (input.claimed_role === 'tenant' && settings.require_proof_for_tenant && !input.proof_file_id) {
      return { error: 'בהתאם למדיניות הבניין יש לצרף חוזה שכירות (מושחר) לפני שליחת הבקשה.' };
    }
  }

  const normalizedPhone = normalizeIsraeliPhone(input.applicant_phone);
  if (!normalizedPhone) {
    return { error: 'מספר הטלפון הנייד אינו תקין (למשל 050-1234567).' };
  }

  // Normalize requested intercom & parking payloads
  const cleanIntercom: RequestedIntercomPayload = {};
  if (input.intercom?.display_name?.trim()) {
    cleanIntercom.display_name = input.intercom.display_name.trim().slice(0, 60);
  }
  if (input.intercom?.phones?.length) {
    const phones: string[] = [];
    for (const p of input.intercom.phones) {
      if (!p.trim()) continue;
      const norm = normalizeIsraeliPhone(p);
      if (!norm) return { error: `מספר טלפון אינטרקום לא תקין: ${p}` };
      if (!phones.includes(norm)) phones.push(norm);
    }
    if (phones.length > 0) cleanIntercom.phones = phones;
  }

  const cleanParking: RequestedParkingPayload = {};
  if (input.parking?.phones?.length) {
    const phones: Array<{ value: string; label?: string }> = [];
    for (const item of input.parking.phones) {
      if (!item.value.trim()) continue;
      const norm = normalizeIsraeliPhone(item.value);
      if (!norm) return { error: `מספר טלפון ל-PalGate לא תקין: ${item.value}` };
      if (!phones.some((x) => x.value === norm)) {
        phones.push({ value: norm, label: (item.label || input.applicant_name).trim().slice(0, 60) });
      }
    }
    if (phones.length > 0) cleanParking.phones = phones;
  }
  if (input.parking?.plates?.length) {
    const plates: Array<{ value: string; label?: string }> = [];
    for (const item of input.parking.plates) {
      if (!item.value.trim()) continue;
      const norm = normalizeLicensePlate(item.value);
      if (!norm) return { error: `לוחית רישוי לא תקינה: ${item.value}` };
      if (!plates.some((x) => x.value === norm)) {
        plates.push({ value: norm, label: (item.label || input.applicant_name).trim().slice(0, 60) });
      }
    }
    if (plates.length > 0) cleanParking.plates = plates;
  }

  // Determine owner endorsement workflow for tenant requests
  const activeOwners = residents.filter(
    (r) =>
      r.apartment === aptId &&
      r.status === 'active' &&
      (r.occupancy_role === 'owner_resident' || r.occupancy_role === 'non_resident_owner')
  );

  let ownerApprovalStatus: RegistrationRequest['owner_approval_status'] = 'not_required';
  let ownerApprovedBy = '';
  if (input.initiatedByOwner) {
    ownerApprovalStatus = 'owner_approved';
    ownerApprovedBy = input.initiatedByOwner.resident_id;
  } else if (input.claimed_role === 'tenant' && activeOwners.length > 0) {
    ownerApprovalStatus = 'pending_owner';
  }

  const nowIso = new Date().toISOString();
  const req: RegistrationRequest = {
    request_id: genId('REQ'),
    request_type: input.request_type,
    apartment: aptId,
    applicant_name: input.applicant_name.trim().slice(0, 80),
    applicant_email: input.applicant_email.trim().toLowerCase(),
    applicant_phone: normalizedPhone,
    claimed_role: input.claimed_role,
    lease_start: input.lease_start?.trim() || '',
    lease_end: input.lease_end?.trim() || '',
    requested_clubroom:
      input.claimed_role === 'non_resident_owner'
        ? Boolean(settings.allow_non_resident_owner_clubroom && input.requested_clubroom)
        : Boolean(input.requested_clubroom),
    requested_intercom_json:
      Object.keys(cleanIntercom).length > 0 ? JSON.stringify(cleanIntercom) : '',
    requested_parking_json:
      Object.keys(cleanParking).length > 0 ? JSON.stringify(cleanParking) : '',
    replaces_credential_ids: (input.replaces_credential_ids ?? []).join(','),
    proof_file_id: input.proof_file_id || '',
    proof_type: input.proof_type || '',
    owner_approval_status: ownerApprovalStatus,
    owner_approved_by: ownerApprovedBy,
    committee_status: 'pending',
    reviewed_by: '',
    review_note: '',
    created_at: nowIso,
    updated_at: nowIso,
  };

  await repo.upsertRegistrationRequest(req);
  await repo.appendAudit({
    timestamp: nowIso,
    actor_id: input.initiatedByOwner?.resident_id || req.applicant_email,
    action: 'REGISTRY_REQUEST_CREATED',
    booking_id: req.request_id,
    status: 'ok',
    details: `${req.request_type} Apt ${req.apartment} (${req.claimed_role}, owner=${req.owner_approval_status})`,
  });

  // Notify verified apartment owners if a tenant self-registered
  if (ownerApprovalStatus === 'pending_owner') {
    await Promise.all(
      activeOwners.map((owner) => sendOwnerEndorsementRequestEmail(owner, req, settings))
    );
  }

  // Notify committee admins
  const admins = residents.filter((r) => r.role === 'admin' && r.status === 'active');
  await notifyAdminsNewRegistryRequest(admins, req, settings);

  return { request: req };
}

export async function endorseTenantRequest(
  owner: Resident,
  requestId: string,
  decision: 'approve' | 'reject'
): Promise<{ request?: RegistrationRequest; error?: string }> {
  const repo = getRepository();
  const [req, settings, residents] = await Promise.all([
    repo.findRegistrationRequestById(requestId),
    repo.getSettings(),
    repo.listResidents(),
  ]);
  if (!req) return { error: 'הבקשה לא נמצאה.' };
  const isOwnerRole =
    owner.occupancy_role === 'owner_resident' || owner.occupancy_role === 'non_resident_owner';
  if (!isOwnerRole || owner.apartment !== req.apartment) {
    return { error: 'רק בעל הדירה הרשום רשאי לאמת בקשת שוכר לדירה זו.' };
  }
  if (req.committee_status !== 'pending') {
    return { error: 'הבקשה כבר טופלה.' };
  }
  if (req.owner_approval_status !== 'pending_owner' || req.claimed_role !== 'tenant') {
    return { error: 'בקשה זו אינה ממתינה לאימות בעל הדירה.' };
  }

  const updated = await repo.upsertRegistrationRequest({
    ...req,
    owner_approval_status: decision === 'approve' ? 'owner_approved' : 'owner_rejected',
    owner_approved_by: owner.resident_id,
  });

  await repo.appendAudit({
    timestamp: new Date().toISOString(),
    actor_id: owner.resident_id,
    action: decision === 'approve' ? 'OWNER_ENDORSED_TENANT' : 'OWNER_FLAGGED_TENANT',
    booking_id: req.request_id,
    status: decision === 'approve' ? 'ok' : 'warn',
    details: `Apt ${req.apartment}: ${req.applicant_name}`,
  });

  const admins = residents.filter((r) => r.role === 'admin' && r.status === 'active');
  await sendAdminAlertNotification(
    admins,
    decision === 'approve'
      ? `בעל דירה ${req.apartment} אימת את היכרות השוכר ${req.applicant_name} (ממתין לאישור הוועד)`
      : `התראה: בעל דירה ${req.apartment} סימן את ${req.applicant_name} כלא מוכר`,
    `בקשה ${req.request_id} עודכנה ע״י ${owner.full_name} (בעל דירה ${req.apartment}). האישור הסופי מתבצע בלוח הוועד.`,
    settings
  );

  return { request: updated };
}

/**
 * Submits an intercom/PalGate access change request from a signed-in owner or resident,
 * enforcing apartment quotas (with paired replacement support).
 */
export async function submitAccessChangeRequest(
  actor: Resident,
  params: {
    apartment: string;
    system: 'parking' | 'intercom';
    action: 'add' | 'replace' | 'remove';
    credentialType: 'gate_phone' | 'license_plate' | 'intercom_phone';
    value?: string;
    label?: string;
    intercomDisplayName?: string;
    replacesCredentialId?: string;
  }
): Promise<{ request?: RegistrationRequest; revokedCount?: number; error?: string }> {
  if (!isValidSystemCredentialPair(params.system, params.credentialType)) {
    return { error: 'התאמת מערכת וסוג זיהוי אינה תקינה.' };
  }

  const repo = getRepository();
  const [settings, apt, existingCreds] = await Promise.all([
    repo.getSettings(),
    repo.findApartmentById(params.apartment),
    repo.listAccessCredentials({ apartment: params.apartment }),
  ]);

  if (actor.role !== 'admin' && actor.apartment !== params.apartment) {
    return { error: 'אין הרשאה לעדכן גישות לדירה זו.' };
  }

  // Removal requests go through committee approval for non-admins; only committee executes credential status changes
  if (params.action === 'remove') {
    const target = existingCreds.find(
      (c) =>
        c.credential_id === params.replacesCredentialId &&
        c.system === params.system &&
        c.credential_type === params.credentialType
    );
    if (!target) return { error: 'הפריט להסרה לא נמצא.' };
    if (actor.role !== 'admin') {
      return submitRegistrationRequest({
        request_type: 'access_change',
        apartment: params.apartment,
        applicant_name: actor.full_name,
        applicant_email: actor.email,
        applicant_phone: actor.phone_e164,
        claimed_role: actor.occupancy_role ?? 'owner_resident',
        requested_clubroom: false,
        replaces_credential_ids: [target.credential_id],
        initiatedByOwner:
          actor.occupancy_role === 'owner_resident' || actor.occupancy_role === 'non_resident_owner'
            ? actor
            : undefined,
      });
    }
    const hardware = getAccessHardwareAdapter();
    const gateById = new Map(
      parseAccessGates(settings.access_gates_json).map((g) => [g.gate_id, g])
    );
    const nowIso = new Date().toISOString();
    const siblings = existingCreds.filter(
      (c) =>
        c.system === target.system &&
        c.credential_type === target.credential_type &&
        c.value === target.value &&
        (c.status === 'active' || c.status === 'approved_to_provision')
    );
    for (const cred of siblings) {
      const revokeRes = await hardware.revokeCredential(
        cred,
        apt,
        gateById.get(cred.gate_id) ?? null
      );
      await repo.upsertAccessCredential({
        ...cred,
        status: revokeRes.status,
        revoked_at: revokeRes.status === 'revoked' ? nowIso : cred.revoked_at,
        notes: `הוסר ע״י ועד הבית (${actor.full_name})`,
      });
    }
    await repo.appendAudit({
      timestamp: nowIso,
      actor_id: actor.resident_id,
      action: 'ACCESS_REVOCATION_REQUESTED',
      booking_id: target.credential_id,
      status: 'ok',
      details: `Apt ${params.apartment} ${target.system} ${target.value} (${siblings.length} gates)`,
    });
    return { revokedCount: siblings.length };
  }

  // Normalize incoming value
  let normalizedValue: string | null = null;
  if (params.credentialType === 'license_plate') {
    normalizedValue = normalizeLicensePlate(params.value || '');
    if (!normalizedValue) return { error: 'לוחית רישוי לא תקינה (7 או 8 ספרות).' };
  } else {
    normalizedValue = normalizeIsraeliPhone(params.value || '');
    if (!normalizedValue) return { error: 'מספר טלפון לא תקין (למשל 050-1234567).' };
  }

  const replacingIds: string[] = [];
  if (params.replacesCredentialId) {
    const target = existingCreds.find(
      (c) =>
        c.credential_id === params.replacesCredentialId &&
        c.apartment === params.apartment &&
        c.system === params.system &&
        c.credential_type === params.credentialType
    );
    if (!target) {
      return { error: 'הפריט שנבחר להחלפה אינו תואם למערכת או לדירה זו.' };
    }
    replacingIds.push(target.credential_id);
  }

  const quota = validateQuotaForAddition({
    apartment: apt,
    apartmentId: params.apartment,
    settings,
    existingCredentials: existingCreds,
    system: params.system,
    credentialType: params.credentialType,
    addingValues: [normalizedValue],
    replacingCredentialIds: replacingIds,
  });
  if (!quota.valid) {
    return { error: quota.error };
  }

  const intercomPayload: RequestedIntercomPayload | undefined =
    params.system === 'intercom'
      ? {
          display_name: params.intercomDisplayName?.trim() || undefined,
          phones: [normalizedValue],
        }
      : undefined;

  const parkingPayload: RequestedParkingPayload | undefined =
    params.system === 'parking'
      ? params.credentialType === 'license_plate'
        ? { plates: [{ value: normalizedValue, label: params.label || actor.full_name }] }
        : { phones: [{ value: normalizedValue, label: params.label || actor.full_name }] }
      : undefined;

  return submitRegistrationRequest({
    request_type: 'access_change',
    apartment: params.apartment,
    applicant_name: actor.full_name,
    applicant_email: actor.email,
    applicant_phone: actor.phone_e164,
    claimed_role: actor.occupancy_role ?? 'owner_resident',
    requested_clubroom: false,
    intercom: intercomPayload,
    parking: parkingPayload,
    replaces_credential_ids: replacingIds,
    initiatedByOwner:
      actor.occupancy_role === 'owner_resident' || actor.occupancy_role === 'non_resident_owner'
        ? actor
        : undefined,
  });
}

async function purgeProofFile(proofFileId: string): Promise<boolean> {
  if (!proofFileId) return true;
  try {
    return await getPhotoStorage().deletePhoto(proofFileId);
  } catch {
    return false;
  }
}

/**
 * Committee approves or rejects a RegistrationRequest inside a distributed lock.
 * Approval atomically creates/activates the Resident, fans out multi-gate PalGate & Door Intercom
 * credentials into the Provisioning Queue, marks replaced credentials for revocation, and auto-purges proofs.
 */
export async function reviewRegistrationRequest(
  admin: Resident,
  requestId: string,
  decision: 'approve' | 'reject',
  reviewNote = ''
): Promise<{
  request?: RegistrationRequest;
  resident?: Resident;
  createdCredentials?: AccessCredential[];
  cancelledBookings?: number;
  queuedRevocations?: number;
  error?: string;
}> {
  if (admin.role !== 'admin') {
    return { error: 'רק ועד הבית רשאי לאשר או לדחות בקשות.' };
  }

  let postLockNotification:
    | {
        type: 'decision';
        request: RegistrationRequest;
        decision: 'approved' | 'rejected';
        settings: Awaited<ReturnType<ReturnType<typeof getRepository>['getSettings']>>;
        note: string;
        offboardAlert?: {
          admins: Resident[];
          target: Resident;
          cancelledBookings: number;
          queuedRevocations: number;
        };
      }
    | null = null;

  const lockResult = await withDistributedLock('registry', async () => {
    const repo = getRepository();
    // Fresh reads inside the distributed lock so concurrent/retried approvals cannot race on cached Sheets data (P0 #3).
    const [allRequests, settings, existingResidents, existingCreds, apartments] = await Promise.all([
      repo.listRegistrationRequests({ fresh: true }),
      repo.getSettings(),
      repo.listResidents({ fresh: true }),
      repo.listAccessCredentials(undefined, { fresh: true }),
      repo.listApartments({ fresh: true }),
    ]);

    const req = allRequests.find((r) => r.request_id === requestId) ?? null;
    if (!req) return { error: 'הבקשה לא נמצאה.' };
    if (req.committee_status !== 'pending') return { error: 'הבקשה כבר טופלה.' };

    const nowIso = new Date().toISOString();

    if (decision === 'reject') {
      // Commit decision first, then purge proof and clear proof_file_id only if deletion succeeded.
      let updated = await repo.upsertRegistrationRequest({
        ...req,
        committee_status: 'rejected',
        reviewed_by: admin.resident_id,
        review_note: reviewNote,
        updated_at: nowIso,
      });
      if (req.proof_file_id) {
        const deleted = await purgeProofFile(req.proof_file_id);
        if (deleted) {
          updated = await repo.upsertRegistrationRequest({ ...updated, proof_file_id: '' });
        } else {
          await repo.appendAudit({
            timestamp: nowIso,
            actor_id: admin.resident_id,
            action: 'PROOF_PURGE_FAILED',
            booking_id: req.request_id,
            status: 'warn',
            details: `Will retry purge on next cron run for ${req.proof_file_id}`,
          });
        }
      }
      await repo.appendAudit({
        timestamp: nowIso,
        actor_id: admin.resident_id,
        action: 'REGISTRY_REQUEST_REJECTED',
        booking_id: req.request_id,
        status: 'ok',
        details: `Apt ${req.apartment} ${req.applicant_name}: ${reviewNote || 'rejected'}`,
      });
      postLockNotification = { type: 'decision', request: updated, decision: 'rejected', settings, note: reviewNote };
      return { request: updated };
    }

    // Handle move_out approval: only committee approval triggers offboarding cascade
    if (req.request_type === 'move_out') {
      const targetId = req.replaces_credential_ids.trim();
      const targetResident =
        (targetId ? existingResidents.find((r) => r.resident_id === targetId) : undefined) ??
        existingResidents.find(
          (r) =>
            r.apartment === req.apartment &&
            r.email.toLowerCase() === req.applicant_email.toLowerCase()
        );
      if (!targetResident) {
        return { error: 'הדייר לניתוק לא נמצא.' };
      }
      const offboard = await offboardResidentUnlocked(
        admin,
        targetResident.resident_id,
        reviewNote || 'אישור ועד לבקשת סיום שכירות / מעבר דירה',
        { existingResidents, settings }
      );
      if (offboard.error) {
        return { error: offboard.error };
      }
      let updatedReq = await repo.upsertRegistrationRequest({
        ...req,
        committee_status: 'approved',
        reviewed_by: admin.resident_id,
        review_note: reviewNote,
        updated_at: nowIso,
      });
      if (req.proof_file_id) {
        const deleted = await purgeProofFile(req.proof_file_id);
        if (deleted) {
          updatedReq = await repo.upsertRegistrationRequest({ ...updatedReq, proof_file_id: '' });
        }
      }
      await repo.appendAudit({
        timestamp: nowIso,
        actor_id: admin.resident_id,
        action: 'REGISTRY_REQUEST_APPROVED',
        booking_id: req.request_id,
        status: 'ok',
        details: `Move-out approved for Apt ${req.apartment} ${req.applicant_name} (cancelledBookings=${offboard.cancelledBookings}, queuedRevocations=${offboard.queuedRevocations})`,
      });
      postLockNotification = {
        type: 'decision',
        request: updatedReq,
        decision: 'approved',
        settings,
        note: reviewNote,
        offboardAlert: {
          admins: existingResidents.filter((r) => r.role === 'admin' && r.status === 'active'),
          target: targetResident,
          cancelledBookings: offboard.cancelledBookings,
          queuedRevocations: offboard.queuedRevocations,
        },
      };
      return {
        request: updatedReq,
        resident: offboard.resident,
        createdCredentials: [],
        cancelledBookings: offboard.cancelledBookings,
        queuedRevocations: offboard.queuedRevocations,
      };
    }

    // Approve registration or access_change!
    const apt = apartments.find((a) => a.apartment_id === req.apartment) ?? null;
    const hardware = getAccessHardwareAdapter();
    const gateList = parseAccessGates(settings.access_gates_json);
    const gateById = new Map(gateList.map((g) => [g.gate_id, g]));

    // 1. Parse requested Intercom & Parking payloads and re-validate quotas inside the lock
    let intercomPayload: RequestedIntercomPayload = {};
    let parkingPayload: RequestedParkingPayload = {};
    try {
      if (req.requested_intercom_json) intercomPayload = JSON.parse(req.requested_intercom_json);
    } catch {
      /* ignore */
    }
    try {
      if (req.requested_parking_json) parkingPayload = JSON.parse(req.requested_parking_json);
    } catch {
      /* ignore */
    }

    const replacingIds = req.replaces_credential_ids
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const addingParkingPhones = (parkingPayload.phones ?? [])
      .map((p) => normalizeIsraeliPhone(p.value))
      .filter((v): v is string => Boolean(v));
    if (addingParkingPhones.length > 0) {
      const q = validateQuotaForAddition({
        apartment: apt,
        apartmentId: req.apartment,
        settings,
        existingCredentials: existingCreds,
        system: 'parking',
        credentialType: 'gate_phone',
        addingValues: addingParkingPhones,
        replacingCredentialIds: replacingIds,
      });
      if (!q.valid) return { error: q.error };
    }

    const addingParkingPlates = (parkingPayload.plates ?? [])
      .map((p) => normalizeLicensePlate(p.value))
      .filter((v): v is string => Boolean(v));
    if (addingParkingPlates.length > 0) {
      const q = validateQuotaForAddition({
        apartment: apt,
        apartmentId: req.apartment,
        settings,
        existingCredentials: existingCreds,
        system: 'parking',
        credentialType: 'license_plate',
        addingValues: addingParkingPlates,
        replacingCredentialIds: replacingIds,
      });
      if (!q.valid) return { error: q.error };
    }

    const addingIntercomPhones = (intercomPayload.phones ?? [])
      .map((p) => normalizeIsraeliPhone(p))
      .filter((v): v is string => Boolean(v));
    if (addingIntercomPhones.length > 0) {
      const q = validateQuotaForAddition({
        apartment: apt,
        apartmentId: req.apartment,
        settings,
        existingCredentials: existingCreds,
        system: 'intercom',
        credentialType: 'intercom_phone',
        addingValues: addingIntercomPhones,
        replacingCredentialIds: replacingIds,
      });
      if (!q.valid) return { error: q.error };
    }

    // 2. Match existing Resident strictly by verified EMAIL in the same apartment (NEVER merge by phone alone — P0 #1).
    let savedResident = existingResidents.find(
      (r) =>
        r.apartment === req.apartment &&
        r.email.toLowerCase() === req.applicant_email.toLowerCase()
    );

    if (req.request_type !== 'access_change') {
      const clubroomEnabled =
        req.claimed_role === 'non_resident_owner'
          ? Boolean(settings.allow_non_resident_owner_clubroom && req.requested_clubroom)
          : Boolean(req.requested_clubroom);

      const residentRecord: Resident = savedResident
        ? {
            ...savedResident,
            full_name: req.applicant_name || savedResident.full_name,
            email: savedResident.email,
            phone_e164: req.applicant_phone || savedResident.phone_e164,
            // Never resurrect admin privileges on suspended/moved_out ex-admin rows
            role: savedResident.status === 'active' ? savedResident.role : 'resident',
            status: 'active',
            occupancy_role: req.claimed_role,
            clubroom_enabled: clubroomEnabled,
            lease_start_date: req.lease_start || savedResident.lease_start_date || '',
            lease_end_date: req.lease_end || savedResident.lease_end_date || '',
            verified_by:
              req.owner_approval_status === 'owner_approved' && req.owner_approved_by
                ? `owner:${req.owner_approved_by}+admin:${admin.resident_id}`
                : `admin:${admin.resident_id}`,
            updated_at: nowIso,
          }
        : {
            resident_id: genId('RES'),
            full_name: req.applicant_name,
            apartment: req.apartment,
            email: req.applicant_email,
            phone_e164: req.applicant_phone,
            role: 'resident',
            status: 'active',
            preferred_channel: 'email',
            notes: '',
            occupancy_role: req.claimed_role,
            clubroom_enabled: clubroomEnabled,
            lease_start_date: req.lease_start,
            lease_end_date: req.lease_end,
            verified_by:
              req.owner_approval_status === 'owner_approved' && req.owner_approved_by
                ? `owner:${req.owner_approved_by}+admin:${admin.resident_id}`
                : `admin:${admin.resident_id}`,
            updated_at: nowIso,
          };

      savedResident = await repo.upsertResident(residentRecord);
    }

    const credentialOwnerId = savedResident?.resident_id ?? '';

    // 3. Update Apartment occupancy status (only on registration requests) & lobby intercom display name
    if (apt) {
      const nextOccupancy: Apartment['occupancy_status'] =
        req.request_type === 'access_change'
          ? apt.occupancy_status
          : req.claimed_role === 'tenant'
            ? 'rented'
            : req.claimed_role === 'owner_resident'
              ? 'owner_occupied'
              : apt.occupancy_status === 'unregistered'
                ? 'rented'
                : apt.occupancy_status;
      if (
        nextOccupancy !== apt.occupancy_status ||
        (intercomPayload.display_name && intercomPayload.display_name !== apt.intercom_display_name)
      ) {
        await repo.upsertApartment({
          ...apt,
          occupancy_status: nextOccupancy,
          intercom_display_name: intercomPayload.display_name || apt.intercom_display_name,
          updated_at: nowIso,
        });
      }
    }

    // 4. Queue any replaced credentials (and all their sibling gate rows) for revocation
    const revokedCredIds = new Set<string>();
    if (replacingIds.length > 0) {
      const replacedValues = new Set<string>();
      for (const id of replacingIds) {
        const c = existingCreds.find((x) => x.credential_id === id && x.apartment === req.apartment);
        if (c) replacedValues.add(`${c.system}:${c.credential_type}:${c.value}`);
      }
      for (const c of existingCreds) {
        if (
          c.apartment === req.apartment &&
          (c.status === 'active' || c.status === 'approved_to_provision') &&
          replacedValues.has(`${c.system}:${c.credential_type}:${c.value}`)
        ) {
          const revokeRes = await hardware.revokeCredential(c, apt, gateById.get(c.gate_id) ?? null);
          await repo.upsertAccessCredential({
            ...c,
            status: revokeRes.status,
            revoked_at: revokeRes.status === 'revoked' ? nowIso : '',
            notes: `הוחלף בבקשה ${req.request_id}`,
          });
          revokedCredIds.add(c.credential_id);
        }
      }
    }

    // 5. Fan out PalGate parking + Door Intercom credentials across assigned gates & batch append
    const newCredentials: AccessCredential[] = [];
    const parkingGates = resolveGatesForApartment(apt, settings, 'parking');
    const intercomGates = resolveGatesForApartment(apt, settings, 'intercom');

    const isLiveDuplicate = (gateId: string, credentialType: AccessCredential['credential_type'], value: string) =>
      existingCreds.some(
        (c) =>
          !revokedCredIds.has(c.credential_id) &&
          c.apartment === req.apartment &&
          c.gate_id === gateId &&
          c.credential_type === credentialType &&
          c.value === value &&
          (c.status === 'active' || c.status === 'approved_to_provision')
      );

    for (const phoneItem of parkingPayload.phones ?? []) {
      const norm = normalizeIsraeliPhone(phoneItem.value);
      if (!norm) continue;
      for (const gate of parkingGates) {
        if (isLiveDuplicate(gate.gate_id, 'gate_phone', norm)) continue;
        const draft: AccessCredential = {
          credential_id: genId('ACC'),
          apartment: req.apartment,
          resident_id: credentialOwnerId,
          system: 'parking',
          gate_id: gate.gate_id,
          credential_type: 'gate_phone',
          value: norm,
          label: phoneItem.label || req.applicant_name,
          parking_spot: apt?.parking_spots || '',
          status: 'approved_to_provision',
          external_ref: '',
          requested_at: req.created_at || nowIso,
          provisioned_at: '',
          provisioned_by: '',
          revoked_at: '',
          notes: '',
        };
        const prov = await hardware.provisionCredential(draft, apt, gate);
        newCredentials.push({
          ...draft,
          status: prov.status,
          external_ref: prov.externalRef || '',
          provisioned_at: prov.status === 'active' ? nowIso : '',
        });
      }
    }

    for (const plateItem of parkingPayload.plates ?? []) {
      const norm = normalizeLicensePlate(plateItem.value);
      if (!norm) continue;
      for (const gate of parkingGates) {
        if (isLiveDuplicate(gate.gate_id, 'license_plate', norm)) continue;
        const draft: AccessCredential = {
          credential_id: genId('ACC'),
          apartment: req.apartment,
          resident_id: credentialOwnerId,
          system: 'parking',
          gate_id: gate.gate_id,
          credential_type: 'license_plate',
          value: norm,
          label: plateItem.label || req.applicant_name,
          parking_spot: apt?.parking_spots || '',
          status: 'approved_to_provision',
          external_ref: '',
          requested_at: req.created_at || nowIso,
          provisioned_at: '',
          provisioned_by: '',
          revoked_at: '',
          notes: '',
        };
        const prov = await hardware.provisionCredential(draft, apt, gate);
        newCredentials.push({
          ...draft,
          status: prov.status,
          external_ref: prov.externalRef || '',
          provisioned_at: prov.status === 'active' ? nowIso : '',
        });
      }
    }

    // 6. Fan out Door Intercom credentials via AccessHardwareAdapter
    const targetIntercom = intercomGates[0];
    if (targetIntercom) {
      for (const phone of intercomPayload.phones ?? []) {
        const norm = normalizeIsraeliPhone(phone);
        if (!norm) continue;
        if (isLiveDuplicate(targetIntercom.gate_id, 'intercom_phone', norm)) continue;
        const draft: AccessCredential = {
          credential_id: genId('ACC'),
          apartment: req.apartment,
          resident_id: credentialOwnerId,
          system: 'intercom',
          gate_id: targetIntercom.gate_id,
          credential_type: 'intercom_phone',
          value: norm,
          label: intercomPayload.display_name || apt?.intercom_display_name || req.applicant_name,
          parking_spot: '',
          status: 'approved_to_provision',
          external_ref: '',
          requested_at: req.created_at || nowIso,
          provisioned_at: '',
          provisioned_by: '',
          revoked_at: '',
          notes: '',
        };
        const prov = await hardware.provisionCredential(draft, apt, targetIntercom);
        newCredentials.push({
          ...draft,
          status: prov.status,
          external_ref: prov.externalRef || '',
          provisioned_at: prov.status === 'active' ? nowIso : '',
        });
      }
    }

    if (newCredentials.length > 0) {
      if (repo.appendAccessCredentials) {
        await repo.appendAccessCredentials(newCredentials);
      } else {
        for (const cred of newCredentials) {
          await repo.upsertAccessCredential(cred);
        }
      }
    }

    // 7. Commit approval first, then purge proof and only clear proof_file_id if deletion succeeded
    let updatedReq = await repo.upsertRegistrationRequest({
      ...req,
      committee_status: 'approved',
      reviewed_by: admin.resident_id,
      review_note: reviewNote,
      updated_at: nowIso,
    });
    if (req.proof_file_id) {
      const deleted = await purgeProofFile(req.proof_file_id);
      if (deleted) {
        updatedReq = await repo.upsertRegistrationRequest({ ...updatedReq, proof_file_id: '' });
      } else {
        await repo.appendAudit({
          timestamp: nowIso,
          actor_id: admin.resident_id,
          action: 'PROOF_PURGE_FAILED',
          booking_id: req.request_id,
          status: 'warn',
          details: `Will retry purge on next cron run for ${req.proof_file_id}`,
        });
      }
    }

    await repo.appendAudit({
      timestamp: nowIso,
      actor_id: admin.resident_id,
      action: 'REGISTRY_REQUEST_APPROVED',
      booking_id: req.request_id,
      status: 'ok',
      details: `Apt ${req.apartment} ${req.applicant_name}: resident=${credentialOwnerId || 'existing'}, creds=${newCredentials.length}`,
    });

    postLockNotification = {
      type: 'decision',
      request: updatedReq,
      decision: 'approved',
      settings,
      note: reviewNote,
    };
    return { request: updatedReq, resident: savedResident, createdCredentials: newCredentials };
  });

  // Deliver outbound emails AFTER releasing the distributed lock
  if (postLockNotification) {
    const notif = postLockNotification as {
      request: RegistrationRequest;
      decision: 'approved' | 'rejected';
      settings: Awaited<ReturnType<ReturnType<typeof getRepository>['getSettings']>>;
      note: string;
      offboardAlert?: {
        admins: Resident[];
        target: Resident;
        cancelledBookings: number;
        queuedRevocations: number;
      };
    };
    await sendRequestDecisionEmail(notif.request, notif.decision, notif.settings, notif.note).catch(() => {});
    if (notif.offboardAlert) {
      const { admins, target, cancelledBookings, queuedRevocations } = notif.offboardAlert;
      await sendAdminAlertNotification(
        admins,
        `מעבר דירה / סיום שכירות: ${target.full_name} (דירה ${target.apartment})`,
        `בוצע ניתוק ע״י ${admin.full_name}.\nהזמנות מועדון שבוטלו (וקודי Nuki שבוטלו): ${cancelledBookings}\nפריטי PalGate ואינטרקום שהועברו לתור ההסרה: ${queuedRevocations}\nיש להשלים הסרה ב-/admin?tab=provisioning.`,
        notif.settings
      ).catch(() => {});
    }
  }

  return lockResult;
}

export async function markCredentialDone(
  admin: Resident,
  credentialId: string,
  nextStatus: 'active' | 'revoked',
  externalRef = ''
): Promise<{ credential?: AccessCredential; error?: string }> {
  if (admin.role !== 'admin') {
    return { error: 'רק ועד הבית רשאי לעדכן סטטוס גישה.' };
  }
  const repo = getRepository();

  const locked = await withDistributedLock(
    'registry',
    async () => {
      const [allCreds, settings] = await Promise.all([
        repo.listAccessCredentials(undefined, { fresh: true }),
        repo.getSettings(),
      ]);
      const cred = allCreds.find((c) => c.credential_id === credentialId) ?? null;
      if (!cred) return { error: 'רשומת הגישה לא נמצאה.' as const };

      const nowIso = new Date().toISOString();
      const updated: AccessCredential = {
        ...cred,
        status: nextStatus,
        external_ref: externalRef || cred.external_ref,
        provisioned_at: nextStatus === 'active' ? nowIso : cred.provisioned_at,
        provisioned_by: nextStatus === 'active' ? admin.resident_id : cred.provisioned_by,
        revoked_at: nextStatus === 'revoked' ? nowIso : cred.revoked_at,
      };
      await repo.upsertAccessCredential(updated);

      const gateName =
        parseAccessGates(settings.access_gates_json).find((g) => g.gate_id === cred.gate_id)
          ?.name ?? cred.gate_id;

      await repo.appendAudit({
        timestamp: nowIso,
        actor_id: admin.resident_id,
        action: nextStatus === 'active' ? 'CREDENTIAL_PROVISIONED' : 'CREDENTIAL_REVOKED',
        booking_id: cred.credential_id,
        status: 'ok',
        details: `Apt ${cred.apartment} ${gateName} ${cred.value}`,
      });

      const resident = cred.resident_id ? await repo.findResidentById(cred.resident_id) : null;
      return { credential: updated, resident, gateName, settings };
    },
    { ttlMs: 20_000, waitMs: 10_000 }
  );

  if ('error' in locked && locked.error) {
    return { error: locked.error };
  }
  await sendCredentialUpdatedEmail(
    locked.resident,
    locked.credential,
    locked.gateName,
    locked.settings
  );
  return { credential: locked.credential };
}

/**
 * Non-admin owners or residents submit a move-out / end-of-lease request for committee approval.
 * Does NOT mutate resident status, Club Room bookings, or PalGate/intercom credentials until approved by committee.
 */
export async function submitMoveOutRequest(
  actor: Resident,
  residentId: string,
  reason = 'דיווח סיום שכירות / מעבר דירה'
): Promise<{ request?: RegistrationRequest; error?: string }> {
  const repo = getRepository();
  const [target, settings, allResidents] = await Promise.all([
    repo.findResidentById(residentId),
    repo.getSettings(),
    repo.listResidents(),
  ]);

  if (!target) {
    return { error: 'הדייר לא נמצא.' };
  }

  const isApartmentOwner =
    actor.apartment === target.apartment &&
    (actor.occupancy_role === 'owner_resident' || actor.occupancy_role === 'non_resident_owner');
  const isSelf = actor.resident_id === target.resident_id;

  if (actor.role !== 'admin' && !isSelf && !isApartmentOwner) {
    return { error: 'אין הרשאה לדווח על מעבר דירה עבור דייר זה.' };
  }

  // Non-admin owners may only report move-out for tenants/household_members, never co-owners or committee admins
  if (actor.role !== 'admin' && !isSelf) {
    const targetIsAdminOrOwner =
      target.role === 'admin' ||
      target.occupancy_role === 'owner_resident' ||
      target.occupancy_role === 'non_resident_owner';
    if (targetIsAdminOrOwner) {
      return { error: 'בעל דירה רשאי לדווח סיום שכירות רק עבור שוכרים או בני בית.' };
    }
  }

  const nowIso = new Date().toISOString();
  const req: RegistrationRequest = {
    request_id: genId('REQ'),
    request_type: 'move_out',
    apartment: target.apartment,
    applicant_name: target.full_name,
    applicant_email: target.email,
    applicant_phone: target.phone_e164,
    claimed_role: target.occupancy_role ?? 'tenant',
    lease_start: target.lease_start_date || '',
    lease_end: target.lease_end_date || '',
    requested_clubroom: false,
    requested_intercom_json: '',
    requested_parking_json: '',
    replaces_credential_ids: target.resident_id,
    proof_file_id: '',
    proof_type: '',
    owner_approval_status: isApartmentOwner ? 'owner_approved' : 'not_required',
    owner_approved_by: isApartmentOwner ? actor.resident_id : '',
    committee_status: 'pending',
    reviewed_by: '',
    review_note: reason.trim().slice(0, 150),
    created_at: nowIso,
    updated_at: nowIso,
  };

  await repo.upsertRegistrationRequest(req);
  await repo.appendAudit({
    timestamp: nowIso,
    actor_id: actor.resident_id,
    action: 'MOVE_OUT_REQUEST_CREATED',
    booking_id: req.request_id,
    status: 'ok',
    details: `Apt ${target.apartment} ${target.full_name} (target=${target.resident_id}): ${reason}`,
  });

  const admins = allResidents.filter((r) => r.role === 'admin' && r.status === 'active');
  await notifyAdminsNewRegistryRequest(admins, req, settings);

  return { request: req };
}

/** Internal unlocked offboarding helper so reviewRegistrationRequest doesn't deadlock on 'registry'. */
async function offboardResidentUnlocked(
  actor: Resident,
  residentId: string,
  reason = 'סיום שכירות / מעבר דירה',
  preloaded?: {
    existingResidents?: Resident[];
    settings?: Awaited<ReturnType<ReturnType<typeof getRepository>['getSettings']>>;
  }
): Promise<{
  resident?: Resident;
  cancelledBookings: number;
  queuedRevocations: number;
  admins?: Resident[];
  target?: Resident;
  settings?: Awaited<ReturnType<ReturnType<typeof getRepository>['getSettings']>>;
  error?: string;
}> {
  if (actor.role !== 'admin') {
    return {
      cancelledBookings: 0,
      queuedRevocations: 0,
      error: 'רק ועד הבית רשאי לאשר ולבצע ניתוק דייר.',
    };
  }

  const repo = getRepository();
  const allResidents =
    preloaded?.existingResidents ?? (await repo.listResidents({ fresh: true }));
  const settings = preloaded?.settings ?? (await repo.getSettings());
  const target = allResidents.find((r) => r.resident_id === residentId) ?? null;

  if (!target) {
    return { cancelledBookings: 0, queuedRevocations: 0, error: 'הדייר לא נמצא.' };
  }

  if (actor.resident_id === target.resident_id) {
    return {
      cancelledBookings: 0,
      queuedRevocations: 0,
      error: 'חבר ועד לא יכול להשבית את עצמו.',
    };
  }

  const nowIso = new Date().toISOString();
  const updatedResident = await repo.upsertResident({
    ...target,
    status: 'moved_out',
    clubroom_enabled: false,
    notes: [target.notes, reason].filter(Boolean).join(' · ').slice(0, 200),
    updated_at: nowIso,
  });

  // Cancel upcoming Club Room bookings & revoke Nuki door PINs immediately.
  const cancelledBookings = await suspendResidentAccess(actor, target.resident_id, {
    skipCredentials: true,
    reason,
  });

  // Queue every active / approved PalGate + Door Intercom credential via AccessHardwareAdapter
  const queuedRevocations = await revokeResidentAccessCredentials(
    actor,
    target.resident_id,
    reason
  );

  await repo.appendAudit({
    timestamp: nowIso,
    actor_id: actor.resident_id,
    action: 'RESIDENT_OFFBOARDED',
    booking_id: target.resident_id,
    status: 'ok',
    details: `Apt ${target.apartment} ${target.full_name}: cancelledBookings=${cancelledBookings}, queuedRevocations=${queuedRevocations}`,
  });

  return {
    resident: updatedResident,
    cancelledBookings,
    queuedRevocations,
    admins: allResidents.filter((r) => r.role === 'admin' && r.status === 'active'),
    target,
    settings,
  };
}

/**
 * Atomic offboarding cascade executed ONLY by the committee (admin):
 * 1. Marks Resident status = 'moved_out' (instant session revocation).
 * 2. Cancels future Club Room bookings & immediately revokes Nuki PINs.
 * 3. Queues every active/pending AccessCredential across all PalGate gates & Door Intercom for revocation.
 */
export async function offboardResident(
  actor: Resident,
  residentId: string,
  reason = 'סיום שכירות / מעבר דירה'
): Promise<{
  resident?: Resident;
  cancelledBookings: number;
  queuedRevocations: number;
  error?: string;
}> {
  if (actor.role !== 'admin') {
    return {
      cancelledBookings: 0,
      queuedRevocations: 0,
      error: 'רק ועד הבית רשאי לאשר ולבצע ניתוק דייר.',
    };
  }

  const res = await withDistributedLock('registry', () =>
    offboardResidentUnlocked(actor, residentId, reason)
  );

  if (!res.error && res.admins && res.target && res.settings) {
    await sendAdminAlertNotification(
      res.admins,
      `מעבר דירה / סיום שכירות: ${res.target.full_name} (דירה ${res.target.apartment})`,
      `בוצע ניתוק ע״י ${actor.full_name}.\nהזמנות מועדון שבוטלו (וקודי Nuki שבוטלו): ${res.cancelledBookings}\nפריטי PalGate ואינטרקום שהועברו לתור ההסרה: ${res.queuedRevocations}\nיש להשלים הסרה ב-/admin?tab=provisioning.`,
      res.settings
    ).catch(() => {});
  }

  return {
    resident: res.resident,
    cancelledBookings: res.cancelledBookings,
    queuedRevocations: res.queuedRevocations,
    error: res.error,
  };
}

export interface RegistryCronSummary {
  leaseWarningsSent: number;
  proofsPurged: number;
}

/**
 * Runs inside `/api/cron/sync`:
 * 1. Sends lease-expiry reminders (`lease_expiry_warning_days` before `lease_end_date`) once per tenant.
 * 2. Purges any stale uploaded proof files older than `proof_retention_days`.
 */
export async function runRegistryLifecycleSync(now = new Date()): Promise<RegistryCronSummary> {
  const repo = getRepository();
  const store = getRateLimitStore();
  const [settings, residents, requests, auditLogs] = await Promise.all([
    repo.getSettings(),
    repo.listResidents({ fresh: true }),
    repo.listRegistrationRequests({ fresh: true }),
    repo.listAuditLogs(2000),
  ]);

  const summary: RegistryCronSummary = { leaseWarningsSent: 0, proofsPurged: 0 };
  const warnDays = Math.max(1, settings.lease_expiry_warning_days || 30);
  const warnWindowMs = warnDays * 24 * 60 * 60 * 1000;
  const dedupeTtlMs = (warnDays + 15) * 24 * 60 * 60 * 1000;

  const alreadyWarned = new Set(
    auditLogs
      .filter((a) => a.action === 'LEASE_EXPIRY_WARNING_SENT')
      .map((a) => `${a.booking_id}:${a.details}`)
  );

  for (const res of residents) {
    try {
      if (res.status !== 'active' || res.occupancy_role !== 'tenant' || !res.lease_end_date) {
        continue;
      }
      const endMs = new Date(`${res.lease_end_date}T00:00:00Z`).getTime();
      if (!Number.isFinite(endMs)) continue;
      const diffMs = endMs - now.getTime();
      if (diffMs >= 0 && diffMs <= warnWindowMs) {
        const dedupeKey = `${res.resident_id}:${res.lease_end_date}`;
        const storeKey = `lease:warn:${hashKey(dedupeKey)}`;
        if (alreadyWarned.has(dedupeKey) || (await store.get(storeKey))) continue;
        const owners = residents.filter(
          (o) =>
            o.apartment === res.apartment &&
            o.status === 'active' &&
            (o.occupancy_role === 'owner_resident' || o.occupancy_role === 'non_resident_owner')
        );
        const sent = await sendLeaseExpiryWarningEmail(res, owners, settings);
        if (!sent) continue;
        await store.set(storeKey, '1', dedupeTtlMs);
        await repo.appendAudit({
          timestamp: now.toISOString(),
          actor_id: 'CRON',
          action: 'LEASE_EXPIRY_WARNING_SENT',
          booking_id: res.resident_id,
          status: 'ok',
          details: res.lease_end_date,
        });
        summary.leaseWarningsSent++;
      }
    } catch {
      // Isolate per-tenant failures so remaining tenants & proof purges continue
    }
  }

  // Purge stale proof files older than proof_retention_days (only clearing proof_file_id when delete succeeds)
  const retentionMs = Math.max(1, settings.proof_retention_days || 7) * 24 * 60 * 60 * 1000;
  for (const req of requests) {
    try {
      if (!req.proof_file_id) continue;
      const createdMs = new Date(req.created_at).getTime();
      if (
        req.committee_status !== 'pending' ||
        (Number.isFinite(createdMs) && now.getTime() - createdMs >= retentionMs)
      ) {
        const deleted = await purgeProofFile(req.proof_file_id);
        if (!deleted) continue;
        await repo.upsertRegistrationRequest({ ...req, proof_file_id: '' });
        summary.proofsPurged++;
      }
    } catch {
      // Isolate per-request failures
    }
  }

  return summary;
}
