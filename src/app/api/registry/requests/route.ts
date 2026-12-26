import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAuthContext, resolveApartmentMembership } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { getPhotoStorage } from '@/lib/storage/adapter';
import { detectImageMime, isPdfBuffer } from '@/lib/security/file-types';
import { consume, getClientIp, hashKey } from '@/lib/security/rate-limit';
import {
  consumeRegistrationToken,
  submitRegistrationRequest,
} from '@/lib/registry/service';

const MAX_PROOF_BYTES = 5 * 1024 * 1024;

const payloadSchema = z.object({
  registrationToken: z.string().optional(),
  request_type: z.enum(['new_owner', 'new_tenant', 'household_member']).default('new_owner'),
  apartment: z.string().trim().min(1).max(20),
  applicant_name: z.string().trim().min(2).max(80),
  applicant_email: z.string().trim().email(),
  applicant_phone: z.string().trim().min(7).max(25),
  claimed_role: z.enum(['owner_resident', 'non_resident_owner', 'tenant', 'household_member']),
  lease_start: z.string().max(20).optional().default(''),
  lease_end: z.string().max(20).optional().default(''),
  requested_clubroom: z.boolean().default(true),
  intercom: z
    .object({
      display_name: z.string().max(60).optional(),
      phones: z.array(z.string().max(25)).max(4).optional(),
    })
    .optional(),
  parking: z
    .object({
      phones: z
        .array(z.object({ value: z.string().max(25), label: z.string().max(60).optional() }))
        .max(6)
        .optional(),
      plates: z
        .array(z.object({ value: z.string().max(20), label: z.string().max(60).optional() }))
        .max(6)
        .optional(),
    })
    .optional(),
  proof_type: z.string().max(40).optional().default(''),
});

export async function POST(req: NextRequest) {
  const ip = getClientIp(req.headers);
  const rl = await consume(`reg:submit:${hashKey(ip)}`, { limit: 10, windowMs: 24 * 60 * 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'נשלחו יותר מדי בקשות היום. נסו שוב מחר או פנו לוועד הבית.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSeconds) } }
    );
  }

  let rawPayload: unknown = null;
  let proofFile: File | null = null;

  const contentType = req.headers.get('content-type') || '';
  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData();
    const payloadStr = form.get('payload');
    if (typeof payloadStr === 'string') {
      try {
        rawPayload = JSON.parse(payloadStr);
      } catch {
        return NextResponse.json({ error: 'Invalid payload JSON' }, { status: 400 });
      }
    }
    const maybeFile = form.get('proof');
    if (maybeFile instanceof File && maybeFile.size > 0) {
      proofFile = maybeFile;
    }
  } else {
    rawPayload = await req.json().catch(() => null);
  }

  const parsed = payloadSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'נתוני הטופס אינם תקינים' },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const auth = await getAuthContext();
  const linkedMembership = auth ? await resolveApartmentMembership(auth, data.apartment) : null;
  const isOwnerInitiating =
    Boolean(linkedMembership) &&
    (Boolean(auth?.isAdmin) ||
      linkedMembership!.occupancy_role === 'owner_resident' ||
      linkedMembership!.occupancy_role === 'non_resident_owner');

  // Validate apartment existence and mandatory proof policy BEFORE uploading proof to Drive or consuming OTP token
  const repo = getRepository();
  const [settings, apt] = await Promise.all([
    repo.getSettings(),
    repo.findApartmentById(data.apartment),
  ]);
  if (!apt) {
    return NextResponse.json(
      { error: 'מספר הדירה שנבחר לא נמצא ברשימת דירות הבניין.' },
      { status: 400 }
    );
  }
  if (!isOwnerInitiating) {
    const isOwnerClaim =
      data.claimed_role === 'owner_resident' || data.claimed_role === 'non_resident_owner';
    if (isOwnerClaim && settings.require_proof_for_owner && !proofFile) {
      return NextResponse.json(
        { error: 'בהתאם למדיניות הבניין יש לצרף אסמכתת בעלות (מושחרת) לפני שליחת הבקשה.' },
        { status: 400 }
      );
    }
    if (data.claimed_role === 'tenant' && settings.require_proof_for_tenant && !proofFile) {
      return NextResponse.json(
        { error: 'בהתאם למדיניות הבניין יש לצרף חוזה שכירות (מושחר) לפני שליחת הבקשה.' },
        { status: 400 }
      );
    }
  }

  if (!isOwnerInitiating) {
    if (!data.registrationToken) {
      return NextResponse.json({ error: 'נדרש אימות אימייל לפני שליחת הבקשה.' }, { status: 401 });
    }
    const consumed = await consumeRegistrationToken(data.registrationToken, data.applicant_email);
    if (!consumed.valid) {
      return NextResponse.json({ error: consumed.error }, { status: 401 });
    }
  }

  // Validate & store optional redacted proof file (magic-byte check: JPEG/PNG/WebP/PDF only)
  let proofFileId = '';
  if (proofFile) {
    if (proofFile.size > MAX_PROOF_BYTES) {
      return NextResponse.json({ error: 'גודל קובץ האסמכתא חורג מ-5MB.' }, { status: 413 });
    }
    const buf = Buffer.from(await proofFile.arrayBuffer());
    const imageMime = detectImageMime(buf);
    const pdf = isPdfBuffer(buf);
    if (!imageMime && !pdf) {
      return NextResponse.json(
        { error: 'ניתן לצרף רק תמונות JPEG/PNG/WebP או קובץ PDF תקין.' },
        { status: 400 }
      );
    }
    const mime = pdf ? 'application/pdf' : imageMime!;
    const ext = pdf ? 'pdf' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const stored = await getPhotoStorage().savePhoto({
      bookingId: 'REGISTRY_PROOF',
      apartment: apt.apartment_id,
      monthFolder: 'RegistryProofs',
      fileName: `proof_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`,
      mimeType: mime,
      buffer: buf,
    });
    proofFileId = stored.storageFileId;
  }

  try {
    const result = await submitRegistrationRequest({
      request_type: data.request_type,
      apartment: apt.apartment_id,
      applicant_name: data.applicant_name,
      applicant_email: data.applicant_email,
      applicant_phone: data.applicant_phone,
      claimed_role: data.claimed_role,
      lease_start: data.lease_start,
      lease_end: data.lease_end,
      requested_clubroom: data.requested_clubroom,
      intercom: data.intercom,
      parking: data.parking,
      proof_file_id: proofFileId,
      proof_type: data.proof_type || (proofFileId ? 'document' : ''),
      initiatedByOwner: isOwnerInitiating ? linkedMembership! : undefined,
    });

    if (result.error || !result.request) {
      if (proofFileId) {
        await getPhotoStorage().deletePhoto(proofFileId).catch(() => {});
      }
      return NextResponse.json({ error: result.error || 'שליחת הבקשה נכשלה' }, { status: 400 });
    }

    return NextResponse.json({ ok: true, request: result.request }, { status: 201 });
  } catch (err) {
    if (proofFileId) {
      await getPhotoStorage().deletePhoto(proofFileId).catch(() => {});
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'שליחת הבקשה נכשלה' },
      { status: 500 }
    );
  }
}
