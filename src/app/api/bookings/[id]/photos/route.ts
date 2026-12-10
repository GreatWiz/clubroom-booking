import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireResident } from '@/lib/auth/guards';
import { detectImageMime } from '@/lib/security/file-types';
import { LIMITS, consume } from '@/lib/security/rate-limit';
import { serverText } from '@/lib/i18n/server-texts';
import { getRepository } from '@/lib/sheets/repository';
import { saveWizardPhoto } from '@/lib/bookings/service';
import { getCheckpointsForStage } from '@/lib/bookings/rules';
import type { PhotoStage } from '@/lib/types';

const MAX_FILE_BYTES = 4 * 1024 * 1024; // 4 MB safety ceiling (client compresses to ~250KB)

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireResident();
  if (isErrorResponse(auth)) return auth;

  const { id } = await context.params;
  const rawStage = req.nextUrl.searchParams.get('stage') || 'before';
  const stageParam = (['booking', 'before', 'after'].includes(rawStage) ? rawStage : 'before') as PhotoStage;
  const repo = getRepository();
  const booking = await repo.findBookingById(id);
  if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  if (!auth.isAdmin && booking.resident_id !== auth.resident.resident_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const [checkpoints, photos] = await Promise.all([
    repo.listCheckpoints(),
    repo.listPhotos(booking.booking_id),
  ]);

  const stageCheckpoints = getCheckpointsForStage(checkpoints, stageParam);
  return NextResponse.json({
    booking,
    stage: stageParam,
    checkpoints: stageCheckpoints,
    photos,
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireResident();
  if (isErrorResponse(auth)) return auth;
  const actor = auth.resident;

  const { id } = await context.params;

  if (!auth.isAdmin) {
    for (const [suffix, rule] of [
      ['h', LIMITS.photoUploadHour],
      ['d', LIMITS.photoUploadDay],
    ] as const) {
      const r = await consume(`photo:${suffix}:${actor.resident_id}`, rule);
      if (!r.allowed) {
        return NextResponse.json(
          { error: await serverText('errors.tooManyUploads') },
          { status: 429, headers: { 'Retry-After': String(r.retryAfterSeconds) } }
        );
      }
    }
  }

  try {
    const formData = await req.formData();
    const file = formData.get('file');
    const checkpointId = String(formData.get('checkpoint_id') || '');
    const stage = String(formData.get('stage') || 'before') as PhotoStage;
    const residentNote = String(formData.get('resident_note') || '');

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'No image file uploaded.' }, { status: 400 });
    }
    if (!['booking', 'before', 'after'].includes(stage)) {
      return NextResponse.json({ error: 'Invalid photo stage.' }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        { error: await serverText('errors.imageTooLarge') },
        { status: 413 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    // Trust the bytes, not the declared type: blocks SVG/HTML "photos" (stored XSS, SEC-04).
    const detectedMime = detectImageMime(buffer);
    if (!detectedMime) {
      return NextResponse.json({ error: await serverText('errors.invalidImage') }, { status: 400 });
    }
    const result = await saveWizardPhoto({
      actor,
      bookingId: id,
      checkpointId,
      stage,
      residentNote,
      buffer,
      mimeType: detectedMime,
    });

    return NextResponse.json({
      ok: true,
      photo: result.photo,
      photoUrl: `/api/photos/${result.photo.photo_id}`,
      booking: result.booking,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Photo upload failed';
    const status = msg === 'Forbidden' ? 403 : msg === 'Booking not found' ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}
