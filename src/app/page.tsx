'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Building2,
  CalendarDays,
  KeyRound,
  LogIn,
  Megaphone,
  Package,
  ShieldCheck,
  UserPlus,
  Vote,
  Wrench,
  ArrowLeft,
} from 'lucide-react';
import { apiFetch } from '@/lib/client/api';
import { useTexts } from '@/components/TextsContext';
import { OCCUPANCY_ROLE_HE } from '@/lib/i18n/he';
import type { OccupancyRole } from '@/lib/types';

interface PortalModuleItem {
  id: string;
  href: string;
  titleKey: string;
  descriptionKey: string;
  icon: 'calendar' | 'package' | 'building' | 'user-plus' | 'shield' | 'wrench' | 'megaphone' | 'vote';
  comingSoon?: boolean;
}

interface PortalSummary {
  authenticated: boolean;
  buildingName: string;
  announcement?: { text: string; type: 'info' | 'warn' };
  resident?: {
    resident_id: string;
    full_name: string;
    apartment: string;
    role: 'resident' | 'admin';
    occupancy_role: OccupancyRole;
    clubroom_enabled: boolean;
  };
  modules: PortalModuleItem[];
  clubroom?: {
    freeToday: boolean;
    todayBookingsCount: number;
    myActiveBookingsCount?: number;
    nextBookingDate?: string | null;
  };
  resources?: {
    availableChairs: number;
    totalChairs: number;
    availableFridgeSlots: number;
    totalFridgeSlots: number;
    myActiveLoansCount?: number;
  };
  apartment?: {
    activeParkingPhones: number;
    maxParkingPhones: number;
    pendingOwnerEndorsements: number;
    myPendingRequests: number;
    gatesCount: number;
  };
  admin?: {
    pendingRequests: number;
    pendingProvisioning: number;
    overdueResources?: number;
  };
}

function ModuleIcon({ name }: { name: PortalModuleItem['icon'] }) {
  switch (name) {
    case 'calendar':
      return <CalendarDays size={22} />;
    case 'package':
      return <Package size={22} />;
    case 'building':
      return <Building2 size={22} />;
    case 'user-plus':
      return <UserPlus size={22} />;
    case 'shield':
      return <ShieldCheck size={22} />;
    case 'wrench':
      return <Wrench size={22} />;
    case 'megaphone':
      return <Megaphone size={22} />;
    case 'vote':
      return <Vote size={22} />;
  }
}

export default function BuildingHubPage() {
  const { t } = useTexts();
  const [summary, setSummary] = useState<PortalSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const loadSummary = React.useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const r = await apiFetch('/api/portal/summary', { cache: 'no-store' });
      if (!r.ok) {
        setLoadError('טעינת נתוני הבניין נכשלה. נסו שוב.');
        return;
      }
      const data = (await r.json()) as PortalSummary;
      setSummary(data);
    } catch {
      setLoadError('שגיאת תקשורת בטעינת פורטל הבניין.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadSummary();
    }, 0);
    return () => clearTimeout(id);
  }, [loadSummary]);

  if (loading) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
        {t('app.loading')}
      </div>
    );
  }

  if (loadError || !summary) {
    return (
      <div className="card stack-md" style={{ textAlign: 'center', padding: 36 }}>
        <div className="alert alert-error">{loadError || 'לא ניתן לטעון את פורטל הבניין.'}</div>
        <div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void loadSummary()}>
            נסו שוב
          </button>
        </div>
      </div>
    );
  }

  const buildingName = summary.buildingName || t('app.title');
  const res = summary.resident;

  function renderModuleBadge(mod: PortalModuleItem): React.ReactNode {
    if (mod.comingSoon) {
      return <span className="badge badge-neutral">בקרוב</span>;
    }
    if (mod.id === 'clubroom') {
      if (summary?.authenticated && (summary.clubroom?.myActiveBookingsCount ?? 0) > 0) {
        return (
          <span className="badge badge-success">
            {summary.clubroom?.myActiveBookingsCount} הזמנות פעילות
          </span>
        );
      }
      return (
        <span className="badge badge-success">
          {summary?.clubroom?.freeToday ? 'פנוי היום' : `${summary?.clubroom?.todayBookingsCount} הזמנות היום`}
        </span>
      );
    }
    if (mod.id === 'resources' && summary?.resources) {
      if (summary.authenticated && (summary.resources.myActiveLoansCount ?? 0) > 0) {
        return (
          <span className="badge badge-accent">
            {summary.resources.myActiveLoansCount} השאלות פעילות
          </span>
        );
      }
      return (
        <span className="badge badge-success">
          {summary.resources.availableChairs}/{summary.resources.totalChairs} כיסאות ·{' '}
          {summary.resources.availableFridgeSlots}/{summary.resources.totalFridgeSlots} מקרר
        </span>
      );
    }
    if (mod.id === 'apartment' && summary?.apartment) {
      if (summary.apartment.pendingOwnerEndorsements > 0) {
        return (
          <span className="badge badge-warn">
            {summary.apartment.pendingOwnerEndorsements} בקשות שוכר לאימות
          </span>
        );
      }
      return (
        <span className="badge badge-neutral">
          PalGate: {summary.apartment.activeParkingPhones}/{summary.apartment.maxParkingPhones}
        </span>
      );
    }
    if (mod.id === 'register') {
      return <span className="badge badge-accent">רישום מהיר · 2 דק׳</span>;
    }
    if (mod.id === 'admin' && summary?.admin) {
      const overdue = summary.admin.overdueResources ?? 0;
      const total = summary.admin.pendingRequests + summary.admin.pendingProvisioning + overdue;
      return total > 0 ? (
        <span className="badge badge-warn">
          {summary.admin.pendingRequests} בקשות · {summary.admin.pendingProvisioning} בתור PalGate
          {overdue > 0 ? ` · ${overdue} ציוד באיחור` : ''}
        </span>
      ) : (
        <span className="badge badge-success">הכל מעודכן</span>
      );
    }
    return null;
  }

  const totalMyActive =
    (summary.clubroom?.myActiveBookingsCount ?? 0) + (summary.resources?.myActiveLoansCount ?? 0);

  return (
    <div className="stack-md">
      {/* Compact Hero Card */}
      <section
        className="card stack-sm"
        style={{ background: 'linear-gradient(135deg, var(--surface) 0%, var(--surface-tint) 100%)' }}
      >
        {!summary.authenticated || !res ? (
          <>
            <div className="stack-xs">
              <h1 className="page-title">{t('hub.heroTitle', { building: buildingName })}</h1>
              <p className="page-subtitle" style={{ maxWidth: 580 }}>
                {t('hub.heroSubtitle')}
              </p>
            </div>
            <div className="row" style={{ gap: 10, marginTop: 4 }}>
              <Link href="/register" className="btn btn-primary">
                <UserPlus size={16} />
                {t('hub.ctaRegister')}
              </Link>
              <Link href="/login" className="btn btn-secondary">
                <LogIn size={16} />
                {t('hub.ctaLogin')}
              </Link>
            </div>
          </>
        ) : (
          <div className="row-between" style={{ gap: 12 }}>
            <div>
              <h1 className="page-title" style={{ fontSize: 22 }}>
                שלום {res.full_name.split(' ')[0]}
              </h1>
              <p className="page-subtitle" style={{ marginTop: 3 }}>
                דירה {res.apartment} · {OCCUPANCY_ROLE_HE[res.occupancy_role]}
                {res.role === 'admin' ? ' · ועד הבית' : ''}
              </p>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {res.clubroom_enabled ? (
                <Link href="/bookings" className="btn btn-primary btn-sm">
                  <KeyRound size={15} />
                  {t('bookings.title')}
                  {totalMyActive > 0 ? ` (${totalMyActive})` : ''}
                </Link>
              ) : (
                <span className="badge badge-neutral">מועדון: לא פעיל</span>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Pinned Committee Notice */}
      {summary.announcement?.text && (
        <div
          className={`alert ${summary.announcement.type === 'warn' ? 'alert-warn' : 'alert-info'}`}
          style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}
        >
          <Megaphone size={17} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>{t('hub.noticeTitle')}: </strong>
            <span>{summary.announcement.text}</span>
          </div>
        </div>
      )}

      {/* Modular Service Cards Grid */}
      <section className="hub-grid">
        {summary.modules.map((mod) => {
          const cardContent = (
            <div className="stack-xs" style={{ height: '100%' }}>
              <div className="row-between" style={{ gap: 8 }}>
                <span className="hub-module-icon">
                  <ModuleIcon name={mod.icon} />
                </span>
                {renderModuleBadge(mod)}
              </div>
              <div className="row-between" style={{ marginTop: 6, gap: 6 }}>
                <span style={{ fontWeight: 700, fontSize: 16.5 }}>{t(mod.titleKey)}</span>
                {!mod.comingSoon && <ArrowLeft size={15} color="var(--primary)" />}
              </div>
              <p style={{ margin: 0, fontSize: 13.5, color: 'var(--ink-muted)', lineHeight: 1.45 }}>
                {t(mod.descriptionKey)}
              </p>
            </div>
          );

          if (mod.comingSoon) {
            return (
              <div key={mod.id} className="card hub-module-card hub-module-disabled">
                {cardContent}
              </div>
            );
          }

          return (
            <Link key={mod.id} href={mod.href} className="card hub-module-card">
              {cardContent}
            </Link>
          );
        })}
      </section>
    </div>
  );
}
