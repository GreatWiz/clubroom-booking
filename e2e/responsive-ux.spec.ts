import { expect, test, type Page } from '@playwright/test';
import { loginViaOtp, logout } from './helpers';

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800, isMobile: false },
  { name: 'phone', width: 390, height: 844, isMobile: true },
] as const;

async function assertCleanViewportLayout(
  page: Page,
  width: number,
  isMobile: boolean,
  options?: { expectChrome?: boolean }
) {
  const expectChrome = options?.expectChrome ?? true;
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  const metrics = await page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('.main-container');
    const bottomNav = document.querySelector<HTMLElement>('.bottom-nav');
    const mainPaddingBottom = main ? parseFloat(getComputedStyle(main).paddingBottom || '0') : 0;
    const bottomNavHeight =
      bottomNav && getComputedStyle(bottomNav).display !== 'none'
        ? bottomNav.getBoundingClientRect().height
        : 0;
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      mainPaddingBottom,
      bottomNavHeight,
    };
  });

  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected on ${page.url()} at ${width}px (${metrics.scrollWidth} > ${metrics.innerWidth})`
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);

  if (!expectChrome) return;

  if (isMobile) {
    await expect(page.locator('.desktop-nav')).toBeHidden();
    await expect(page.locator('.bottom-nav')).toBeVisible();
    expect(
      metrics.mainPaddingBottom,
      `Main container bottom padding (${metrics.mainPaddingBottom}px) must clear mobile bottom nav (${metrics.bottomNavHeight}px)`
    ).toBeGreaterThanOrEqual(metrics.bottomNavHeight);
  } else {
    await expect(page.locator('.desktop-nav')).toBeVisible();
    await expect(page.locator('.bottom-nav')).toBeHidden();
  }
}

test.describe('Cross-Device Responsive UX (Computer & Phone)', () => {
  for (const vp of VIEWPORTS) {
    test(`${vp.name} (${vp.width}x${vp.height}): public, resident, wizard, and all committee screens fit cleanly`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // 1. Public screens: Hub, Login, Self-Registration
      await page.goto('/');
      await expect(page.getByRole('link', { name: /הרשמה חדשה/ })).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      await page.goto('/login');
      await expect(page.locator('#identifier-input')).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      await page.goto('/register');
      await expect(page.locator('#reg-apartment')).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      // 2. Authenticated Resident screens
      await loginViaOtp(page, 'dana@oakwood.house');
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      // Topbar user-pill fits cleanly; first name collapses on phone to keep header uncluttered
      if (vp.isMobile) {
        await expect(page.locator('.user-name-desktop')).toBeHidden();
      } else {
        await expect(page.locator('.user-name-desktop')).toBeVisible();
      }

      // Club Room + Booking Modal (full viewport bounds + open-modal overflow check)
      await page.goto('/clubroom');
      await expect(page.locator('#open-booking-btn')).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      await page.locator('#open-booking-btn').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      const modalBox = await dialog.locator('.modal-card').boundingBox();
      expect(modalBox).not.toBeNull();
      expect(modalBox!.x).toBeGreaterThanOrEqual(0);
      expect(modalBox!.x + modalBox!.width).toBeLessThanOrEqual(vp.width + 1);
      expect(modalBox!.height).toBeLessThanOrEqual(vp.height);
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);
      await dialog.getByRole('button', { name: 'סגירה' }).click();

      // Resources (Chairs & Fridge): streamlined above-the-fold form & collapsed secondary lists
      await page.goto('/resources');
      await expect(page.locator('.status-strip')).toBeVisible();
      await expect(page.locator('#tab-resource-chairs')).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      const chairsTabBox = await page.locator('#tab-resource-chairs').boundingBox();
      expect(chairsTabBox).not.toBeNull();
      expect(chairsTabBox!.y).toBeLessThan(520);

      const openDetailsCount = await page.locator('details.collapsible-card[open]').count();
      expect(openDetailsCount).toBe(0);

      // My Bookings + Photo Wizard (chromeless mobile-first flow)
      await page.goto('/bookings');
      await expect(page.getByRole('heading', { name: 'ההזמנות שלי' })).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      const wizardLink = page.locator('a[href*="/wizard?booking="]').first();
      if ((await wizardLink.count()) > 0) {
        await wizardLink.click();
        await expect(page.locator('.wizard-wrap')).toBeVisible();
        await assertCleanViewportLayout(page, vp.width, vp.isMobile, { expectChrome: false });
      }

      // My Apartment
      await page.goto('/apartment');
      await expect(page.getByRole('heading', { name: 'דירה 4ב' })).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      // 3. Committee Admin Console across ALL tabs on desktop & phone
      await logout(page);
      await loginViaOtp(page, 'admin@oakwood.house');
      await page.goto('/admin');
      await expect(page.getByRole('heading', { name: 'ניהול ועד הבית' })).toBeVisible();
      await assertCleanViewportLayout(page, vp.width, vp.isMobile);

      // Admin tabs must remain a single sleek horizontal row (never wrapping into a vertical wall)
      const tabsBox = await page.locator('.tabs').boundingBox();
      expect(tabsBox).not.toBeNull();
      expect(tabsBox!.height).toBeLessThanOrEqual(64);

      const adminTabs: Array<{ tab: string; waitFor: () => Promise<void> }> = [
        {
          tab: 'resources',
          waitFor: async () => {
            await expect(page.getByText('מעקב השאלת כיסאות ושימוש במקרר')).toBeVisible();
          },
        },
        {
          tab: 'requests',
          waitFor: async () => {
            await expect(page.getByText('טוען נתוני מרשם וגישות...')).toBeHidden();
            await expect(page.getByText(/בקשות ממתינות לאישור ועד הבית/)).toBeVisible();
          },
        },
        {
          tab: 'provisioning',
          waitFor: async () => {
            await expect(page.getByText('טוען נתוני מרשם וגישות...')).toBeHidden();
            await expect(page.getByText('סנכרון PalGate ואינטרקום')).toBeVisible();
          },
        },
        {
          tab: 'directory',
          waitFor: async () => {
            await expect(page.getByText('טוען נתוני מרשם וגישות...')).toBeHidden();
            await expect(page.locator('.stats-table-wrap').first()).toBeVisible();
          },
        },
        {
          tab: 'stats',
          waitFor: async () => {
            await expect(page.getByText('סטטיסטיקות שימוש וניטור חריגות')).toBeVisible();
          },
        },
        {
          tab: 'inspections',
          waitFor: async () => {
            await expect(page.locator('.tabs')).toBeVisible();
            await expect(page.locator('.main-container .card').first()).toBeVisible();
          },
        },
        {
          tab: 'rules_photos',
          waitFor: async () => {
            await expect(page.getByText('תקנון המועדון (קובץ PDF)')).toBeVisible();
          },
        },
        {
          tab: 'texts',
          waitFor: async () => {
            await expect(page.getByText('עריכת כל הטקסטים באפליקציה')).toBeVisible();
          },
        },
        {
          tab: 'settings',
          waitFor: async () => {
            await expect(page.getByRole('button', { name: 'שמור הגדרות' })).toBeVisible();
          },
        },
      ];

      for (const item of adminTabs) {
        await page.goto(`/admin?tab=${item.tab}`);
        await item.waitFor();
        await assertCleanViewportLayout(page, vp.width, vp.isMobile);
      }
    });
  }

  test('narrow Android phone (360x800): forms, toggles, and date inputs fit without overflow or clipping', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await loginViaOtp(page, 'dana@oakwood.house');

    const routes: Array<{ path: string; ready: () => Promise<void> }> = [
      {
        path: '/',
        ready: async () => {
          await expect(page.getByRole('link', { name: /מועדון הדיירים/ })).toBeVisible();
        },
      },
      {
        path: '/clubroom',
        ready: async () => {
          await expect(page.locator('#open-booking-btn')).toBeVisible();
        },
      },
      {
        path: '/resources',
        ready: async () => {
          await expect(page.locator('#tab-resource-chairs')).toBeVisible();
          await expect(page.locator('#res-pickup-date')).toBeVisible();
          for (const id of ['#tab-resource-chairs', '#tab-resource-fridge']) {
            const clip = await page.locator(id).evaluate((el) => ({
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
            }));
            expect(clip.scrollWidth).toBeLessThanOrEqual(clip.clientWidth + 1);
          }
        },
      },
      {
        path: '/bookings',
        ready: async () => {
          await expect(page.getByRole('heading', { name: 'ההזמנות שלי' })).toBeVisible();
        },
      },
      {
        path: '/apartment',
        ready: async () => {
          await expect(page.getByRole('heading', { name: 'דירה 4ב' })).toBeVisible();
        },
      },
    ];

    for (const r of routes) {
      await page.goto(r.path);
      await r.ready();
      await assertCleanViewportLayout(page, 360, true);
    }
  });
});
