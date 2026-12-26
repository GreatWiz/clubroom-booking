import { test, expect } from '@playwright/test';
import { loginViaOtp, logout } from './helpers';

test.describe('Building Hub, Self-Registration, My Apartment & Multi-Gate PalGate Console', () => {
  test.afterEach(async ({ page }) => {
    await logout(page);
  });

  test('renders Building Hub landing page, runs 3-step self-registration, approves in Admin & verifies per-gate PalGate queue', async ({
    page,
  }) => {
    // 1. Guest Landing Hub renders modular cards and registration CTA
    await page.goto('/');
    await expect(page.getByRole('link', { name: /הרשמה חדשה/ })).toBeVisible();
    await expect(page.getByText('מועדון הדיירים').first()).toBeVisible();

    // 2. Public self-registration 3-step wizard (/register)
    await page.goto('/register');
    await page.locator('#reg-apartment').selectOption('12');
    await page.locator('#reg-name').fill('דניאל שמש E2E');
    await page.locator('#reg-phone').fill('054-1122334');
    await page.locator('#reg-email').fill('daniel.e2e@oakwood.house');
    await page.locator('#reg-step1-next').click();

    await expect(page.locator('#reg-otp-input')).toBeVisible();
    await page.getByRole('button', { name: 'מלא אוטומטית' }).click();
    await page.locator('#reg-step2-verify').click();

    await expect(page.locator('#reg-submit-btn')).toBeVisible();
    await page.locator('#reg-submit-btn').click();
    await expect(page.getByText('הבקשה נשלחה בהצלחה!')).toBeVisible();

    // 3. Committee Admin approves request and checks per-gate PalGate queue
    await loginViaOtp(page, 'admin@oakwood.house');
    await page.goto('/admin');
    await page.getByRole('button', { name: 'בקשות רישום וגישות' }).click();

    const reqCard = page.locator('article.card-subtle', { hasText: 'דניאל שמש E2E' });
    await expect(reqCard).toBeVisible();
    await reqCard.getByRole('button', { name: /אשר והעבר לתור השערים/ }).click();
    await expect(page.getByText(/הבקשה אושרה!/)).toBeVisible();

    // Verify per-gate PalGate filter pills & queue items
    await page.getByRole('button', { name: 'תור PalGate ואינטרקום' }).click();
    await expect(page.getByRole('button', { name: /שער חניה ראשי/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /שער חניה מפלס -1/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /אינטרקום דלת כניסה/ })).toBeVisible();
    await expect(page.getByText('דניאל שמש E2E').first()).toBeVisible();
  });

  test('renders My Apartment portal and enforces committee-only approval for registrations and changes', async ({
    page,
  }) => {
    await loginViaOtp(page, 'dana@oakwood.house');
    await page.goto('/apartment');
    await expect(page.getByRole('heading', { name: 'דירה 4ב' })).toBeVisible();
    await expect(page.getByText('שער חניה ראשי + שער חניה מפלס -1').first()).toBeVisible();
    await expect(page.getByText('אינטרקום דלת כניסה')).toBeVisible();

    // Non-admin cannot approve registration requests or mark credentials active
    const approveRes = await page.request.patch('/api/admin/requests/REQ-DEMO-1', {
      data: { decision: 'approve' },
    });
    expect(approveRes.status()).toBe(403);

    const credRes = await page.request.patch('/api/admin/credentials/ACC-DEMO-1', {
      data: { status: 'active' },
    });
    expect(credRes.status()).toBe(403);

    // Non-admin move-out report creates a pending committee request instead of mutating immediately
    const moveOutRes = await page.request.post('/api/apartment/move-out', {
      data: { resident_id: 'RES-001', reason: 'בדיקת E2E' },
    });
    expect(moveOutRes.status()).toBe(201);
    const moveOutJson = await moveOutRes.json();
    expect(moveOutJson.mode).toBe('pending_committee');
    expect(moveOutJson.request?.committee_status).toBe('pending');
  });
});
