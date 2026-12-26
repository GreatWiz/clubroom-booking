import { test, expect } from '@playwright/test';
import { loginViaOtp, logout } from './helpers';

test.describe('Resident Booking Journey (RTL, OTP, Rules PDF, 2h–24h Overnight Slots, Conflicts & Cancel)', () => {
  test.afterEach(async ({ page }) => {
    await logout(page);
  });

  test('signs in via OTP, previews Rules PDF, books a 24-hour overnight slot, sees next-day continuation, blocks overlap, and cancels', async ({
    page,
  }) => {
    // 1. Unauthenticated clubroom calendar renders Hebrew RTL with 2–24 hour & 1-active / 2-day rules
    await page.goto('/clubroom');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('lang', 'he');
    await expect(page.locator('.info-strip')).toContainText('2–24');
    await expect(page.locator('.info-strip')).toContainText('הזמנה פעילה');

    // Verify bundled Rules PDF is served cleanly over HTTP
    const pdfRes = await page.request.get('/api/rules-pdf');
    expect(pdfRes.status()).toBe(200);
    expect(pdfRes.headers()['content-type']).toContain('application/pdf');

    // 2. Passwordless OTP sign-in as resident Noa (Apt 9ד — no ongoing booking)
    await loginViaOtp(page, 'noa@oakwood.house');
    await expect(page.locator('.user-apt', { hasText: 'דירה 9ד' })).toBeVisible();
    await page.goto('/clubroom');

    // 3. Navigate to next month so days 10 and 11 are guaranteed future & empty
    await page.getByRole('button', { name: 'חודש הבא' }).click();
    await page.locator('.cal-day', { hasText: /^10$/ }).click();
    await expect(page.getByText('פנוי לאורך כל היום')).toBeVisible();

    // 4. Open booking modal and verify Rules PDF preview + checkbox gating
    await page.locator('#open-booking-btn').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('iframe.pdf-frame')).toBeVisible();
    await expect(dialog.getByRole('link', { name: /פתיחה במסך מלא/ })).toHaveAttribute(
      'href',
      /\/api\/rules-pdf/
    );

    const submitBtn = dialog.locator('#submit-booking-btn');
    await expect(submitBtn).toBeDisabled();

    // 5. Verify 2h–24h quick-pick duration chips and select a 24-hour overnight slot (18:00 -> 18:00 next day)
    await dialog.locator('#start-time').selectOption('18:00');
    await dialog.getByRole('button', { name: '2 שעות' }).click();
    await expect(dialog.locator('#end-time')).toHaveValue('120');

    await dialog.getByRole('button', { name: '24 שעות' }).click();
    await expect(dialog.locator('#end-time')).toHaveValue('1440');
    const selectedLabel = await dialog
      .locator('#end-time option:checked')
      .textContent();
    expect(selectedLabel).toContain('18:00');
    expect(selectedLabel).toContain('למחרת');
    expect(selectedLabel).toContain('24 שעות');

    // 6. Fill event details, accept Rules PDF, and confirm booking
    await dialog.locator('#event-title').fill('שבת משפחתית E2E');
    await dialog.locator('#guests-count').fill('16');
    await dialog.locator('#accept-rules').check();
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    // 7. Confirmation shows 6-digit Nuki Keypad PIN (digits 1-9 only, never starts with 12)
    await expect(dialog.getByText('ההזמנה נקלטה!')).toBeVisible();
    const pinEl = dialog.locator('.access-pass-code');
    await expect(pinEl).toBeVisible();
    const pinText = (await pinEl.textContent())?.trim() ?? '';
    expect(pinText).toMatch(/^[1-9]{6}$/);
    expect(pinText.startsWith('12')).toBe(false);

    // Close modal
    await dialog.getByRole('button', { name: 'סגירה' }).click();
    await expect(dialog).toBeHidden();

    // 8. Verify day 10 shows overnight booking and day 11 shows next-day continuation
    await expect(page.getByText('שבת משפחתית E2E')).toBeVisible();
    await expect(page.getByText('18:00–18:00 (+יום)')).toBeVisible();

    await page.locator('.cal-day', { hasText: /^11$/ }).click();
    await expect(page.getByText('המשך מהיום הקודם · עד 18:00')).toBeVisible();

    // 9. Attempt overlapping booking on day 11 (12:00–15:00) -> rejected by server
    await page.locator('#open-booking-btn').click();
    const conflictDialog = page.getByRole('dialog');
    await conflictDialog.locator('#start-time').selectOption('12:00');
    await conflictDialog.getByRole('button', { name: '2 שעות' }).click();
    await conflictDialog.locator('#accept-rules').check();
    await conflictDialog.locator('#submit-booking-btn').click();
    await expect(conflictDialog.locator('.alert-error')).toContainText('מתנגשות');
    await conflictDialog.getByRole('button', { name: 'סגירה' }).click();

    // 10. Open My Bookings, verify booking card & PIN, then cancel it cleanly
    await page.goto('/bookings');
    const bookingCard = page.locator('article.card', { hasText: 'שבת משפחתית E2E' });
    await expect(bookingCard).toBeVisible();
    await expect(bookingCard).toContainText('18:00–18:00 (+יום)');
    await expect(bookingCard.locator('.access-pass-code')).toHaveText(pinText);

    page.once('dialog', (d) => d.accept());
    await bookingCard.getByRole('button', { name: 'ביטול הזמנה' }).click();
    await expect(page.getByText('ההזמנה בוטלה והמפתח הזמני הוסר.')).toBeVisible();
    await expect(bookingCard).toContainText('בוטל');
  });

  test('enforces 1 ongoing order per apartment but allows booking a free slot within 2 days forward', async ({
    page,
  }) => {
    // Dana (Apt 4ב) already has an ongoing seeded booking tomorrow 18:00–21:00
    await loginViaOtp(page, 'dana@oakwood.house');
    await expect(page.locator('.user-apt', { hasText: 'דירה 4ב' })).toBeVisible();
    await page.goto('/clubroom');

    // Trying to book >2 days forward (next month day 15) is blocked
    await page.getByRole('button', { name: 'חודש הבא' }).click();
    await page.locator('.cal-day', { hasText: /^15$/ }).click();
    await page.locator('#open-booking-btn').click();
    const blockedDialog = page.getByRole('dialog');
    await blockedDialog.locator('#start-time').selectOption('14:00');
    await blockedDialog.getByRole('button', { name: '2 שעות' }).click();
    await blockedDialog.locator('#accept-rules').check();
    await blockedDialog.locator('#submit-booking-btn').click();
    await expect(blockedDialog.locator('.alert-error')).toContainText('הזמנה פעילה');
    await blockedDialog.getByRole('button', { name: 'סגירה' }).click();

    // Booking a free slot within 2 days forward (tomorrow 10:00–12:00) succeeds!
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const tomorrowDate = tomorrow.toISOString().slice(0, 10);
    const createRes = await page.request.post('/api/bookings', {
      data: {
        date: tomorrowDate,
        start_time: '10:00',
        end_time: '12:00',
        guests_count: 6,
        event_title: 'קפה בהתראה קצרה',
        accepted_rules: true,
      },
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();
    expect(created.booking?.booking_id).toBeTruthy();

    // Clean up the extra short-notice booking
    const delRes = await page.request.delete(`/api/bookings/${created.booking.booking_id}`);
    expect(delRes.status()).toBe(200);
  });
});
