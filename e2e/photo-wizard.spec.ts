import { test, expect } from '@playwright/test';
import { loginViaOtp, logout, makeTestPngBuffer } from './helpers';

test.describe('Guided Before & After Photo Wizard (Zero Google Drive UI)', () => {
  test.afterEach(async ({ page }) => {
    await logout(page);
  });

  test('completes Before wizard with resident note, shows Before reference image during After wizard, and marks both stages complete', async ({
    page,
  }) => {
    await loginViaOtp(page, 'dana@oakwood.house');

    // Open My Bookings and locate Dana's seeded confirmed booking
    await page.goto('/bookings');
    const card = page.locator('article.card', { hasText: 'ארוחת יום הולדת משפחתית' });
    await expect(card).toBeVisible();

    // Start Before (לפני) Photo Wizard
    const beforeLink = card.locator('a[href*="stage=before"]');
    await beforeLink.click();
    await page.waitForURL(/\/wizard\?booking=.+&stage=before/);

    // Step 1 of 2: Kitchen & Sink (מטבח וכיור)
    await expect(page.getByText('שלב 1 מתוך 2')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'מטבח וכיור' })).toBeVisible();

    const nextBtn = page.getByRole('button', { name: /הבא|סיום כניסה/ });
    await expect(nextBtn).toBeDisabled();

    const pngBuffer = makeTestPngBuffer();
    const galleryInput = page.locator('input[type="file"]:not([capture])');

    // Upload Step 1 photo via gallery input
    await galleryInput.setInputFiles({
      name: 'kitchen-before.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await expect(page.getByText('נשמר')).toBeVisible();
    await expect(nextBtn).toBeEnabled();
    await nextBtn.click();

    // Step 2 of 2: Tables & Chairs (שולחנות וכיסאות) + optional resident note
    await expect(page.getByText('שלב 2 מתוך 2')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'שולחנות וכיסאות' })).toBeVisible();
    await page.getByRole('button', { name: /יש לכלוך או נזק קיים/ }).click();
    await page.locator('#resident-note').fill('שריטה קטנה בפינת השולחן לפני האירוע');

    await galleryInput.setInputFiles({
      name: 'mainroom-before.png',
      mimeType: 'image/png',
      buffer: pngBuffer,
    });
    await expect(page.getByText('נשמר')).toBeVisible();

    // Finish Before wizard
    await page.getByRole('button', { name: 'סיום כניסה' }).click();
    await expect(page.getByText('הכניסה תועדה בהצלחה!')).toBeVisible();
    await expect(page.locator('.access-pass-code')).toHaveText('482917');

    // Return to My Bookings -> Before should now be marked הושלם
    await page.getByRole('link', { name: 'חזרה להזמנות שלי' }).click();
    await page.waitForURL('/bookings');
    const updatedCard = page.locator('article.card', { hasText: 'ארוחת יום הולדת משפחתית' });
    await expect(updatedCard.locator('.badge-complete')).toHaveCount(1);

    // Launch After (אחרי) Photo Wizard (4 steps: Kitchen, Main Room, Trash, AC)
    await updatedCard.locator('a[href*="stage=after"]').click();
    await page.waitForURL(/\/wizard\?booking=.+&stage=after/);

    // Verify Before reference photo is shown & streams cleanly via /api/photos/[id] (no Drive URL!)
    await expect(page.getByText('כך המקום נראה בכניסה — השוו למצב זה')).toBeVisible();
    const refImg = page.locator('.card-subtle .photo-frame img').first();
    await expect(refImg).toBeVisible();
    const refSrc = await refImg.getAttribute('src');
    expect(refSrc).toMatch(/^\/api\/photos\/PHO-/);
    expect(refSrc).not.toContain('drive.google.com');

    const imgRes = await page.request.get(refSrc!);
    expect(imgRes.status()).toBe(200);
    expect(imgRes.headers()['content-type']).toMatch(/^image\//);

    // Complete all 4 After checkpoints
    for (let step = 1; step <= 4; step++) {
      await expect(page.getByText(`שלב ${step} מתוך 4`)).toBeVisible();
      await galleryInput.setInputFiles({
        name: `after-step-${step}.png`,
        mimeType: 'image/png',
        buffer: pngBuffer,
      });
      await expect(page.getByText('נשמר')).toBeVisible();
      const actionBtn =
        step < 4
          ? page.getByRole('button', { name: 'הבא' })
          : page.getByRole('button', { name: 'סיום יציאה' });
      await expect(actionBtn).toBeEnabled();
      await actionBtn.click();
    }

    await expect(page.getByText('היציאה הושלמה בהצלחה!')).toBeVisible();

    // Return to My Bookings -> both Before and After are complete
    await page.getByRole('link', { name: 'חזרה להזמנות שלי' }).click();
    await page.waitForURL('/bookings');
    await expect(
      page.locator('article.card', { hasText: 'ארוחת יום הולדת משפחתית' }).locator('.badge-complete')
    ).toHaveCount(2);
  });
});
