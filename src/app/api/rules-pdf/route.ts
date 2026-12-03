import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getRepository } from '@/lib/sheets/repository';
import { getPhotoStorage } from '@/lib/storage/adapter';

const MAX_PDF_BYTES = 5 * 1024 * 1024; // 5 MB

export async function GET() {
  const repo = getRepository();
  const settings = await repo.getSettings();

  if (!settings.rules_pdf_enabled) {
    return NextResponse.json({ error: 'Rules PDF is disabled.' }, { status: 404 });
  }

  if (settings.rules_pdf_file_id) {
    const stored = await getPhotoStorage().readPhoto(settings.rules_pdf_file_id);
    if (stored) {
      return new NextResponse(new Uint8Array(stored.buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="clubroom-rules.pdf"',
          'Cache-Control': 'private, max-age=300',
        },
      });
    }
  }

  // Fallback to bundled sample Hebrew Rules PDF
  const samplePath = path.join(process.cwd(), 'public', 'sample-rules.pdf');
  if (fs.existsSync(samplePath)) {
    const buf = fs.readFileSync(samplePath);
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="clubroom-rules.pdf"',
        'Cache-Control': 'public, max-age=300',
      },
    });
  }

  return NextResponse.json({ error: 'No rules PDF configured.' }, { status: 404 });
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'נדרשת הרשאת ועד הבית.' }, { status: 403 });
  }

  try {
    const formData = await req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'לא נבחר קובץ PDF.' }, { status: 400 });
    }
    const isPdf =
      file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      return NextResponse.json({ error: 'יש להעלות קובץ PDF בלבד.' }, { status: 400 });
    }
    if (file.size > MAX_PDF_BYTES) {
      return NextResponse.json({ error: 'גודל הקובץ חורג מ-5MB.' }, { status: 413 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const stored = await getPhotoStorage().savePhoto({
      bookingId: 'RULES',
      apartment: 'ADMIN',
      monthFolder: 'rules',
      fileName: `clubroom-rules-${Date.now()}.pdf`,
      mimeType: 'application/pdf',
      buffer,
    });

    const repo = getRepository();
    const updated = await repo.updateSettings({
      rules_pdf_enabled: true,
      rules_pdf_file_id: stored.storageFileId,
      rules_pdf_filename: file.name || 'תקנון-מועדון-הדיירים.pdf',
    });

    await repo.appendAudit({
      timestamp: new Date().toISOString(),
      actor_id: session.resident_id,
      action: 'RULES_PDF_UPLOADED',
      booking_id: '',
      status: 'ok',
      details: `${file.name} (${Math.round(file.size / 1024)} KB)`,
    });

    return NextResponse.json({ ok: true, settings: updated });
  } catch (err) {
    console.error('[POST /api/rules-pdf]', err);
    return NextResponse.json({ error: 'העלאת קובץ ה-PDF נכשלה.' }, { status: 500 });
  }
}

export async function DELETE() {
  const session = await getSessionFromRequest();
  if (!session || session.role !== 'admin') {
    return NextResponse.json({ error: 'נדרשת הרשאת ועד הבית.' }, { status: 403 });
  }

  const repo = getRepository();
  const updated = await repo.updateSettings({
    rules_pdf_enabled: false,
    rules_pdf_file_id: '',
  });
  return NextResponse.json({ ok: true, settings: updated });
}
