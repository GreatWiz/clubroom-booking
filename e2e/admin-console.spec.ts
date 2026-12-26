import { test, expect } from '@playwright/test';
import { loginViaOtp, logout, makeTestPdfBuffer } from './helpers';

test.describe('Committee Console (Rules PDF Upload, Live Editable Texts & Duration Settings)', () => {
  test.afterEach(async ({ page }) => {
    await logout(page);
  });

  test('uploads custom Rules PDF, edits UI copy live and resets it, and persists building settings', async ({
    page,
  }) => {
    await loginViaOtp(page, 'admin@oakwood.house');
    await page.goto('/admin');

    // Lock health strip renders
    await expect(page.getByText('ניהול ועד הבית')).toBeVisible();
    await expect(page.getByText('קודים פעילים')).toBeVisible();

    // --- 1. Rules PDF Upload, Verify HTTP Bytes, Remove & Re-upload ---
    await page.getByRole('button', { name: 'תקנון PDF ונקודות צילום' }).click();
    const marker = `E2E-CUSTOM-RULES-${Date.now()}`;
    const pdfInput = page.locator('input[type="file"][accept*="pdf"]');
    await pdfInput.setInputFiles({
      name: 'תקנון-חדש-בדיקה.pdf',
      mimeType: 'application/pdf',
      buffer: makeTestPdfBuffer(marker),
    });

    await expect(page.getByText('תקנון-חדש-בדיקה.pdf', { exact: true })).toBeVisible();
    const uploadedRes = await page.request.get('/api/rules-pdf');
    expect(uploadedRes.status()).toBe(200);
    expect(uploadedRes.headers()['content-type']).toContain('application/pdf');
    expect((await uploadedRes.body()).toString('utf8')).toContain(marker);

    // Remove PDF -> verify fallback warning
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'הסר PDF' }).click();
    await expect(page.getByText(/לא מוגדר קובץ PDF פעיל כרגע/)).toBeVisible();

    // Re-upload so PDF remains enabled
    await pdfInput.setInputFiles({
      name: 'תקנון-מועדון-מעודכן.pdf',
      mimeType: 'application/pdf',
      buffer: makeTestPdfBuffer('RESTORED-RULES'),
    });
    await expect(page.getByText('תקנון-מועדון-מעודכן.pdf', { exact: true })).toBeVisible();

    // --- 2. Live Externalized Texts Editor ---
    await page.getByRole('button', { name: 'טקסטים' }).click();
    await page.getByPlaceholder('חיפוש טקסט או מפתח...').fill('home.title');

    const titleField = page
      .locator('.field', { hasText: 'home.title' })
      .locator('input');
    await expect(titleField).toBeVisible();
    await titleField.fill('מועדון הדיירים — כותרת מותאמת אישית');
    await page.getByRole('button', { name: 'שמור טקסטים' }).click();
    await expect(page.getByText('כל הטקסטים עודכנו ונשמרו בהצלחה!')).toBeVisible();

    // Navigate to Club Room calendar and verify the live text override renders immediately
    await page.goto('/clubroom');
    await expect(
      page.getByRole('heading', { name: 'מועדון הדיירים — כותרת מותאמת אישית' })
    ).toBeVisible();

    // Return to Admin -> Reset texts back to defaults
    await page.goto('/admin');
    await page.getByRole('button', { name: 'טקסטים' }).click();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'איפוס לברירת מחדל' }).click();
    await expect(page.getByText('הטקסטים אופסו לברירת המחדל.')).toBeVisible();

    // --- 3. Usage Stats & Abuse Monitoring Tab ---
    await page.getByRole('button', { name: /סטטיסטיקה ובקרה/ }).click();
    await expect(page.getByText('סטטיסטיקות שימוש וניטור חריגות')).toBeVisible();
    await expect(page.locator('.stats-table')).toContainText('דירה 4ב');
    await expect(page.locator('.stats-table')).toContainText('דירה 7ג');
    await page.getByRole('button', { name: '90 ימים' }).click();
    await page.getByRole('button', { name: 'כל הזמן' }).click();
    await expect(page.getByText('יומן פעילות אחרונה (Audit Log)')).toBeVisible();

    // --- 4. Settings Tab (2h–24h Duration, 1 Active / 2-Day Window & Persistence) ---
    await page.getByRole('button', { name: 'הגדרות ודיירים' }).click();
    const minHoursInput = page
      .locator('.field', { hasText: 'משך הזמנה מינימלי (שעות)' })
      .locator('input');
    const maxHoursInput = page
      .locator('.field', { hasText: 'משך הזמנה מקסימלי (שעות)' })
      .locator('input');
    const activeLimitInput = page
      .locator('.field', { hasText: 'מקסימום הזמנות פעילות לדירה' })
      .locator('input');
    const shortNoticeInput = page
      .locator('.field', { hasText: 'חלון הזמנה חופשית אם פנוי (ימים קדימה)' })
      .locator('input');
    await expect(minHoursInput).toHaveValue('2');
    await expect(maxHoursInput).toHaveValue('24');
    await expect(activeLimitInput).toHaveValue('1');
    await expect(shortNoticeInput).toHaveValue('2');

    const showAptCheckbox = page.getByLabel('הצג מספרי דירות בלוח השנה');
    await showAptCheckbox.check();
    await page.getByRole('button', { name: 'שמור הגדרות' }).click();
    await expect(page.getByText('הגדרות הבניין ו-Nuki עודכנו.')).toBeVisible();

    // Reload and confirm persisted setting
    await page.reload();
    await page.getByRole('button', { name: 'הגדרות ודיירים' }).click();
    await expect(page.getByLabel('הצג מספרי דירות בלוח השנה')).toBeChecked();

    // --- 5. Run Sync / Cron endpoint via Admin button ---
    await page.getByRole('button', { name: 'הרץ סנכרון ותזכורות' }).click();
    await expect(page.getByText(/הסנכרון הושלם:/)).toBeVisible();
  });
});
