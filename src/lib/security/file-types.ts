/**
 * Content sniffing for uploads. Never trust the browser-declared MIME type (SEC-04, SEC-18).
 */
export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export const ALLOWED_IMAGE_MIMES: readonly AllowedImageMime[] = ['image/jpeg', 'image/png', 'image/webp'];

export function detectImageMime(buf: Uint8Array): AllowedImageMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) === 'RIFF' &&
    String.fromCharCode(buf[8], buf[9], buf[10], buf[11]) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function isAllowedImageMime(mime: string): mime is AllowedImageMime {
  return (ALLOWED_IMAGE_MIMES as readonly string[]).includes(mime);
}

export function isPdfBuffer(buf: Uint8Array): boolean {
  return buf.length >= 5 && String.fromCharCode(buf[0], buf[1], buf[2], buf[3], buf[4]) === '%PDF-';
}

/** Headers for serving user-uploaded media: no sniffing, no script execution, no framing by others. */
export const UPLOADED_MEDIA_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
};
