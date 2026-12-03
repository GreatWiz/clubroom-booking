'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { CalendarDays, KeyRound, ShieldCheck, LogIn, LogOut } from 'lucide-react';
import { apiFetch, assetUrl, IS_STATIC_DEMO } from '@/lib/client/api';
import { useTexts } from '@/components/TextsContext';

export interface AuthState {
  loading: boolean;
  authenticated: boolean;
  demoMode: boolean;
  buildingName: string;
  resident?: {
    resident_id: string;
    full_name: string;
    apartment: string;
    email: string;
    phone_e164: string;
    role: 'resident' | 'admin';
  };
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useTexts();
  const [auth, setAuth] = useState<AuthState>({
    loading: true,
    authenticated: false,
    demoMode: IS_STATIC_DEMO,
    buildingName: '',
  });

  useEffect(() => {
    if ('serviceWorker' in navigator && !IS_STATIC_DEMO) {
      navigator.serviceWorker.register(assetUrl('/sw.js')).catch(() => {});
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        setAuth({
          loading: false,
          authenticated: Boolean(data.authenticated),
          demoMode: Boolean(data.demoMode),
          buildingName: data.buildingName || '',
          resident: data.resident,
        });
      })
      .catch(() => {
        if (!active) return;
        setAuth((prev) => ({ ...prev, loading: false }));
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  async function handleLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    setAuth((prev) => ({ ...prev, authenticated: false, resident: undefined }));
    router.push('/login');
    router.refresh();
  }

  const isAdmin = auth.resident?.role === 'admin';
  const isWizard = Boolean(pathname?.includes('/wizard'));

  return (
    <div className="app-shell">
      {auth.demoMode && !isWizard && (
        <div className="demo-banner">
          {IS_STATIC_DEMO ? t('app.demoBannerStatic') : t('app.demoBannerLocal')}
        </div>
      )}

      {!isWizard && (
        <header className="topbar">
          <div className="topbar-inner">
            <Link href="/" className="brand">
              <span className="brand-mark">
                <img src={assetUrl('/icons/icon-192.png')} alt={t('app.title')} />
              </span>
              <span className="brand-text">
                <span className="brand-title">{auth.buildingName || t('app.title')}</span>
                <span className="brand-sub">{t('app.subtitle')}</span>
              </span>
            </Link>

            <nav className="desktop-nav" aria-label={t('nav.calendar')}>
              <Link href="/" className={`nav-link ${pathname === '/' ? 'active' : ''}`}>
                <CalendarDays size={16} /> {t('nav.calendar')}
              </Link>
              <Link
                href="/bookings"
                className={`nav-link ${pathname?.startsWith('/bookings') ? 'active' : ''}`}
              >
                <KeyRound size={16} /> {t('nav.bookings')}
              </Link>
              {isAdmin && (
                <Link
                  href="/admin"
                  className={`nav-link ${pathname?.startsWith('/admin') ? 'active' : ''}`}
                >
                  <ShieldCheck size={16} /> {t('nav.admin')}
                </Link>
              )}
            </nav>

            <div>
              {auth.authenticated && auth.resident ? (
                <div className="user-pill">
                  <span>
                    <span className="user-apt">
                      {t('nav.apartmentPrefix')} {auth.resident.apartment}
                    </span>{' '}
                    <span style={{ color: 'var(--ink-muted)' }}>
                      · {auth.resident.full_name.split(' ')[0]}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={handleLogout}
                    title={t('nav.logout')}
                    aria-label={t('nav.logout')}
                  >
                    <LogOut size={15} />
                  </button>
                </div>
              ) : (
                <Link href="/login" className="btn btn-primary btn-sm">
                  <LogIn size={15} /> {t('nav.login')}
                </Link>
              )}
            </div>
          </div>
        </header>
      )}

      <main className="main-container">{children}</main>

      {!isWizard && (
        <nav className="bottom-nav" aria-label={t('nav.calendar')}>
          <div className="bottom-nav-inner">
            <Link href="/" className={`bottom-nav-item ${pathname === '/' ? 'active' : ''}`}>
              <CalendarDays size={20} />
              <span>{t('nav.calendar')}</span>
            </Link>
            <Link
              href="/bookings"
              className={`bottom-nav-item ${pathname?.startsWith('/bookings') ? 'active' : ''}`}
            >
              <KeyRound size={20} />
              <span>{t('nav.bookings')}</span>
            </Link>
            {isAdmin && (
              <Link
                href="/admin"
                className={`bottom-nav-item ${pathname?.startsWith('/admin') ? 'active' : ''}`}
              >
                <ShieldCheck size={20} />
                <span>{t('nav.admin')}</span>
              </Link>
            )}
          </div>
        </nav>
      )}
    </div>
  );
}
