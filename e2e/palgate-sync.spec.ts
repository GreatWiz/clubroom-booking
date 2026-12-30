import { test, expect } from '@playwright/test';
import { loginViaOtp, logout } from './helpers';

test.describe('Disconnected Admin PalGate Sync (Desktop & Phone)', () => {
  test.afterEach(async ({ page }) => {
    await logout(page);
  });

  test('renders populated PalGate Sync preview, expanded ghosts, and controller mapping cleanly on Phone (390x844) with zero horizontal overflow', async ({
    page,
  }) => {
    // Run BEFORE applying changes so Phone viewport checks real pending ADD/REMOVE rows, Apply CTA, expanded ghosts & mapping editor!
    await page.setViewportSize({ width: 390, height: 844 });
    await loginViaOtp(page, 'admin@oakwood.house');
    await page.goto('/admin');
    await page.getByRole('button', { name: 'תור PalGate ואינטרקום' }).click();

    await expect(page.locator('#palgate-preview-btn')).toBeVisible();
    await page.locator('#palgate-preview-btn').click();

    const previewPanel = page.locator('#palgate-preview-panel');
    await expect(previewPanel).toBeVisible();
    await expect(previewPanel).toContainText('972503333333');
    await expect(previewPanel).toContainText('972526665544');
    await expect(page.locator('#palgate-apply-btn')).toBeVisible();

    // Expand read-only ghost details and open controller mapping dropdowns on mobile
    await previewPanel.locator('summary').click();
    await expect(previewPanel).toContainText('972508889999');

    await page.locator('#palgate-mapping-btn').click();
    await expect(page.getByText('שיוך שערי חניה לבקרי PalGate')).toBeVisible();

    const layoutCheck = await page.evaluate(() => ({
      dir: document.documentElement.dir,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(layoutCheck.dir).toBe('rtl');
    expect(layoutCheck.scrollWidth).toBeLessThanOrEqual(layoutCheck.innerWidth + 1);
  });

  test('phone-only /register omits license plate input, admin approval stays decoupled, and 2-phase Preview -> Apply syncs idempotently', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    // 1. Verify /register is phone-only for PalGate (no license plate field)
    await page.goto('/register');
    await expect(page.locator('#reg-plate')).toHaveCount(0);

    // 2. Sign in as committee admin
    await loginViaOtp(page, 'admin@oakwood.house');
    await page.goto('/admin');

    // 3. Approve seeded pending request (`איתן מור`, apt 12) — updates Sheet only, decoupled from PalGate
    await page.getByRole('button', { name: 'בקשות רישום וגישות' }).click();
    const eitanCard = page.locator('article.card-subtle', { hasText: 'איתן מור' });
    await expect(eitanCard).toBeVisible();
    await eitanCard.getByRole('button', { name: /אשר והעבר לתור השערים/ }).click();
    await expect(page.getByText(/הבקשה אושרה!/)).toBeVisible();

    // 4. Open PalGate Sync tab and run Preview (read-only diff)
    await page.getByRole('button', { name: 'תור PalGate ואינטרקום' }).click();
    await expect(page.locator('#palgate-preview-btn')).toBeVisible();
    await page.locator('#palgate-preview-btn').click();

    const previewPanel = page.locator('#palgate-preview-panel');
    await expect(previewPanel).toBeVisible();
    // Newly approved resident (`איתן מור` +972547778899) appears as pending ADD (proves approval did NOT touch PalGate)
    await expect(previewPanel).toContainText('972547778899');
    // Queued ex-tenant (`972526665544`) appears as pending REMOVE
    await expect(previewPanel).toContainText('972526665544');
    // Read-only ghost (`972508889999`) is listed separately and never auto-deleted
    await expect(previewPanel).toContainText('972508889999');
    // Protected committee admin shield badge is shown
    await expect(previewPanel).toContainText('מנהלים מוגנים');

    // 5. Confirm & Apply Sync
    await page.locator('#palgate-apply-btn').click();
    const resultBanner = page.locator('#palgate-sync-result');
    await expect(resultBanner).toBeVisible();
    await expect(resultBanner).toContainText('הסנכרון הושלם');

    // 6. Re-run Preview to verify 100% idempotency (0 pending changes) & ghost untouched
    await page.locator('#palgate-preview-btn').click();
    await expect(previewPanel).toBeVisible();
    await expect(previewPanel).toContainText('אין שינויים ממתינים');
    await expect(previewPanel).toContainText('972508889999');

    // 7. Verify non-admin cannot call PalGate sync API
    await logout(page);
    await loginViaOtp(page, 'dana@oakwood.house');
    const forbiddenGet = await page.request.get('/api/admin/palgate/sync');
    expect(forbiddenGet.status()).toBe(403);
    const forbiddenPost = await page.request.post('/api/admin/palgate/sync', {
      data: { planToken: 'fake.token' },
    });
    expect(forbiddenPost.status()).toBe(403);
  });
});
