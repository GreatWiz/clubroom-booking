import { expect, test } from '@playwright/test';
import { loginViaOtp, logout } from './helpers';

test.describe('Chair Lending & Fridge Use E2E', () => {
  test('resident lends chairs, reserves fridge with kosher tag, and committee marks returned restoring stock', async ({
    page,
  }) => {
    // 1. Sign in as resident Dana (apt 4ב)
    await loginViaOtp(page, 'dana@oakwood.house');

    // Verify Building Hub shows the new Resources card
    await expect(page.getByRole('link', { name: /כיסאות ומקרר המועדון/ })).toBeVisible();
    await page.getByRole('link', { name: /כיסאות ומקרר המועדון/ }).click();
    await page.waitForURL('**/resources');

    await expect(page.getByRole('heading', { name: 'כיסאות ומקרר המועדון' })).toBeVisible();

    // Pick a clean future window (6 days from now -> 7 days from now)
    const now = new Date();
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const startDay = fmt(new Date(now.getTime() + 6 * 86400_000));
    const endDay = fmt(new Date(now.getTime() + 7 * 86400_000));

    // 2. Borrow 10 chairs
    await page.fill('#res-pickup-date', startDay);
    await page.selectOption('#res-pickup-time', '11:00');
    await page.fill('#res-return-date', endDay);
    await page.selectOption('#res-return-time', '11:00');
    await page.fill('#res-quantity', '10');
    await page.fill('#res-notes', 'ארוחת חג E2E');
    await page.click('#submit-resource-btn');

    await expect(page.locator('.alert-success')).toContainText('השאלת 10 כיסאות אושרה');
    await expect(page.getByText('ארוחת חג E2E')).toBeVisible();

    // 3. Switch to Fridge tab and reserve fridge with dairy kosher tag
    await page.click('#tab-resource-fridge');
    await page.fill('#res-pickup-date', startDay);
    await page.selectOption('#res-pickup-time', '10:00');
    await page.fill('#res-return-date', endDay);
    await page.selectOption('#res-return-time', '10:00');
    await page.selectOption('#res-kosher', 'dairy');
    await page.fill('#res-notes', 'עוגת גבינה E2E');
    await page.check('#accept-fridge-rules');
    await page.click('#submit-resource-btn');

    await expect(page.locator('.alert-success')).toContainText('השימוש במקרר המועדון אושר');
    await expect(page.getByText('עוגת גבינה E2E')).toBeVisible();

    // 4. Verify My Bookings also shows Dana's active chair & fridge reservations
    await page.goto('/bookings');
    await expect(page.getByText('ארוחת חג E2E')).toBeVisible();
    await expect(page.getByText('עוגת גבינה E2E')).toBeVisible();

    // 5. Switch to Committee Admin and mark the chair loan returned via Admin -> ציוד ומקרר tab
    await logout(page);
    await loginViaOtp(page, 'admin@oakwood.house');
    await page.goto('/admin?tab=resources');

    const chairRow = page.locator('.card-subtle', { hasText: 'ארוחת חג E2E' });
    await expect(chairRow).toBeVisible();
    await chairRow.getByRole('button', { name: 'סמן כהוחזר' }).click();

    await expect(page.locator('.alert-info')).toContainText('סומן כהוחזר');
    await expect(chairRow).toContainText('הוחזר / פונה');

    // Also mark fridge reservation returned so demo data stays tidy
    const fridgeRow = page.locator('.card-subtle', { hasText: 'עוגת גבינה E2E' });
    await expect(fridgeRow).toBeVisible();
    await fridgeRow.getByRole('button', { name: 'סמן כהוחזר' }).click();
    await expect(fridgeRow).toContainText('הוחזר / פונה');
  });

  test('committee can toggle optional resource Nuki access in Settings and resident receives pickup/return PINs', async ({
    page,
  }) => {
    await loginViaOtp(page, 'admin@oakwood.house');
    page.on('dialog', (d) => void d.accept());

    try {
      await page.goto('/admin?tab=settings');

      const nukiToggle = page.locator('#toggle-resource-nuki');
      await expect(nukiToggle).toBeVisible();
      // Default is OFF
      await expect(nukiToggle).not.toBeChecked();

      await nukiToggle.check();
      await page.getByRole('button', { name: 'שמור הגדרות' }).click();
      await expect(page.locator('.alert-info')).toContainText('עודכנו');

      // Verify /resources reflects Nuki mode ON and issues temporary PINs for a near-term request
      await page.goto('/resources');
      await expect(page.getByText('קוד Nuki זמני')).toBeVisible();

      const now = new Date();
      const fmt = (d: Date) => d.toISOString().slice(0, 10);
      const tomorrow = fmt(new Date(now.getTime() + 86400_000));
      const dayAfter = fmt(new Date(now.getTime() + 2 * 86400_000));

      await page.fill('#res-pickup-date', tomorrow);
      await page.selectOption('#res-pickup-time', '09:00');
      await page.fill('#res-return-date', dayAfter);
      await page.selectOption('#res-return-time', '09:00');
      await page.fill('#res-quantity', '4');
      await page.fill('#res-notes', 'בדיקת קוד Nuki');
      await page.click('#submit-resource-btn');

      await expect(page.locator('.alert-success')).toContainText('השאלת 4 כיסאות אושרה');
      const pinCard = page.locator('.card-subtle', { hasText: 'בדיקת קוד Nuki' });
      await expect(pinCard).toContainText('קוד Nuki לאיסוף/הכנסה');

      // Clean up loan (confirm dialog accepted automatically)
      await pinCard.getByRole('button', { name: /החזרתי/ }).click();
      await expect(page.locator('.alert-success')).toContainText('סומן כהוחזר');
    } finally {
      // Always restore Nuki toggle OFF even if an assertion above fails
      await page.request.patch('/api/admin/overview', {
        data: { type: 'settings', settings: { resource_nuki_access_enabled: false } },
      });
    }
  });
});
