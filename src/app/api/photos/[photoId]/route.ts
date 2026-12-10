import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isErrorResponse, requireAdmin, requireResident } from '@/lib/auth/guards';
import { UPLOADED_MEDIA_HEADERS, isAllowedImageMime } from '@/lib/security/file-types';
import { getRepository } from '@/lib/sheets/repository';
import { getPhotoStorage } from '@/lib/storage/adapter';

const reviewSchema = z.object({
  admin_review_status: z.enum(['pending', 'ok', 'issue_flagged']),
});

/**
 * Authenticated in-app photo stream.
 * Residents see their own booking photos and committee admins see all photos
 * directly inside the web app without ever touching Google Drive.
 */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ photoId: string }> }
) {
  const auth = await requireResident();
  if (isErrorResponse(auth)) return auth;

  const { photoId } = await context.params;
  const repo = getRepository();
  const photo = await repo.findPhotoById(photoId);
  if (!photo) return NextResponse.json({ error: 'Photo not found' }, { status: 404 });

  const booking = await repo.findBookingById(photo.booking_id);
  if (!booking) return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  if (!auth.isAdmin && booking.resident_id !== auth.resident.resident_id) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const file = await getPhotoStorage().readPhoto(photo.storage_file_id);
  if (!file) return NextResponse.json({ error: 'Stored file missing' }, { status: 404 });

  // Only known raster image types are rendered inline; anything else (e.g. a legacy SVG upload)
  // is forced to download so it can never execute script on the app origin (SEC-04).
  const safeInline = isAllowedImageMime(file.mimeType);
  return new NextResponse(new Uint8Array(file.buffer), {
    status: 200,
    headers: {
      ...UPLOADED_MEDIA_HEADERS,
      'Content-Type': safeInline ? file.mimeType : 'application/octet-stream',
      'Content-Disposition': safeInline ? 'inline' : `attachment; filename="${photo.photo_id}.bin"`,
      'Cache-Control': 'private, max-age=3600',
    },
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ photoId: string }> }
) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const { photoId } = await context.params;
  const json = await req.json();
  const parsed = reviewSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid review status' }, { status: 400 });
  }

  const repo = getRepository();
  const updated = await repo.updatePhotoReview(photoId, parsed.data.admin_review_status);
  return NextResponse.json({ ok: true, photo: updated });
}
