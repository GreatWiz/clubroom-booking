import { expect, type Page } from '@playwright/test';

/**
 * Signs in via the real passwordless OTP UI flow using the demo-mode code banner.
 */
export async function loginViaOtp(page: Page, identifier: string): Promise<void> {
  await page.goto('/login');
  await expect(page.locator('#identifier-input')).toBeVisible();
  await page.fill('#identifier-input', identifier);
  await page.locator('button[type="submit"]').click();

  await expect(page.locator('#otp-input')).toBeVisible();
  // Demo mode renders an auto-fill button right next to the 6-digit OTP
  await page.getByRole('button', { name: 'מלא אוטומטית' }).click();
  await expect(page.locator('#otp-input')).toHaveValue(/^\d{6}$/);
  await page.locator('button[type="submit"]').click();

  await page.waitForURL((url) => url.pathname === '/');
  await expect(page.locator('#open-booking-btn')).toBeVisible();
}

export async function logout(page: Page): Promise<void> {
  await page.request.post('/api/auth/logout');
}

/**
 * Returns a valid 1x1 green PNG image buffer suitable for canvas compression and image upload tests.
 */
export function makeTestPngBuffer(): Buffer {
  // Minimal valid 1x1 RGBA PNG
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
}

/**
 * Returns a minimal valid PDF buffer containing a unique text marker so tests can verify
 * that /api/rules-pdf serves the newly uploaded PDF bytes.
 */
export function makeTestPdfBuffer(marker = 'CLUBROOM-E2E-RULES'): Buffer {
  const pdf = [
    '%PDF-1.4',
    `% ${marker}`,
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
    'xref',
    '0 4',
    '0000000000 65535 f ',
    '0000000035 00000 n ',
    '0000000084 00000 n ',
    '0000000141 00000 n ',
    'trailer << /Size 4 /Root 1 0 R >>',
    'startxref',
    '210',
    '%%EOF',
  ].join('\n');
  return Buffer.from(pdf, 'utf8');
}
