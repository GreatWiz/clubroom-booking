'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Battery,
  Check,
  X,
  RefreshCw,
  ExternalLink,
  Camera,
  Plus,
  Trash2,
  ShieldAlert,
  Wifi,
  WifiOff,
  Save,
  Play,
  FileText,
  Upload,
  RotateCcw,
  BarChart3,
  Download,
  AlertTriangle,
  Package,
  CheckCircle2,
} from 'lucide-react';
import type {
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  Resident,
  ResourceLoan,
  UsageStatsBundle,
} from '@/lib/types';
import type { NukiLockHealth } from '@/lib/nuki/client';
import { apiFetch, resolvePhotoSrc, resolveRulesPdfUrl } from '@/lib/client/api';
import {
  FRIDGE_KOSHER_TAG_HE,
  NUKI_MODE_HE,
  RESIDENT_STATUS_HE,
  RESOURCE_LOAN_STATUS_HE,
  REVIEW_STATUS_HE,
  ROLE_HE,
  STAGE_HE,
} from '@/lib/i18n/he';
import { DEFAULT_TEXTS, TEXT_GROUP_LABELS } from '@/lib/i18n/texts';
import { formatBookingTimeRange } from '@/lib/bookings/rules';
import { ABUSE_SIGNAL_LABELS_HE, formatStatsAsCsv } from '@/lib/stats/usage-stats';
import { useTexts } from '@/components/TextsContext';
import { AdminRegistrySection } from '@/components/AdminRegistrySection';

type AdminTab =
  | 'overview'
  | 'resources'
  | 'requests'
  | 'provisioning'
  | 'directory'
  | 'stats'
  | 'inspections'
  | 'rules_photos'
  | 'texts'
  | 'settings';
type StatsWindow = 'last30d' | 'last90d' | 'allTime';

interface AdminOverviewData {
  demoMode: boolean;
  spreadsheetUrl: string | null;
  settings: BuildingSettings;
  residents: Resident[];
  bookings: Booking[];
  resourceLoans?: ResourceLoan[];
  resourceCounts?: {
    active: number;
    overdue: number;
  };
  checkpoints: PhotoCheckpoint[];
  photos: InspectionPhoto[];
  auditLogs: AuditLogEntry[];
  lockHealth: NukiLockHealth;
  stats?: UsageStatsBundle;
  registryCounts?: {
    pendingRequests: number;
    pendingProvisioning: number;
  };
}

const VALID_ADMIN_TABS: AdminTab[] = [
  'overview',
  'resources',
  'requests',
  'provisioning',
  'directory',
  'stats',
  'inspections',
  'rules_photos',
  'texts',
  'settings',
];

export default function AdminDashboardPage() {
  const { t, texts: liveTexts, refreshTexts } = useTexts();
  const [tab, setTab] = useState<AdminTab>('overview');
  const [statsWindow, setStatsWindow] = useState<StatsWindow>('last30d');
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);

  const [editCheckpoints, setEditCheckpoints] = useState<PhotoCheckpoint[]>([]);
  const [editSettings, setEditSettings] = useState<BuildingSettings | null>(null);
  const [selectedBookingId, setSelectedBookingId] = useState<string>('');
  const [pdfVersion, setPdfVersion] = useState(0);
  const [loadedAtMs, setLoadedAtMs] = useState<number>(0);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const tabRefs = useRef<Partial<Record<AdminTab, HTMLButtonElement | null>>>({});

  // Externalized texts editor state
  const [editTexts, setEditTexts] = useState<Record<string, string>>(DEFAULT_TEXTS);
  const [textQuery, setTextQuery] = useState('');

  // New resident form
  const [newResName, setNewResName] = useState('');
  const [newResApt, setNewResApt] = useState('');
  const [newResEmail, setNewResEmail] = useState('');
  const [newResPhone, setNewResPhone] = useState('');
  const [newResRole, setNewResRole] = useState<'resident' | 'admin'>('resident');

  const load = useCallback(async () => {
    try {
      const [res, textsRes] = await Promise.all([
        apiFetch('/api/admin/overview', { cache: 'no-store' }),
        apiFetch('/api/texts', { cache: 'no-store' }),
      ]);
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'נדרשת הרשאת ועד הבית.');
        return;
      }
      setData(json);
      setLoadedAtMs(Date.now());
      setEditCheckpoints(json.checkpoints || []);
      setEditSettings(json.settings);
      setSelectedBookingId((prev) => prev || json.bookings?.[0]?.booking_id || '');
      if (textsRes.ok) {
        const tJson = await textsRes.json();
        if (tJson?.texts) setEditTexts(tJson.texts);
      }
    } catch {
      setError('טעינת מסך ועד הבית נכשלה.');
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      if (typeof window !== 'undefined') {
        const sp = new URLSearchParams(window.location.search);
        const qTab = sp.get('tab') as AdminTab | null;
        const qBooking = sp.get('booking');
        if (qTab && VALID_ADMIN_TABS.includes(qTab)) setTab(qTab);
        if (qBooking) setSelectedBookingId(qBooking);
      }
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, [load]);

  useEffect(() => {
    tabRefs.current[tab]?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [tab, data]);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  }

  async function handleDecision(bookingId: string, action: 'approve' | 'reject') {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/bookings/${bookingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (res.ok) {
        showToast(action === 'approve' ? 'ההזמנה אושרה ומפתח Nuki הונפק.' : 'ההזמנה נדחתה.');
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRetryNuki(bookingId: string) {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/admin/retry-key/${bookingId}`, { method: 'POST' });
      const json = await res.json();
      if (res.ok) {
        showToast('מפתח Nuki הונפק מחדש ונשלח לדייר.');
        await load();
      } else {
        showToast(`ניסיון חוזר נכשל: ${json.error}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRunCron() {
    setBusy(true);
    try {
      const res = await apiFetch('/api/cron/sync', { method: 'POST' });
      const json = await res.json();
      if (res.ok) {
        const s = json.summary;
        showToast(
          `הסנכרון הושלם: ${s.scheduledInvitesIssued} הזמנות Nuki, ${s.postBookingRemindersSent} תזכורות יציאה, ${s.overduePhotosFlagged} התראות איחור, ${s.leaseWarningsSent ?? 0} תזכורות שכירות, ${s.proofsPurged ?? 0} אסמכתאות נמחקו, ${s.resourceNukiIssued ?? 0} קודי ציוד, ${s.resourceOverdueAlertsSent ?? 0} התראות החזרת ציוד.`
        );
        await load();
      } else {
        showToast(json.error || 'הרצת הסנכרון נכשלה.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleResourceLoanAction(loanId: string, action: 'cancel' | 'mark_returned') {
    if (action === 'cancel' && !confirm('לבטל את השאלת הציוד/המקרר?')) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/resources/${loanId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (res.ok) {
        showToast(action === 'mark_returned' ? 'סומן כהוחזר / פונה בהצלחה.' : 'ההשאלה בוטלה.');
        await load();
      } else {
        showToast(json.error || 'הפעולה נכשלה.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadRulesPdf(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch('/api/rules-pdf', { method: 'POST', body: fd });
      const json = await res.json();
      if (res.ok) {
        setPdfVersion(Date.now());
        showToast(`קובץ התקנון "${file.name}" הועלה בהצלחה ויוצג לדיירים לפני הזמנה.`);
        await load();
      } else {
        showToast(json.error || 'העלאת ה-PDF נכשלה.');
      }
    } finally {
      setBusy(false);
      if (pdfInputRef.current) pdfInputRef.current.value = '';
    }
  }

  async function handleRemoveRulesPdf() {
    if (!confirm('להסיר את קובץ ה-PDF ולהציג במקום זאת תקנון טקסטואלי רגיל?')) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/rules-pdf', { method: 'DELETE' });
      if (res.ok) {
        setPdfVersion(Date.now());
        showToast('קובץ ה-PDF הוסר — מוצג כעת תקנון טקסט.');
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCheckpoints() {
    setBusy(true);
    try {
      const res = await apiFetch('/api/checkpoints', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ checkpoints: editCheckpoints }),
      });
      if (res.ok) {
        showToast('נקודות הצילום נשמרו בהצלחה.');
        await load();
      } else {
        const json = await res.json();
        showToast(json.error || 'שמירת נקודות הצילום נכשלה.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveTexts() {
    setBusy(true);
    try {
      const res = await apiFetch('/api/texts', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: editTexts }),
      });
      if (res.ok) {
        await refreshTexts();
        showToast('כל הטקסטים עודכנו ונשמרו בהצלחה!');
      } else {
        const json = await res.json();
        showToast(json.error || 'שמירת הטקסטים נכשלה.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleResetTexts() {
    if (!confirm('לאפס את כל הטקסטים לברירת המחדל מקובץ config/texts.he.json?')) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/texts', { method: 'DELETE' });
      if (res.ok) {
        setEditTexts({ ...DEFAULT_TEXTS });
        await refreshTexts();
        showToast('הטקסטים אופסו לברירת המחדל.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!editSettings) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/overview', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'settings', settings: editSettings }),
      });
      if (res.ok) {
        showToast('הגדרות הבניין ו-Nuki עודכנו.');
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAddResident(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiFetch('/api/admin/overview', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'resident',
          resident: {
            resident_id: `RES-${Date.now().toString().slice(-5)}`,
            full_name: newResName,
            apartment: newResApt,
            email: newResEmail,
            phone_e164: newResPhone,
            role: newResRole,
            status: 'active',
            preferred_channel: 'email',
            notes: '',
          },
        }),
      });
      if (res.ok) {
        setNewResName('');
        setNewResApt('');
        setNewResEmail('');
        setNewResPhone('');
        showToast('הדייר נוסף בהצלחה.');
        await load();
      }
    } finally {
      setBusy(false);
    }
  }

  async function handlePhotoVerdict(photoId: string, verdict: 'ok' | 'issue_flagged') {
    await apiFetch(`/api/photos/${photoId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ admin_review_status: verdict }),
    });
    await load();
  }

  const groupedTexts = useMemo(() => {
    const q = textQuery.trim().toLowerCase();
    const groups = new Map<string, Array<[string, string]>>();
    for (const key of Object.keys(DEFAULT_TEXTS)) {
      const val = editTexts[key] ?? (liveTexts[key] ?? '');
      if (q && !key.toLowerCase().includes(q) && !val.toLowerCase().includes(q)) continue;
      const prefix = key.split('.')[0];
      const arr = groups.get(prefix) ?? [];
      arr.push([key, val]);
      groups.set(prefix, arr);
    }
    return Array.from(groups.entries());
  }, [editTexts, liveTexts, textQuery]);

  if (error) {
    return (
      <div className="card stack-md" style={{ maxWidth: 440, margin: '36px auto', textAlign: 'center' }}>
        <div className="alert alert-error">{error}</div>
        <Link href="/login" className="btn btn-primary">
          {t('nav.login')}
        </Link>
      </div>
    );
  }

  if (!data || !editSettings) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
        {t('app.loading')}
      </div>
    );
  }

  const pendingBookings = data.bookings.filter((b) => b.status === 'pending');
  const failedNukiBookings = data.bookings.filter((b) => b.nuki_status === 'failed');
  const overdueBookings = data.bookings.filter((b) => b.after_photos_status === 'overdue');
  const selectedBooking = data.bookings.find((b) => b.booking_id === selectedBookingId);
  const selectedPhotos = data.photos.filter((p) => p.booking_id === selectedBookingId);
  const pdfUrl = resolveRulesPdfUrl(pdfVersion);
  const activeStatsReport = data.stats?.[statsWindow] ?? null;
  const flaggedCount30d = data.stats?.last30d.summary.flaggedApartmentsCount ?? 0;

  function handleDownloadStatsCsv() {
    if (!activeStatsReport) return;
    const csv = formatStatsAsCsv(activeStatsReport);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clubroom-stats-${statsWindow}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="stack-md">
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('admin.title')}</h1>
          <p className="page-subtitle">{t('admin.subtitle')}</p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={handleRunCron}>
            <Play size={14} /> {t('admin.runSync')}
          </button>
          {data.spreadsheetUrl && (
            <a
              href={data.spreadsheetUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary btn-sm"
            >
              <ExternalLink size={14} /> {t('admin.openSheet')}
            </a>
          )}
        </div>
      </div>

      {toast && <div className="alert alert-info">{toast}</div>}

      {/* Compact Nuki Lock Status Strip */}
      <div className="card row-between" style={{ padding: '10px 14px', gap: 8 }}>
        <div className="row" style={{ gap: 8 }}>
          {data.lockHealth.online ? (
            <Wifi size={16} color="var(--success)" />
          ) : (
            <WifiOff size={16} color="var(--danger)" />
          )}
          <strong style={{ fontSize: 13.5 }}>{data.lockHealth.name}</strong>
          {!data.lockHealth.online && <span className="badge badge-failed">לא מקוון</span>}
          {data.settings.nuki_mode === 'keypad_pin' && !data.lockHealth.keypadPaired && (
            <span className="badge badge-failed">ללא קודן</span>
          )}
          <span className="badge badge-neutral">{NUKI_MODE_HE[data.settings.nuki_mode]}</span>
          <span style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
            {data.lockHealth.activeAuthCount} קודים פעילים
          </span>
        </div>
        {data.lockHealth.batteryCharge !== null && (
          <span className={`badge ${data.lockHealth.batteryCritical ? 'badge-failed' : 'badge-ok'}`}>
            <Battery size={13} /> {data.lockHealth.batteryCharge}%
          </span>
        )}
      </div>

      {/* Unified Committee Console Tabs (Club Room + Resources + Building Registry & PalGate) */}
      <div className="tabs" aria-label="לשוניות ניהול">
        {(
          [
            ['overview', t('admin.tabBookings', { count: pendingBookings.length })],
            [
              'resources',
              (data.resourceCounts?.overdue ?? 0) > 0
                ? `${t('admin.tabResources')} (${data.resourceCounts!.overdue} באיחור)`
                : (data.resourceCounts?.active ?? 0) > 0
                  ? `${t('admin.tabResources')} (${data.resourceCounts!.active})`
                  : t('admin.tabResources'),
            ],
            [
              'requests',
              (data.registryCounts?.pendingRequests ?? 0) > 0
                ? `בקשות רישום וגישות (${data.registryCounts!.pendingRequests})`
                : 'בקשות רישום וגישות',
            ],
            [
              'provisioning',
              (data.registryCounts?.pendingProvisioning ?? 0) > 0
                ? `תור PalGate ואינטרקום (${data.registryCounts!.pendingProvisioning})`
                : 'תור PalGate ואינטרקום',
            ],
            ['directory', 'דירות ודיירים'],
            [
              'stats',
              flaggedCount30d > 0
                ? `${t('admin.tabStats')} (${flaggedCount30d})`
                : t('admin.tabStats'),
            ],
            ['inspections', t('admin.tabInspections', { count: overdueBookings.length })],
            ['rules_photos', t('admin.tabRulesPhotos')],
            ['texts', t('admin.tabTexts')],
            ['settings', t('admin.tabSettings')],
          ] as Array<[AdminTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            ref={(el) => {
              tabRefs.current[key] = el;
            }}
            type="button"
            aria-current={tab === key ? 'page' : undefined}
            className={`tab-btn ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* RESOURCES TAB: CHAIRS & FRIDGE */}
      {tab === 'resources' && (
        <section className="card stack-md">
          <div className="row-between">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>
                <Package size={18} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
                מעקב השאלת כיסאות ושימוש במקרר
              </h2>
              <p className="page-subtitle">
                מלאי כיסאות: {data.settings.chairs_total_inventory} (שמור למועדון:{' '}
                {data.settings.chairs_reserved_for_clubroom}) · מקומות מקרר:{' '}
                {data.settings.fridge_max_concurrent_slots} ·{' '}
                {data.settings.resource_nuki_access_enabled && data.settings.nuki_mode === 'keypad_pin'
                  ? `קוד Nuki זמני פעיל (${data.settings.resource_nuki_window_minutes} דק׳)`
                  : 'מסירה ידנית (ללא קוד Nuki)'}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setTab('settings')}
            >
              הגדרות מלאי ו-Nuki
            </button>
          </div>

          {(data.resourceLoans ?? []).length === 0 ? (
            <div className="card-subtle" style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
              אין עדיין השאלות כיסאות או שריוני מקרר.
            </div>
          ) : (
            <div className="stack-sm">
              {[...(data.resourceLoans ?? [])]
                .sort((a, b) => {
                  const aActive = a.status === 'confirmed' || a.status === 'pending';
                  const bActive = b.status === 'confirmed' || b.status === 'pending';
                  const aOverdue = aActive && loadedAtMs > 0 && Date.parse(a.end_iso) < loadedAtMs;
                  const bOverdue = bActive && loadedAtMs > 0 && Date.parse(b.end_iso) < loadedAtMs;
                  if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;
                  if (aActive !== bActive) return aActive ? -1 : 1;
                  return b.start_iso.localeCompare(a.start_iso);
                })
                .map((loan) => {
                  const active = loan.status === 'confirmed' || loan.status === 'pending';
                  const overdue = active && loadedAtMs > 0 && Date.parse(loan.end_iso) < loadedAtMs;
                  return (
                    <div
                      key={loan.loan_id}
                      className="card-subtle row-between"
                      style={
                        overdue
                          ? { borderColor: 'var(--danger)', background: 'rgba(185, 28, 28, 0.05)' }
                          : undefined
                      }
                    >
                      <div className="stack-xs">
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <strong>
                            דירה {loan.apartment} · {loan.resident_name}
                          </strong>
                          <span className="badge badge-neutral">
                            {loan.resource_type === 'chairs'
                              ? `${loan.quantity} כיסאות`
                              : `מקרר (${FRIDGE_KOSHER_TAG_HE[loan.kosher_tag] || 'כללי'})`}
                          </span>
                          <span
                            className={`badge ${
                              overdue
                                ? 'badge-failed'
                                : loan.status === 'confirmed'
                                  ? 'badge-confirmed'
                                  : loan.status === 'returned'
                                    ? 'badge-ok'
                                    : 'badge-neutral'
                            }`}
                          >
                            {overdue ? 'באיחור להחזרה!' : RESOURCE_LOAN_STATUS_HE[loan.status]}
                          </span>
                        </div>
                        <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                          <span className="mono ltr">
                            {loan.pickup_date} {loan.pickup_time} → {loan.return_date} {loan.return_time}
                          </span>
                          {(loan.nuki_pickup_status !== 'not_required' ||
                            loan.nuki_return_status !== 'not_required') && (
                            <span>
                              {' '}
                              · Nuki איסוף: {t(`status.nuki.${loan.nuki_pickup_status}`)} / החזרה:{' '}
                              {t(`status.nuki.${loan.nuki_return_status}`)}
                            </span>
                          )}
                          {loan.returned_at && (
                            <span>
                              {' '}
                              · הוחזר ב-
                              <span className="mono ltr">
                                {new Date(loan.returned_at).toLocaleString('he-IL', {
                                  dateStyle: 'short',
                                  timeStyle: 'short',
                                })}
                              </span>
                            </span>
                          )}
                        </div>
                        {loan.notes && (
                          <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                            הערת דייר: {loan.notes}
                          </div>
                        )}
                        {loan.admin_notes && (
                          <div
                            className="alert alert-warn"
                            style={{ padding: '6px 10px', fontSize: 12.5, marginTop: 4 }}
                          >
                            <strong>הערת ועד / מערכת: </strong>
                            {loan.admin_notes}
                          </div>
                        )}
                      </div>

                      {active && (
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => handleResourceLoanAction(loan.loan_id, 'mark_returned')}
                          >
                            <CheckCircle2 size={14} /> סמן כהוחזר
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={busy}
                            onClick={() => handleResourceLoanAction(loan.loan_id, 'cancel')}
                          >
                            <X size={14} /> בטל
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>
          )}
        </section>
      )}

      {/* REGISTRY & PALGATE TABS */}
      {(tab === 'requests' || tab === 'provisioning' || tab === 'directory') && (
        <AdminRegistrySection subTab={tab} onToast={showToast} onChanged={load} />
      )}

      {/* TAB 1: BOOKINGS & APPROVALS */}
      {tab === 'overview' && (
        <div className="stack-md">
          {pendingBookings.length > 0 && (
            <section className="card stack-md">
              <h2 style={{ margin: 0, fontSize: 18 }}>ממתינות לאישור</h2>
              {pendingBookings.map((b) => (
                <div key={b.booking_id} className="card-subtle row-between">
                  <div>
                    <strong>
                      דירה {b.apartment} · {b.resident_name}
                    </strong>
                    <div className="mono ltr" style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      {b.date} · {formatBookingTimeRange(b)}
                    </div>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => handleDecision(b.booking_id, 'approve')}
                    >
                      <Check size={14} /> אישור
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busy}
                      onClick={() => handleDecision(b.booking_id, 'reject')}
                    >
                      <X size={14} /> דחייה
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}

          {failedNukiBookings.length > 0 && (
            <section className="card stack-md">
              <h2 style={{ margin: 0, fontSize: 18, color: 'var(--danger)' }}>
                <ShieldAlert size={18} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
                הנפקות Nuki לניסיון חוזר
              </h2>
              {failedNukiBookings.map((b) => (
                <div key={b.booking_id} className="card-subtle row-between">
                  <div>
                    <strong>דירה {b.apartment}</strong> · <span className="ltr">{b.date}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-accent btn-sm"
                    disabled={busy}
                    onClick={() => handleRetryNuki(b.booking_id)}
                  >
                    <RefreshCw size={14} /> הנפק קוד מחדש
                  </button>
                </div>
              ))}
            </section>
          )}

          <section className="card stack-md">
            <h2 style={{ margin: 0, fontSize: 18 }}>כל ההזמנות</h2>
            <div className="stack-sm">
              {data.bookings.map((b) => (
                <div key={b.booking_id} className="card-subtle row-between">
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <strong>דירה {b.apartment}</strong>
                      <span>{b.resident_name}</span>
                      <span className={`badge badge-${b.status}`}>
                        {t(`status.booking.${b.status}`)}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 4 }}>
                      <span className="mono ltr">
                        {b.date} · {formatBookingTimeRange(b)}
                      </span>{' '}
                      · Nuki: {t(`status.nuki.${b.nuki_status}`)}
                      {b.nuki_access_code ? (
                        <span className="mono ltr"> ({b.nuki_access_code})</span>
                      ) : (
                        ''
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSelectedBookingId(b.booking_id);
                      setTab('inspections');
                    }}
                  >
                    <Camera size={14} /> צילומים
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: USAGE STATS & ABUSE MONITORING */}
      {tab === 'stats' && activeStatsReport && (
        <div className="stack-md">
          <section className="card stack-md">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0, fontSize: 18 }}>
                  <BarChart3 size={18} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
                  {t('admin.statsTitle')}
                </h2>
                <p className="page-subtitle">{t('admin.statsSubtitle')}</p>
              </div>
              <div className="row">
                {(
                  [
                    ['last30d', '30 ימים'],
                    ['last90d', '90 ימים'],
                    ['allTime', 'כל הזמן'],
                  ] as Array<[StatsWindow, string]>
                ).map(([wKey, wLabel]) => (
                  <button
                    key={wKey}
                    type="button"
                    className={`btn btn-sm ${statsWindow === wKey ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => setStatsWindow(wKey)}
                  >
                    {wLabel}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleDownloadStatsCsv}
                >
                  <Download size={14} /> {t('admin.statsExportCsv')}
                </button>
              </div>
            </div>

            <div className="kpi-grid">
              <div className="kpi-card">
                <span className="kpi-label">סה״כ הזמנות</span>
                <span className="kpi-value">{activeStatsReport.summary.totalBookings}</span>
                <span className="kpi-sub">
                  {activeStatsReport.summary.activeNow} פעילות כרגע
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">ביטולים</span>
                <span className="kpi-value">{activeStatsReport.summary.cancelled}</span>
                <span className="kpi-sub">
                  {activeStatsReport.summary.cancellationRatePct}% מהזמנות ·{' '}
                  {activeStatsReport.summary.lateCancellations} ברגע האחרון
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">הזמנות בהתראה קצרה</span>
                <span className="kpi-value">{activeStatsReport.summary.shortNoticeBookings}</span>
                <span className="kpi-sub">
                  עד {data.settings.short_notice_window_days} ימים קדימה
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">שעות שימוש</span>
                <span className="kpi-value">{activeStatsReport.summary.totalHoursBooked}</span>
                <span className="kpi-sub">
                  {activeStatsReport.summary.confirmedOrCompleted} הזמנות מאושרות/הסתיימו
                </span>
              </div>
              <div className="kpi-card">
                <span className="kpi-label">דירות לבדיקה</span>
                <span
                  className="kpi-value"
                  style={{
                    color:
                      activeStatsReport.summary.flaggedApartmentsCount > 0
                        ? 'var(--danger)'
                        : 'var(--success)',
                  }}
                >
                  {activeStatsReport.summary.flaggedApartmentsCount}
                </span>
                <span className="kpi-sub">
                  {activeStatsReport.summary.overduePhotos} צילומים באיחור ·{' '}
                  {activeStatsReport.summary.flaggedPhotos} דווחו כבעיה
                </span>
              </div>
            </div>

            {activeStatsReport.summary.flaggedApartmentsCount > 0 && (
              <div className="alert alert-warn">
                <AlertTriangle size={16} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
                זוהו {activeStatsReport.summary.flaggedApartmentsCount} דירות עם דפוס חריג בטווח
                הנבחר (ביטולים תכופים, ביטולים ברגע האחרון, שימוש חוזר בהתראה קצרה או חריגות
                צילום).
              </div>
            )}

            <div className="stats-table-wrap">
              <table className="stats-table">
                <thead>
                  <tr>
                    <th>דירה ודיירים</th>
                    <th>פעילות כרגע</th>
                    <th>הזמנות</th>
                    <th>התראה קצרה</th>
                    <th>ביטולים</th>
                    <th>ברגע האחרון</th>
                    <th>שעות</th>
                    <th>צילומים</th>
                    <th>בקרה</th>
                  </tr>
                </thead>
                <tbody>
                  {activeStatsReport.apartments.map((apt) => (
                    <tr
                      key={apt.apartment}
                      className={apt.abuseSignals.length > 0 ? 'row-flagged' : undefined}
                    >
                      <td>
                        <strong>דירה {apt.apartment}</strong>
                        <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                          {apt.residentNames.join(', ') || '—'}
                        </div>
                      </td>
                      <td>{apt.activeBookings}</td>
                      <td>
                        <strong>{apt.totalBookings}</strong>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                          {apt.confirmedOrCompleted} אושרו
                        </div>
                      </td>
                      <td>{apt.shortNoticeBookings}</td>
                      <td>
                        {apt.cancelled}
                        {apt.totalBookings > 0 && (
                          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                            {' '}
                            ({apt.cancellationRatePct}%)
                          </span>
                        )}
                      </td>
                      <td>{apt.lateCancellations}</td>
                      <td>{apt.totalHours}</td>
                      <td>
                        {apt.overduePhotos > 0 || apt.flaggedPhotos > 0 ? (
                          <span className="badge badge-failed">
                            {apt.overduePhotos} איחור / {apt.flaggedPhotos} בעיות
                          </span>
                        ) : (
                          <span style={{ color: 'var(--ink-soft)' }}>תקין</span>
                        )}
                      </td>
                      <td>
                        {apt.abuseSignals.length > 0 ? (
                          <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                            {apt.abuseSignals.map((sig) => (
                              <span key={sig} className="badge badge-failed">
                                {ABUSE_SIGNAL_LABELS_HE[sig]}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="badge badge-ok">תקין</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card stack-md">
            <h2 style={{ margin: 0, fontSize: 18 }}>יומן פעילות אחרונה (Audit Log)</h2>
            <div className="stack-sm">
              {data.auditLogs.slice(0, 25).map((entry, idx) => (
                <div key={`${entry.timestamp}-${idx}`} className="card-subtle row-between">
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <strong className="mono" style={{ fontSize: 12.5 }}>
                        {entry.action}
                      </strong>
                      {entry.booking_id && (
                        <span className="mono ltr" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                          {entry.booking_id}
                        </span>
                      )}
                      <span
                        className={`badge ${
                          entry.status === 'error'
                            ? 'badge-failed'
                            : entry.status === 'warn'
                              ? 'badge-pending'
                              : 'badge-ok'
                        }`}
                      >
                        {entry.status}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 3 }}>
                      {entry.details}
                    </div>
                  </div>
                  <span className="mono ltr" style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
                    {entry.timestamp.slice(0, 16).replace('T', ' ')}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: IN-APP PHOTO INSPECTIONS */}
      {tab === 'inspections' && (
        <div className="card stack-md">
          <div className="row-between">
            <h2 style={{ margin: 0, fontSize: 18 }}>בדיקת צילומי לפני ואחרי</h2>
            <select
              className="select"
              style={{ maxWidth: 320 }}
              value={selectedBookingId}
              onChange={(e) => setSelectedBookingId(e.target.value)}
            >
              {data.bookings.map((b) => (
                <option key={b.booking_id} value={b.booking_id}>
                  {b.date} · דירה {b.apartment} ({b.resident_name})
                </option>
              ))}
            </select>
          </div>

          {selectedBooking && (
            <div className="row" style={{ fontSize: 13 }}>
              <span>
                לפני:{' '}
                <span className={`badge badge-${selectedBooking.before_photos_status}`}>
                  {t(`status.photo.${selectedBooking.before_photos_status}`)}
                </span>
              </span>
              <span>
                אחרי:{' '}
                <span className={`badge badge-${selectedBooking.after_photos_status}`}>
                  {t(`status.photo.${selectedBooking.after_photos_status}`)}
                </span>
              </span>
            </div>
          )}

          {data.checkpoints.map((cp) => {
            const before = selectedPhotos.find(
              (p) => p.checkpoint_id === cp.checkpoint_id && p.stage === 'before'
            );
            const after = selectedPhotos.find(
              (p) => p.checkpoint_id === cp.checkpoint_id && p.stage === 'after'
            );
            return (
              <div key={cp.checkpoint_id} className="card-subtle stack-sm">
                <div className="row-between">
                  <strong>{cp.label}</strong>
                  <span className="badge badge-neutral">{STAGE_HE[cp.stage]}</span>
                </div>
                <div className="compare-grid">
                  {(['before', 'after'] as const).map((st) => {
                    const ph = st === 'before' ? before : after;
                    return (
                      <div key={st} className="stack-sm">
                        <div className="row-between" style={{ fontSize: 12.5 }}>
                          <strong style={{ color: 'var(--ink-muted)' }}>
                            {st === 'before' ? 'לפני' : 'אחרי'}
                          </strong>
                          {ph && (
                            <span className={`badge badge-${ph.admin_review_status}`}>
                              {REVIEW_STATUS_HE[ph.admin_review_status]}
                            </span>
                          )}
                        </div>
                        {ph ? (
                          <>
                            <div className="photo-frame">
                              <img src={resolvePhotoSrc(ph.photo_id)} alt={cp.label} />
                            </div>
                            {ph.resident_note && (
                              <div className="alert alert-warn" style={{ padding: '8px 10px' }}>
                                הערה: {ph.resident_note}
                              </div>
                            )}
                            <div className="row">
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => handlePhotoVerdict(ph.photo_id, 'ok')}
                              >
                                <Check size={13} /> תקין
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => handlePhotoVerdict(ph.photo_id, 'issue_flagged')}
                              >
                                דווח בעיה
                              </button>
                            </div>
                          </>
                        ) : (
                          <div
                            className="photo-frame"
                            style={{ color: 'var(--ink-soft)', fontSize: 13 }}
                          >
                            טרם הועלה
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 3: RULES PDF + CONFIGURABLE PHOTO CHECKPOINTS */}
      {tab === 'rules_photos' && (
        <div className="stack-md">
          {/* Rules PDF Upload & Preview */}
          <section className="card stack-md">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0, fontSize: 18 }}>{t('admin.rulesPdfSectionTitle')}</h2>
                <p className="page-subtitle">{t('admin.rulesPdfSectionSub')}</p>
              </div>
              <div className="row">
                <input
                  ref={pdfInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  style={{ display: 'none' }}
                  onChange={(e) => handleUploadRulesPdf(e.target.files?.[0])}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => pdfInputRef.current?.click()}
                >
                  <Upload size={14} /> {t('admin.uploadPdfBtn')}
                </button>
                {data.settings.rules_pdf_enabled && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={handleRemoveRulesPdf}
                  >
                    <Trash2 size={14} /> {t('admin.removePdfBtn')}
                  </button>
                )}
              </div>
            </div>

            {data.settings.rules_pdf_enabled ? (
              <div className="stack-sm">
                <div className="row-between card-subtle">
                  <div className="row" style={{ gap: 8 }}>
                    <FileText size={16} color="var(--primary)" />
                    <strong>{data.settings.rules_pdf_filename}</strong>
                    <span className="badge badge-ok">פעיל ומוצג לדיירים</span>
                  </div>
                  <a
                    href={pdfUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    <ExternalLink size={13} /> {t('order.rulesPdfOpenFull')}
                  </a>
                </div>
                <iframe
                  src={`${pdfUrl}#toolbar=0&view=FitH`}
                  title={t('admin.rulesPdfSectionTitle')}
                  className="pdf-frame"
                />
              </div>
            ) : (
              <div className="alert alert-warn">
                לא מוגדר קובץ PDF פעיל כרגע — הדיירים רואים את התקנון הטקסטואלי מלשונית ההגדרות.
              </div>
            )}
          </section>

          {/* Configurable Photo Checkpoints */}
          <section className="card stack-md">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0, fontSize: 18 }}>נקודות הצילום באשף</h2>
                <p className="page-subtitle">
                  המקומות שהדיירים מצלמים בכניסה וביציאה מהמועדון.
                </p>
              </div>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setEditCheckpoints((prev) => [
                      ...prev,
                      {
                        checkpoint_id: `CHK-${Date.now().toString().slice(-4)}`,
                        label: 'אזור חדש',
                        instructions: 'צלמו תמונה ברורה של האזור.',
                        example_photo_url: '',
                        stage: 'both',
                        required: true,
                        sort_order: prev.length + 1,
                        active: true,
                      },
                    ])
                  }
                >
                  <Plus size={14} /> הוסף נקודה
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={handleSaveCheckpoints}
                >
                  <Save size={14} /> שמור נקודות
                </button>
              </div>
            </div>

            <div className="stack-sm">
              {editCheckpoints.map((cp, idx) => (
                <div key={cp.checkpoint_id} className="card-subtle stack-sm">
                  <div className="form-grid-2">
                    <div className="field">
                      <label className="label">שם המקום</label>
                      <input
                        className="input"
                        value={cp.label}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditCheckpoints((list) =>
                            list.map((c, i) => (i === idx ? { ...c, label: val } : c))
                          );
                        }}
                      />
                    </div>
                    <div className="field">
                      <label className="label">מתי לבקש צילום</label>
                      <select
                        className="select"
                        value={cp.stage}
                        onChange={(e) => {
                          const val = e.target.value as PhotoCheckpoint['stage'];
                          setEditCheckpoints((list) =>
                            list.map((c, i) => (i === idx ? { ...c, stage: val } : c))
                          );
                        }}
                      >
                        <option value="both">לפני ואחרי</option>
                        <option value="before">לפני בלבד</option>
                        <option value="after">אחרי בלבד</option>
                        <option value="booking">בטופס ההזמנה</option>
                      </select>
                    </div>
                  </div>
                  <input
                    className="input"
                    value={cp.instructions}
                    placeholder="הנחיה קצרה לדייר/ת"
                    onChange={(e) => {
                      const val = e.target.value;
                      setEditCheckpoints((list) =>
                        list.map((c, i) => (i === idx ? { ...c, instructions: val } : c))
                      );
                    }}
                  />
                  <div className="row-between">
                    <div className="row">
                      <label className="row" style={{ fontSize: 13, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={cp.required}
                          onChange={(e) =>
                            setEditCheckpoints((list) =>
                              list.map((c, i) => (i === idx ? { ...c, required: e.target.checked } : c))
                            )
                          }
                        />
                        <span>חובה</span>
                      </label>
                      <label className="row" style={{ fontSize: 13, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={cp.active}
                          onChange={(e) =>
                            setEditCheckpoints((list) =>
                              list.map((c, i) => (i === idx ? { ...c, active: e.target.checked } : c))
                            )
                          }
                        />
                        <span>פעיל</span>
                      </label>
                    </div>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setEditCheckpoints((list) => list.filter((_, i) => i !== idx))}
                    >
                      <Trash2 size={13} /> הסר
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: EXTERNALIZED TEXTS EDITOR */}
      {tab === 'texts' && (
        <div className="card stack-md">
          <div className="row-between">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{t('admin.textsSectionTitle')}</h2>
              <p className="page-subtitle">{t('admin.textsSectionSub')}</p>
            </div>
            <div className="row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={handleResetTexts}
              >
                <RotateCcw size={14} /> {t('admin.textsResetBtn')}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={handleSaveTexts}
              >
                <Save size={14} /> {t('admin.textsSaveBtn')}
              </button>
            </div>
          </div>

          <input
            className="input"
            placeholder={t('admin.textsSearchPlaceholder')}
            value={textQuery}
            onChange={(e) => setTextQuery(e.target.value)}
          />

          <div className="stack-md">
            {groupedTexts.map(([group, entries]) => (
              <div key={group} className="card-subtle stack-sm">
                <strong style={{ color: 'var(--primary)', fontSize: 14 }}>
                  {TEXT_GROUP_LABELS[group] || group}
                </strong>
                {entries.map(([key, val]) => (
                  <div key={key} className="field" style={{ gap: 4 }}>
                    <label className="mono ltr" style={{ fontSize: 11.5, color: 'var(--ink-soft)', textAlign: 'right' }}>
                      {key}
                    </label>
                    <input
                      className="input"
                      style={{ padding: '8px 10px', fontSize: 14 }}
                      value={val}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setEditTexts((prev) => ({ ...prev, [key]: nextVal }));
                      }}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 5: SETTINGS & RESIDENTS */}
      {tab === 'settings' && (
        <div className="stack-md">
          <form onSubmit={handleSaveSettings} className="card stack-md">
            <h2 style={{ margin: 0, fontSize: 18 }}>חוקי הבניין ו-Nuki</h2>

            <div className="form-grid-2">
              <div className="field">
                <label className="label">שם הבניין</label>
                <input
                  className="input"
                  value={editSettings.building_name}
                  onChange={(e) =>
                    setEditSettings({ ...editSettings, building_name: e.target.value })
                  }
                />
              </div>

              <div className="field">
                <label className="label">שיטת מפתח Nuki</label>
                <select
                  className="select"
                  value={editSettings.nuki_mode}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      nuki_mode: e.target.value as BuildingSettings['nuki_mode'],
                    })
                  }
                >
                  <option value="keypad_pin">קודן Nuki — קוד 6 ספרות (מומלץ)</option>
                  <option value="app_invite">הזמנה לאפליקציית Nuki (ללא קודן)</option>
                  <option value="disabled">ללא Nuki</option>
                </select>
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label className="label">משך הזמנה מינימלי (שעות)</label>
                <input
                  type="number"
                  min={1}
                  max={24}
                  step={0.5}
                  className="input"
                  value={editSettings.min_duration_minutes / 60}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      min_duration_minutes: Math.max(30, Math.round(Number(e.target.value) * 60)),
                    })
                  }
                />
              </div>

              <div className="field">
                <label className="label">משך הזמנה מקסימלי (שעות)</label>
                <input
                  type="number"
                  min={1}
                  max={24}
                  step={0.5}
                  className="input"
                  value={editSettings.max_duration_minutes / 60}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      max_duration_minutes: Math.min(
                        1440,
                        Math.max(60, Math.round(Number(e.target.value) * 60))
                      ),
                    })
                  }
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label className="label">מקסימום הזמנות פעילות לדירה</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  className="input"
                  value={editSettings.max_active_bookings_per_apt}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      max_active_bookings_per_apt: Math.max(1, Math.min(10, Number(e.target.value))),
                    })
                  }
                />
              </div>

              <div className="field">
                <label className="label">חלון הזמנה חופשית אם פנוי (ימים קדימה)</label>
                <input
                  type="number"
                  min={0}
                  max={14}
                  className="input"
                  value={editSettings.short_notice_window_days}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      short_notice_window_days: Math.max(0, Math.min(14, Number(e.target.value))),
                    })
                  }
                />
              </div>
            </div>

            <div className="form-grid-2">
              <div className="field">
                <label className="label">תזכורת סיום (דק׳ אחרי סיום)</label>
                <input
                  type="number"
                  className="input"
                  value={editSettings.post_booking_reminder_minutes}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      post_booking_reminder_minutes: Number(e.target.value),
                    })
                  }
                />
              </div>
            </div>

            <div className="row" style={{ gap: 20 }}>
              <label className="row" style={{ fontSize: 14, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={editSettings.require_admin_approval}
                  onChange={(e) =>
                    setEditSettings({ ...editSettings, require_admin_approval: e.target.checked })
                  }
                />
                <span>אישור ידני של ועד הבית לפני אישור הזמנה</span>
              </label>

              <label className="row" style={{ fontSize: 14, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={editSettings.show_apartment_on_calendar}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      show_apartment_on_calendar: e.target.checked,
                    })
                  }
                />
                <span>הצג מספרי דירות בלוח השנה</span>
              </label>
            </div>

            {/* Chair Lending & Fridge Use Settings */}
            <div
              className="stack-md"
              style={{ paddingTop: 14, borderTop: '1px solid var(--border)' }}
            >
              <div className="row-between">
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  <Package size={16} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
                  השאלת כיסאות ושימוש במקרר
                </h3>
                <label className="row" style={{ fontSize: 13.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editSettings.module_resources_enabled}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        module_resources_enabled: e.target.checked,
                      })
                    }
                  />
                  <span>הפעל מודול ציוד ומקרר</span>
                </label>
              </div>

              <div className="form-grid-2">
                <div className="field">
                  <label className="label">סה״כ כיסאות במלאי</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    className="input"
                    value={editSettings.chairs_total_inventory}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        chairs_total_inventory: Math.max(0, Math.min(500, Number(e.target.value))),
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="label">כיסאות שמורים בעת אירוע במועדון</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    className="input"
                    value={editSettings.chairs_reserved_for_clubroom}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        chairs_reserved_for_clubroom: Math.max(
                          0,
                          Math.min(500, Number(e.target.value))
                        ),
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="label">מקס׳ כיסאות לדירה</label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    className="input"
                    value={editSettings.chairs_max_per_apartment}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        chairs_max_per_apartment: Math.max(1, Math.min(200, Number(e.target.value))),
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="label">מקס׳ שעות השאלת כיסאות</label>
                  <input
                    type="number"
                    min={1}
                    max={336}
                    className="input"
                    value={editSettings.chairs_max_loan_hours}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        chairs_max_loan_hours: Math.max(1, Math.min(336, Number(e.target.value))),
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="label">מקומות במקביל במקרר (0 = ללא מקרר)</label>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    className="input"
                    value={editSettings.fridge_max_concurrent_slots}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        fridge_max_concurrent_slots: Math.max(
                          0,
                          Math.min(20, Number(e.target.value))
                        ),
                      })
                    }
                  />
                </div>
                <div className="field">
                  <label className="label">מקס׳ שעות שימוש במקרר</label>
                  <input
                    type="number"
                    min={1}
                    max={168}
                    className="input"
                    value={editSettings.fridge_max_loan_hours}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        fridge_max_loan_hours: Math.max(1, Math.min(168, Number(e.target.value))),
                      })
                    }
                  />
                </div>
              </div>

              <div className="form-grid-2">
                <label className="row" style={{ fontSize: 13.5, cursor: 'pointer' }}>
                  <input
                    id="toggle-resource-nuki"
                    type="checkbox"
                    checked={editSettings.resource_nuki_access_enabled}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        resource_nuki_access_enabled: e.target.checked,
                      })
                    }
                  />
                  <span>הנפקת קוד Nuki זמני לאיסוף והחזרה (ברירת מחדל: כבוי)</span>
                </label>

                <div className="field">
                  <label className="label">חלון קוד Nuki זמני (15–60 דקות)</label>
                  <input
                    type="number"
                    min={15}
                    max={60}
                    className="input"
                    disabled={!editSettings.resource_nuki_access_enabled}
                    value={editSettings.resource_nuki_window_minutes}
                    onChange={(e) =>
                      setEditSettings({
                        ...editSettings,
                        resource_nuki_window_minutes: Math.max(
                          15,
                          Math.min(60, Number(e.target.value))
                        ),
                      })
                    }
                  />
                </div>
              </div>

              {editSettings.resource_nuki_access_enabled &&
                editSettings.nuki_mode !== 'keypad_pin' && (
                  <div className="alert alert-warn" style={{ fontSize: 13 }}>
                    שים/י לב: הנפקת קוד Nuki זמני לציוד פועלת רק כאשר שיטת מפתח Nuki מוגדרת על
                    ״קודן Nuki — קוד 6 ספרות״.
                  </div>
                )}

              <div className="field">
                <label className="label">הנחיות איסוף והחזרה לדיירים</label>
                <input
                  className="input"
                  maxLength={400}
                  value={editSettings.resource_handover_instructions}
                  onChange={(e) =>
                    setEditSettings({
                      ...editSettings,
                      resource_handover_instructions: e.target.value,
                    })
                  }
                />
              </div>
            </div>

            <div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Save size={15} /> שמור הגדרות
              </button>
            </div>
          </form>

          {/* Residents Directory */}
          <form onSubmit={handleAddResident} className="card stack-md">
            <h2 style={{ margin: 0, fontSize: 18 }}>ספר הדיירים</h2>
            <div className="form-grid-2">
              <input
                className="input"
                placeholder="שם מלא"
                value={newResName}
                onChange={(e) => setNewResName(e.target.value)}
                required
              />
              <input
                className="input"
                placeholder="דירה (למשל 5א)"
                value={newResApt}
                onChange={(e) => setNewResApt(e.target.value)}
                required
              />
              <input
                className="input"
                dir="ltr"
                type="email"
                placeholder="email@example.com"
                value={newResEmail}
                onChange={(e) => setNewResEmail(e.target.value)}
                required
              />
              <input
                className="input"
                dir="ltr"
                placeholder="+97250..."
                value={newResPhone}
                onChange={(e) => setNewResPhone(e.target.value)}
                required
              />
            </div>
            <div className="row-between">
              <select
                className="select"
                style={{ maxWidth: 200 }}
                value={newResRole}
                onChange={(e) => setNewResRole(e.target.value as 'resident' | 'admin')}
              >
                <option value="resident">דייר/ת</option>
                <option value="admin">ועד הבית</option>
              </select>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                <Plus size={15} /> הוסף דייר/ת
              </button>
            </div>

            <div className="stack-sm">
              {data.residents.map((r) => (
                <div key={r.resident_id} className="card-subtle row-between">
                  <div>
                    <strong>
                      דירה {r.apartment} · {r.full_name}
                    </strong>{' '}
                    <span className="badge badge-neutral">{ROLE_HE[r.role]}</span>
                    <div className="ltr" style={{ fontSize: 13, color: 'var(--ink-muted)', textAlign: 'right' }}>
                      {r.email} · {r.phone_e164}
                    </div>
                  </div>
                  <span className={`badge badge-${r.status}`}>{RESIDENT_STATUS_HE[r.status]}</span>
                </div>
              ))}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
