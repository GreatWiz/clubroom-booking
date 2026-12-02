import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { saveWizardPhoto } from '@/lib/bookings/service';
import { getCheckpointsForStage } from '@/lib/bookings/rules';
import type { PhotoStage } from '@/lib/types';

const MAX_FILE_BYTES = 4 * 1024 * 1024; // 4 MB safety ceiling (client compresses to ~250KB)

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await context.params;
  const stageParam = (req.nextUrl.searchParams.get('stage') || 'before') as PhotoStage;
  const repo = getRepository();
  const booking = await repo.findBookingById(id);
  if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  if (session.role !== 'admin' && booking.resident_id !== session.resident_id) {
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
  const session = await getSessionFromRequest();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await context.params;
  const repo = getRepository();
  const actor = await repo.findResidentById(session.resident_id);
  if (!actor || actor.status !== 'active') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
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
    if (!file.type.startsWith('image/')) {
      return NextResponse.json({ error: 'Only image uploads are allowed.' }, { status: 400 });
    }
    if (file.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        { error: 'Image is too large (max 4MB after compression).' },
        { status: 413 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await saveWizardPhoto({
      actor,
      bookingId: id,
      checkpointId,
      stage,
      residentNote,
      buffer,
      mimeType: file.type || 'image/jpeg',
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
