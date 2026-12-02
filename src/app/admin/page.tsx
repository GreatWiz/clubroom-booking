'use client';

import React, { useCallback, useEffect, useState } from 'react';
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
} from 'lucide-react';
import type {
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  Resident,
} from '@/lib/types';
import type { NukiLockHealth } from '@/lib/nuki/client';
import { apiFetch, resolvePhotoSrc } from '@/lib/client/api';
import {
  BOOKING_STATUS_HE,
  NUKI_MODE_HE,
  NUKI_STATUS_HE,
  PHOTO_STATUS_HE,
  RESIDENT_STATUS_HE,
  REVIEW_STATUS_HE,
  ROLE_HE,
  STAGE_HE,
} from '@/lib/i18n/he';

type AdminTab = 'overview' | 'inspections' | 'checkpoints' | 'settings' | 'residents';

interface AdminOverviewData {
  demoMode: boolean;
  spreadsheetUrl: string | null;
  settings: BuildingSettings;
  residents: Resident[];
  bookings: Booking[];
  checkpoints: PhotoCheckpoint[];
  photos: InspectionPhoto[];
  auditLogs: AuditLogEntry[];
  lockHealth: NukiLockHealth;
}

export default function AdminDashboardPage() {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [data, setData] = useState<AdminOverviewData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);

  const [editCheckpoints, setEditCheckpoints] = useState<PhotoCheckpoint[]>([]);
  const [editSettings, setEditSettings] = useState<BuildingSettings | null>(null);
  const [selectedBookingId, setSelectedBookingId] = useState<string>('');

  const [newResName, setNewResName] = useState('');
  const [newResApt, setNewResApt] = useState('');
  const [newResEmail, setNewResEmail] = useState('');
  const [newResPhone, setNewResPhone] = useState('');
  const [newResRole, setNewResRole] = useState<'resident' | 'admin'>('resident');

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/admin/overview', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error || 'נדרשת הרשאת ועד הבית.');
        return;
      }
      setData(json);
      setEditCheckpoints(json.checkpoints || []);
      setEditSettings(json.settings);
      if (!selectedBookingId && json.bookings?.[0]) {
        setSelectedBookingId(json.bookings[0].booking_id);
      }
    } catch {
      setError('טעינת מסך ועד הבית נכשלה.');
    }
  }, [selectedBookingId]);

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, [load]);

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
          `הסנכרון הושלם: ${s.scheduledInvitesIssued} הזמנות Nuki, ${s.postBookingRemindersSent} תזכורות יציאה, ${s.overduePhotosFlagged} התראות איחור, ${s.expiredNukiCleanedUp} קודים ישנים נוקו.`
        );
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
        showToast('נקודות הצילום של האשף נשמרו בהצלחה.');
        await load();
      } else {
        const json = await res.json();
        showToast(json.error || 'שמירת נקודות הצילום נכשלה.');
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
        showToast('תקנון הבניין והגדרות Nuki עודכנו.');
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
        showToast('הדייר נוסף לרשימת הבניין.');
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

  if (error) {
    return (
      <div className="card stack-md" style={{ maxWidth: 460, margin: '36px auto', textAlign: 'center' }}>
        <div className="alert alert-error">{error}</div>
        <Link href="/login" className="btn btn-primary">
          התחברות כוועד הבית
        </Link>
      </div>
    );
  }

  if (!data || !editSettings) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
        טוען את לוח ועד הבית...
      </div>
    );
  }

  const pendingBookings = data.bookings.filter((b) => b.status === 'pending');
  const failedNukiBookings = data.bookings.filter((b) => b.nuki_status === 'failed');
  const overdueBookings = data.bookings.filter((b) => b.after_photos_status === 'overdue');
  const selectedBooking = data.bookings.find((b) => b.booking_id === selectedBookingId);
  const selectedPhotos = data.photos.filter((p) => p.booking_id === selectedBookingId);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">ניהול ועד הבית</h1>
          <p className="page-subtitle">
            ניהול אישורים, תקינות מנעול Nuki, בדיקת צילומי לפני/אחרי והגדרת נקודות צילום.
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={handleRunCron}>
            <Play size={14} /> הרץ סנכרון ותזכורות
          </button>
          {data.spreadsheetUrl && (
            <a
              href={data.spreadsheetUrl}
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary btn-sm"
            >
              <ExternalLink size={14} /> פתיחת Google Sheet
            </a>
          )}
        </div>
      </div>

      {toast && <div className="alert alert-info">{toast}</div>}

      {/* Nuki Smart Lock Health Strip */}
      <div className="card row-between">
        <div className="row" style={{ gap: 14 }}>
          {data.lockHealth.online ? (
            <Wifi size={20} color="var(--success)" />
          ) : (
            <WifiOff size={20} color="var(--danger)" />
          )}
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>
              {data.lockHealth.name}{' '}
              <span className="badge badge-neutral" style={{ marginRight: 6 }}>
                מצב: {NUKI_MODE_HE[data.settings.nuki_mode]}
              </span>
            </div>
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 2 }}>
              {data.lockHealth.online ? 'מחובר' : 'לא מחובר'} · {data.lockHealth.stateName} ·{' '}
              {data.lockHealth.activeAuthCount} הרשאות פעילות במנעול
              {data.lockHealth.keypadPaired ? ' · קודן מחובר' : ' · הזמנת אפליקציה בלבד'}
            </div>
          </div>
        </div>
        <div className="row">
          {data.lockHealth.batteryCharge !== null && (
            <span className={`badge ${data.lockHealth.batteryCritical ? 'badge-failed' : 'badge-ok'}`}>
              <Battery size={14} /> {data.lockHealth.batteryCharge}%
            </span>
          )}
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="tabs" role="tablist">
        {(
          [
            ['overview', `סקירה ואישורים (${pendingBookings.length})`],
            ['inspections', `בדיקת צילומים (${overdueBookings.length} באיחור)`],
            ['checkpoints', `נקודות צילום (${editCheckpoints.length})`],
            ['settings', 'חוקים ו-Nuki'],
            ['residents', `דיירים (${data.residents.length})`],
          ] as Array<[AdminTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`tab-btn ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: OVERVIEW */}
      {tab === 'overview' && (
        <div className="stack-md">
          {pendingBookings.length > 0 && (
            <section className="card stack-md">
              <h2 style={{ margin: 0, fontSize: 18 }}>ממתינות לאישור ועד הבית</h2>
              {pendingBookings.map((b) => (
                <div key={b.booking_id} className="card-subtle row-between">
                  <div>
                    <div style={{ fontWeight: 700 }}>
                      דירה {b.apartment} · {b.resident_name}
                    </div>
                    <div className="mono ltr" style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                      {b.date} · {b.start_time}–{b.end_time}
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
                הנפקות מפתח Nuki שדורשות ניסיון חוזר
              </h2>
              {failedNukiBookings.map((b) => (
                <div key={b.booking_id} className="card-subtle row-between">
                  <div>
                    <strong>דירה {b.apartment}</strong> · <span className="ltr">{b.date} ({b.start_time}–{b.end_time})</span>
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
                      <span className={`badge badge-${b.status}`}>{BOOKING_STATUS_HE[b.status]}</span>
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 4 }}>
                      <span className="mono ltr">{b.date} · {b.start_time}–{b.end_time}</span> · Nuki:{' '}
                      {NUKI_STATUS_HE[b.nuki_status]}
                      {b.nuki_access_code ? <span className="mono ltr"> ({b.nuki_access_code})</span> : ''} ·
                      צילומים: כניסה ({PHOTO_STATUS_HE[b.before_photos_status]}) / יציאה (
                      {PHOTO_STATUS_HE[b.after_photos_status]})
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
                    <Camera size={14} /> בדיקת צילומים
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: IN-APP PHOTO INSPECTIONS */}
      {tab === 'inspections' && (
        <div className="stack-md">
          <div className="card stack-md">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: 18 }}>השוואת צילומי לפני ואחרי (בתוך האפליקציה)</h2>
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
                    {PHOTO_STATUS_HE[selectedBooking.before_photos_status]}
                  </span>
                </span>
                <span>
                  אחרי:{' '}
                  <span className={`badge badge-${selectedBooking.after_photos_status}`}>
                    {PHOTO_STATUS_HE[selectedBooking.after_photos_status]}
                  </span>
                </span>
                <span>
                  תזכורת סיום אירוע:{' '}
                  <strong>{selectedBooking.post_booking_reminder_sent ? 'נשלחה' : 'ממתינה'}</strong>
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
                              {st === 'before' ? 'כניסה (לפני)' : 'יציאה (אחרי)'}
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
                                <img
                                  src={resolvePhotoSrc(ph.photo_id)}
                                  alt={`${st === 'before' ? 'לפני' : 'אחרי'} - ${cp.label}`}
                                />
                              </div>
                              {ph.resident_note && (
                                <div className="alert alert-warn" style={{ padding: '8px 10px' }}>
                                  הערת הדייר/ת: {ph.resident_note}
                                </div>
                              )}
                              <div className="row">
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => handlePhotoVerdict(ph.photo_id, 'ok')}
                                >
                                  <Check size={13} /> סמן כתקין
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  onClick={() => handlePhotoVerdict(ph.photo_id, 'issue_flagged')}
                                >
                                  דווח על בעיה
                                </button>
                              </div>
                            </>
                          ) : (
                            <div
                              className="photo-frame"
                              style={{ color: 'var(--ink-soft)', fontSize: 13 }}
                            >
                              טרם הועלה צילום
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
        </div>
      )}

      {/* TAB 3: CONFIGURABLE PHOTO CHECKPOINTS */}
      {tab === 'checkpoints' && (
        <div className="card stack-md">
          <div className="row-between">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>הגדרת נקודות הצילום באשף</h2>
              <p className="page-subtitle">
                התאימו אישית את המקומות שהדיירים מתבקשים לצלם בכניסה וביציאה מהמועדון.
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
                <Save size={14} /> שמור שינויים
              </button>
            </div>
          </div>

          <div className="stack-sm">
            {editCheckpoints.map((cp, idx) => (
              <div key={cp.checkpoint_id} className="card-subtle stack-sm">
                <div className="form-grid-2">
                  <div className="field">
                    <label className="label">שם המקום / הנקודה</label>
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
                      <option value="both">כניסה ויציאה (לפני ואחרי)</option>
                      <option value="before">כניסה (לפני) בלבד</option>
                      <option value="after">יציאה (אחרי) בלבד</option>
                      <option value="booking">צירוף בטופס ההזמנה</option>
                    </select>
                  </div>
                </div>

                <div className="field">
                  <label className="label">הנחיה קצרה לדייר/ת באשף</label>
                  <input
                    className="input"
                    value={cp.instructions}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEditCheckpoints((list) =>
                        list.map((c, i) => (i === idx ? { ...c, instructions: val } : c))
                      );
                    }}
                  />
                </div>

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
                    onClick={() =>
                      setEditCheckpoints((list) => list.filter((_, i) => i !== idx))
                    }
                  >
                    <Trash2 size={13} /> הסר
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: BUILDING RULES & NUKI MODE */}
      {tab === 'settings' && (
        <form onSubmit={handleSaveSettings} className="card stack-md">
          <h2 style={{ margin: 0, fontSize: 18 }}>חוקי הבניין, תזכורות ומצב Nuki</h2>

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
              <label className="label">שיטת הנפקת מפתח Nuki</label>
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
                <option value="disabled">ללא אינטגרציית Nuki</option>
              </select>
            </div>
          </div>

          <div className="form-grid-2">
            <div className="field">
              <label className="label">מכסת הזמנות חודשית לדירה</label>
              <input
                type="number"
                className="input"
                value={editSettings.max_bookings_per_apt_month}
                onChange={(e) =>
                  setEditSettings({
                    ...editSettings,
                    max_bookings_per_apt_month: Number(e.target.value),
                  })
                }
              />
            </div>

            <div className="field">
              <label className="label">תזכורת סיום אירוע (דקות אחרי סיום)</label>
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
              <span>דרוש אישור ידני של ועד הבית לפני אישור הזמנה</span>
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
              <span>הצג מספרי דירות בלוח השנה הציבורי</span>
            </label>
          </div>

          <div className="field">
            <label className="label">תקנון המועדון המוצג בטופס ההזמנה</label>
            <textarea
              rows={5}
              className="textarea"
              value={editSettings.rules_markdown}
              onChange={(e) => setEditSettings({ ...editSettings, rules_markdown: e.target.value })}
            />
          </div>

          <div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              <Save size={15} /> שמור הגדרות
            </button>
          </div>
        </form>
      )}

      {/* TAB 5: RESIDENTS DIRECTORY */}
      {tab === 'residents' && (
        <div className="stack-md">
          <form onSubmit={handleAddResident} className="card stack-md">
            <h2 style={{ margin: 0, fontSize: 18 }}>הוספת דייר/ת</h2>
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
          </form>

          <div className="card stack-sm">
            <h2 style={{ margin: 0, fontSize: 18 }}>ספר הדיירים</h2>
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
        </div>
      )}
    </div>
  );
}
