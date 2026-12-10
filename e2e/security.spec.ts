import { test, expect, type APIRequestContext } from '@playwright/test';
import { loginViaOtp } from './helpers';

/**
 * Browser-level security regression tests (docs/SECURITY_REVIEW.md).
 * Rate limits are disabled in the E2E dev server (RATE_LIMITS_DISABLED=true) so the rest of the
 * suite can log in repeatedly; the limiter itself is covered by tests/login-flow.test.ts.
 */

const SVG_XSS = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>',
  'utf8'
);

async function getOverview(request: APIRequestContext) {
  const res = await request.get('/api/admin/overview');
  expect(res.status()).toBe(200);
  return res.json();
}

test.describe('Security hardening', () => {
  test('sends baseline security headers', async ({ request }) => {
    const res = await request.get('/login');
    const h = res.headers();
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['x-frame-options']).toBe('SAMEORIGIN');
    expect(h['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(h['referrer-policy']).toBe('same-origin');
  });

  test('anonymous callers cannot reach admin data or trigger the cron job', async ({ request }) => {
    expect((await request.get('/api/admin/overview')).status()).toBe(403);
    expect((await request.get('/api/cron/sync')).status()).toBe(401);
    expect((await request.post('/api/cron/sync')).status()).toBe(401);
  });

  test('OTP request response never reveals the resident email', async ({ request }) => {
    const res = await request.post('/api/auth/request-otp', { data: { identifier: 'dana@oakwood.house' } });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body).not.toHaveProperty('maskedDestination');
    expect(body.resendAfterSeconds).toBe(60);
  });

  test('rejects SVG "photos" even when declared as an image (stored XSS)', async ({ page }) => {
    await loginViaOtp(page, 'dana@oakwood.house');
    const data = await (await page.request.get('/api/bookings')).json();
    const booking = data.myBookings.find((b: { status: string }) => b.status === 'confirmed');
    expect(booking).toBeTruthy();

    const res = await page.request.post(`/api/bookings/${booking.booking_id}/photos`, {
      multipart: {
        file: { name: 'evil.svg', mimeType: 'image/svg+xml', buffer: SVG_XSS },
        checkpoint_id: 'CHK-KITCHEN',
        stage: 'before',
      },
    });
    expect(res.status()).toBe(400);

    const spoofed = await page.request.post(`/api/bookings/${booking.booking_id}/photos`, {
      multipart: {
        file: { name: 'evil.jpg', mimeType: 'image/jpeg', buffer: SVG_XSS },
        checkpoint_id: 'CHK-KITCHEN',
        stage: 'before',
      },
    });
    expect(spoofed.status()).toBe(400);
  });

  test('admin cookie alone cannot trigger cron via GET (CSRF) and admins cannot change their own role', async ({
    page,
  }) => {
    await loginViaOtp(page, 'admin@oakwood.house');
    expect((await page.request.get('/api/cron/sync')).status()).toBe(401);

    const overview = await getOverview(page.request);
    const me = overview.residents.find((r: { email: string }) => r.email === 'admin@oakwood.house');
    const res = await page.request.patch('/api/admin/overview', {
      data: { type: 'resident', resident: { ...me, role: 'resident' } },
    });
    expect(res.status()).toBe(400);
  });

  test('suspending a resident revokes their existing session immediately', async ({ browser }) => {
    const residentCtx = await browser.newContext();
    const adminCtx = await browser.newContext();
    const residentPage = await residentCtx.newPage();
    const adminPage = await adminCtx.newPage();

    await loginViaOtp(residentPage, 'omer@oakwood.house');
    const before = await (await residentPage.request.get('/api/auth/me')).json();
    expect(before.authenticated).toBe(true);

    await loginViaOtp(adminPage, 'admin@oakwood.house');
    const overview = await getOverview(adminPage.request);
    const omer = overview.residents.find((r: { email: string }) => r.email === 'omer@oakwood.house');
    expect(omer).toBeTruthy();

    try {
      const suspend = await adminPage.request.patch('/api/admin/overview', {
        data: { type: 'resident', resident: { ...omer, status: 'suspended' } },
      });
      expect(suspend.status()).toBe(200);

      // Same old cookie, no re-login: access is gone everywhere.
      const me = await (await residentPage.request.get('/api/auth/me')).json();
      expect(me.authenticated).toBe(false);
      const list = await (await residentPage.request.get('/api/bookings')).json();
      expect(list.myBookings).toHaveLength(0);
      const create = await residentPage.request.post('/api/bookings', { data: {} });
      expect(create.status()).toBe(401);
    } finally {
      await adminPage.request.patch('/api/admin/overview', {
        data: { type: 'resident', resident: { ...omer, status: 'active' } },
      });
      await residentCtx.close();
      await adminCtx.close();
    }
  });
});
