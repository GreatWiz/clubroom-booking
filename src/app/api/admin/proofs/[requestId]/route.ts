import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { getPhotoStorage } from '@/lib/storage/adapter';
import { detectImageMime, isPdfBuffer, UPLOADED_MEDIA_HEADERS } from '@/lib/security/file-types';

/** Admin-only stream for uploaded redacted registration proofs (nosniff + sandbox CSP). */
export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ requestId: string }> }
) {
  const auth = await requireAdmin();
  if (isErrorResponse(auth)) return auth;

  const { requestId } = await context.params;
  const reqRecord = await getRepository().findRegistrationRequestById(requestId);
  if (!reqRecord || !reqRecord.proof_file_id) {
    return NextResponse.json({ error: 'קובץ אסמכתא לא נמצא (או שכבר נמחק לאחר הטיפול).' }, { status: 404 });
  }

  const file = await getPhotoStorage().readPhoto(reqRecord.proof_file_id);
  if (!file) {
    return NextResponse.json({ error: 'קובץ אסמכתא לא נמצא באחסון.' }, { status: 404 });
  }

  const safeMime = isPdfBuffer(file.buffer)
    ? 'application/pdf'
    : detectImageMime(file.buffer);
  const headers: Record<string, string> = {
    'Content-Type': safeMime ?? 'application/octet-stream',
    'Cache-Control': 'private, no-store',
    ...UPLOADED_MEDIA_HEADERS,
  };
  if (!safeMime) {
    headers['Content-Disposition'] = 'attachment; filename="proof.bin"';
  }

  return new NextResponse(new Uint8Array(file.buffer), {
    status: 200,
    headers,
  });
}
