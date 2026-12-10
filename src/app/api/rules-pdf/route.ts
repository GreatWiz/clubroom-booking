import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { isErrorResponse, requireAdmin } from '@/lib/auth/guards';
import { getRepository } from '@/lib/sheets/repository';
import { getPhotoStorage } from '@/lib/storage/adapter';
import { isPdfBuffer } from '@/lib/security/file-types';
import { LIMITS, consume, getClientIp, hashKey } from '@/lib/security/rate-limit';
import { serverText } from '@/lib/i18n/server-texts';

const MAX_PDF_BYTES = 5 * 1024 * 1024; // 5 MB

// Per-instance cache of the current rules PDF (keyed by Drive file id) so anonymous traffic
// doesn't trigger 2 Drive API calls + up to 5 MB download per request (SEC-11).
let pdfCache: { fileId: string; buffer: Buffer } | null = null;

const PDF_HEADERS: Record<string, string> = {
  'Content-Type': 'application/pdf',
  'Content-Disposition': 'inline; filename="clubroom-rules.pdf"',
  'X-Content-Type-Options': 'nosniff',
};

export async function GET(req: NextRequest) {
  const ip = getClientIp(req.headers);
  const limited = await consume(`rulespdf:ip:${hashKey(ip)}`, LIMITS.rulesPdfIpMinute);
  if (!limited.allowed) {
    return NextResponse.json(
      { error: await serverText('errors.rateLimited') },
      { status: 429, headers: { 'Retry-After': String(limited.retryAfterSeconds) } }
    );
  }

  const repo = getRepository();
  const settings = await repo.getSettings();

  if (!settings.rules_pdf_enabled) {
    return NextResponse.json({ error: 'Rules PDF is disabled.' }, { status: 404 });
  }

  if (settings.rules_pdf_file_id) {
    const etag = `"${settings.rules_pdf_file_id}"`;
    if (req.headers.get('if-none-match') === etag) {
      return new NextResponse(null, { status: 304, headers: { ETag: etag } });
    }
    let buffer = pdfCache?.fileId === settings.rules_pdf_file_id ? pdfCache.buffer : null;
    if (!buffer) {
      const stored = await getPhotoStorage().readPhoto(settings.rules_pdf_file_id);
      if (stored) {
        buffer = stored.buffer;
        pdfCache = { fileId: settings.rules_pdf_file_id, buffer };
      }
    }
    if (buffer) {
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          ...PDF_HEADERS,
          ETag: etag,
          // Public content: let browsers and the CDN absorb repeat downloads.
          'Cache-Control': 'public, max-age=300, s-maxage=600',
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
        ...PDF_HEADERS,
        'Cache-Control': 'public, max-age=300',
      },
    });
  }

  return NextResponse.json({ error: 'No rules PDF configured.' }, { status: 404 });
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin('נדרשת הרשאת ועד הבית.');
  if (isErrorResponse(auth)) return auth;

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
      return NextResponse.json({ error: await serverText('errors.pdfTooLarge') }, { status: 413 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!isPdfBuffer(buffer)) {
      return NextResponse.json({ error: await serverText('errors.invalidPdf') }, { status: 400 });
    }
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
      actor_id: auth.resident.resident_id,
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
  const auth = await requireAdmin('נדרשת הרשאת ועד הבית.');
  if (isErrorResponse(auth)) return auth;

  const repo = getRepository();
  const updated = await repo.updateSettings({
    rules_pdf_enabled: false,
    rules_pdf_file_id: '',
  });
  return NextResponse.json({ ok: true, settings: updated });
}
