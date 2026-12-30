'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Armchair,
  CalendarDays,
  Check,
  CheckCircle2,
  Copy,
  Info,
  KeyRound,
  Package,
  Refrigerator,
  Trash2,
} from 'lucide-react';
import type {
  Booking,
  BuildingSettings,
  FridgeKosherTag,
  PublicCalendarEvent,
  PublicResourceLoanEvent,
  ResourceLoan,
  ResourceType,
} from '@/lib/types';
import { DEFAULT_SETTINGS } from '@/lib/types';
import { apiFetch } from '@/lib/client/api';
import { addDaysToYmd, localDateTimeToUtcIso } from '@/lib/bookings/rules';
import { computePeakResourceUsage, findClubroomOverlapsForLoan } from '@/lib/resources/rules';
import { FRIDGE_KOSHER_TAG_HE, RESOURCE_LOAN_STATUS_HE } from '@/lib/i18n/he';
import { useTexts } from '@/components/TextsContext';

interface AuthMe {
  authenticated: boolean;
  resident?: {
    resident_id: string;
    full_name: string;
    apartment: string;
    role: 'resident' | 'admin';
    clubroom_enabled?: boolean;
  };
}

interface ResourceSettingsPayload {
  module_resources_enabled: boolean;
  chairs_total_inventory: number;
  chairs_reserved_for_clubroom: number;
  chairs_max_per_apartment: number;
  chairs_max_loan_hours: number;
  fridge_max_concurrent_slots: number;
  fridge_max_loan_hours: number;
  resource_nuki_access_enabled: boolean;
  resource_nuki_window_minutes: number;
  resource_handover_instructions: string;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  max_advance_days: number;
  timezone: string;
}

interface ResourcesApiData {
  settings: ResourceSettingsPayload;
  availability: {
    chairsAvailableNow: number;
    chairsTotal: number;
    fridgeAvailableNow: number;
    fridgeTotal: number;
  };
  activeLoans: PublicResourceLoanEvent[];
  clubroomBusy: PublicCalendarEvent[];
  myLoans: ResourceLoan[];
}

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function nextFridayYmd(from: Date): string {
  const dow = from.getDay(); // 0=Sun..5=Fri..6=Sat
  const delta = (5 - dow + 7) % 7 || 7;
  const target = new Date(from.getFullYear(), from.getMonth(), from.getDate() + delta);
  return formatYmd(target);
}

const TIME_OPTIONS = Array.from({ length: 48 }, (_, i) => {
  const h = String(Math.floor(i / 2)).padStart(2, '0');
  const m = i % 2 === 0 ? '00' : '30';
  return `${h}:${m}`;
});

export default function ResourcesPage() {
  const { t } = useTexts();
  const [auth, setAuth] = useState<AuthMe>({ authenticated: false });
  const [data, setData] = useState<ResourcesApiData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [resourceType, setResourceType] = useState<ResourceType>('chairs');
  const [pickupDate, setPickupDate] = useState(() => addDaysToYmd(formatYmd(new Date()), 1));
  const [pickupTime, setPickupTime] = useState('12:00');
  const [returnDate, setReturnDate] = useState(() => addDaysToYmd(formatYmd(new Date()), 2));
  const [returnTime, setReturnTime] = useState('12:00');
  const [quantity, setQuantity] = useState(8);
  const [kosherTag, setKosherTag] = useState<FridgeKosherTag>('pareve');
  const [notes, setNotes] = useState('');
  const [acceptedFridgeRules, setAcceptedFridgeRules] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [lastWarnings, setLastWarnings] = useState<string[]>([]);
  const [busyLoanId, setBusyLoanId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [loadedAtMs, setLoadedAtMs] = useState<number>(0);

  const loadData = useCallback(async () => {
    setLoadError('');
    try {
      const [meRes, resRes] = await Promise.all([
        apiFetch('/api/auth/me', { cache: 'no-store' }),
        apiFetch('/api/resources', { cache: 'no-store' }),
      ]);
      const meJson = await meRes.json();
      const resJson = await resRes.json();
      if (!resRes.ok) {
        setLoadError(resJson.error || 'טעינת נתוני הציוד והמקרר נכשלה.');
        return;
      }
      setAuth({ authenticated: Boolean(meJson.authenticated), resident: meJson.resident });
      setData(resJson as ResourcesApiData);
      setLoadedAtMs(Date.now());
    } catch {
      setLoadError('שגיאת תקשורת בטעינת דף הציוד והמקרר.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadData();
    }, 0);
    return () => clearTimeout(id);
  }, [loadData]);

  function applyPreset(preset: 'weekend' | '24h' | '48h') {
    const now = new Date();
    if (preset === 'weekend') {
      const fri = nextFridayYmd(now);
      setPickupDate(fri);
      setPickupTime('12:00');
      setReturnDate(addDaysToYmd(fri, 2));
      setReturnTime('10:00');
    } else if (preset === '24h') {
      const start = addDaysToYmd(formatYmd(now), 1);
      setPickupDate(start);
      setPickupTime('12:00');
      setReturnDate(addDaysToYmd(start, 1));
      setReturnTime('12:00');
    } else {
      const start = addDaysToYmd(formatYmd(now), 1);
      setPickupDate(start);
      setPickupTime('12:00');
      setReturnDate(addDaysToYmd(start, 2));
      setReturnTime('12:00');
    }
    setFormError('');
  }

  // Synthesize BuildingSettings & Booking/ResourceLoan shapes for client-side live availability preview
  const livePreview = useMemo(() => {
    if (!data) return null;
    const s = data.settings;
    const startIso = localDateTimeToUtcIso(pickupDate, pickupTime, s.timezone);
    const endIso = localDateTimeToUtcIso(returnDate, returnTime, s.timezone);
    const startMs = Date.parse(startIso);
    const endMs = Date.parse(endIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return {
        validRange: false,
        durationHours: 0,
        available: 0,
        total: resourceType === 'chairs' ? s.chairs_total_inventory : s.fridge_max_concurrent_slots,
        overlaps: [],
      };
    }

    const synthSettings: BuildingSettings = {
      ...DEFAULT_SETTINGS,
      ...s,
    };
    const synthLoans: ResourceLoan[] = data.activeLoans.map((l) => ({
      loan_id: l.loan_id,
      resource_type: l.resource_type,
      resident_id: l.is_mine ? auth.resident?.resident_id || 'MINE' : 'OTHER',
      apartment: l.apartment || (l.is_mine ? auth.resident?.apartment || '' : '__OTHER__'),
      resident_name: '',
      quantity: l.quantity,
      kosher_tag: l.kosher_tag,
      pickup_date: l.pickup_date,
      pickup_time: l.pickup_time,
      return_date: l.return_date,
      return_time: l.return_time,
      start_iso: l.start_iso,
      end_iso: l.end_iso,
      status: l.status,
      notes: '',
      nuki_pickup_auth_id: '',
      nuki_pickup_code: '',
      nuki_pickup_status: 'not_required',
      nuki_return_auth_id: '',
      nuki_return_code: '',
      nuki_return_status: 'not_required',
      returned_at: '',
      returned_by: '',
      overdue_alert_sent: false,
      created_at: '',
      updated_at: '',
      admin_notes: '',
    }));

    const synthBookings: Booking[] = data.clubroomBusy.map((b) => ({
      booking_id: b.booking_id,
      resident_id: b.is_mine ? auth.resident?.resident_id || 'MINE' : 'OTHER',
      apartment: b.apartment || (b.is_mine ? auth.resident?.apartment || '' : '__OTHER__'),
      resident_name: '',
      date: b.date,
      start_time: b.start_time,
      end_time: b.end_time,
      start_iso: b.start_iso,
      end_iso: b.end_iso,
      event_title: b.label,
      guests_count: 1,
      status: b.status,
      nuki_auth_id: '',
      nuki_auth_type: 'none',
      nuki_access_code: '',
      nuki_status: 'not_required',
      before_photos_status: 'not_started',
      after_photos_status: 'not_started',
      post_booking_reminder_sent: false,
      overdue_alert_sent: false,
      created_at: '',
      updated_at: '',
      admin_notes: '',
    }));

    const peakUsed = computePeakResourceUsage({
      resourceType,
      windowStartMs: startMs,
      windowEndMs: endMs,
      loans: synthLoans,
      bookings: synthBookings,
      settings: synthSettings,
    });
    const total =
      resourceType === 'chairs' ? s.chairs_total_inventory : s.fridge_max_concurrent_slots;
    const overlaps = findClubroomOverlapsForLoan({
      startIso,
      endIso,
      apartment: auth.resident?.apartment || '',
      bookings: synthBookings,
      settings: synthSettings,
    });

    return {
      validRange: true,
      durationHours: Math.round(((endMs - startMs) / 3600000) * 10) / 10,
      available: Math.max(0, total - peakUsed),
      total,
      overlaps,
    };
  }, [data, pickupDate, pickupTime, returnDate, returnTime, resourceType, auth.resident]);

  async function copyCode(key: string, code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {}
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setSuccessMsg('');
    setLastWarnings([]);
    setSubmitting(true);

    try {
      const res = await apiFetch('/api/resources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource_type: resourceType,
          quantity: resourceType === 'chairs' ? quantity : 1,
          kosher_tag: resourceType === 'fridge' ? kosherTag : '',
          pickup_date: pickupDate,
          pickup_time: pickupTime,
          return_date: returnDate,
          return_time: returnTime,
          notes: notes.trim(),
          accepted_fridge_rules: resourceType === 'fridge' ? acceptedFridgeRules : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFormError(json.error || 'לא ניתן להשלים את הבקשה.');
        return;
      }
      setSuccessMsg(
        resourceType === 'chairs'
          ? `השאלת ${quantity} כיסאות אושרה! הודעה נשלחה לוועד הבית ולמייל שלך.`
          : 'השימוש במקרר המועדון אושר! אנא הקפידו לסמן את הפריטים עם מספר הדירה.'
      );
      setLastWarnings(json.warnings || []);
      setNotes('');
      setAcceptedFridgeRules(false);
      await loadData();
    } catch {
      setFormError('שגיאת תקשורת בעת שליחת הבקשה.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLoanAction(loan: ResourceLoan, action: 'cancel' | 'mark_returned') {
    if (action === 'cancel' && !confirm('לבטל את הבקשה?')) return;
    if (action === 'mark_returned') {
      const hasNuki =
        loan.nuki_pickup_status === 'issued' ||
        loan.nuki_pickup_status === 'scheduled' ||
        loan.nuki_return_status === 'issued' ||
        loan.nuki_return_status === 'scheduled';
      const promptMsg =
        loan.resource_type === 'fridge'
          ? `לסמן שהפריטים פונו מהמקרר?${hasNuki ? ' קודי ה-Nuki הזמניים יבוטלו מיד.' : ''}`
          : `לסמן ש-${loan.quantity} הכיסאות הוחזרו למועדון?${hasNuki ? ' קודי ה-Nuki הזמניים יבוטלו מיד.' : ''}`;
      if (!confirm(promptMsg)) return;
    }
    setBusyLoanId(loan.loan_id);
    setFormError('');
    setSuccessMsg('');
    try {
      const res = await apiFetch(`/api/resources/${loan.loan_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFormError(json.error || 'הפעולה נכשלה.');
        return;
      }
      setSuccessMsg(
        action === 'mark_returned'
          ? 'תודה! הציוד / המקרר סומן כהוחזר ופנוי לדיירים אחרים.'
          : 'הבקשה בוטלה והמלאי שוחרר.'
      );
      await loadData();
    } finally {
      setBusyLoanId(null);
    }
  }

  if (loading) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
        {t('app.loading')}
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="card stack-md" style={{ textAlign: 'center', padding: 36 }}>
        <div className="alert alert-error">{loadError || 'שגיאה בטעינת נתוני הציוד.'}</div>
        <div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void loadData()}>
            נסו שוב
          </button>
        </div>
      </div>
    );
  }

  if (!data.settings.module_resources_enabled) {
    return (
      <div className="card stack-md" style={{ textAlign: 'center', padding: 40 }}>
        <h1 className="page-title">{t('resources.title')}</h1>
        <div className="alert alert-info">
          שירות השאלת הכיסאות והשימוש במקרר אינו פעיל כרגע בהגדרות הבניין.
        </div>
        <div>
          <Link href="/" className="btn btn-secondary">
            חזרה לדף הבית
          </Link>
        </div>
      </div>
    );
  }

  const maxHours =
    resourceType === 'chairs'
      ? data.settings.chairs_max_loan_hours
      : data.settings.fridge_max_loan_hours;

  return (
    <div className="stack-lg">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('resources.title')}</h1>
          <p className="page-subtitle">{t('resources.subtitle')}</p>
        </div>
        <Link href="/clubroom" className="btn btn-secondary btn-sm">
          <CalendarDays size={15} /> לוח שנה מועדון
        </Link>
      </div>

      {/* Live Availability Summary */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">כיסאות פנויים (24 ש׳ קרובות)</span>
          <span className="kpi-value">
            {data.availability.chairsAvailableNow}/{data.availability.chairsTotal}
          </span>
          <span className="kpi-sub">
            עד {data.settings.chairs_max_per_apartment} לדירה · {data.settings.chairs_reserved_for_clubroom}{' '}
            שמורים בעת אירוע במועדון
          </span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">מקום במקרר (24 ש׳ קרובות)</span>
          <span className="kpi-value">
            {data.availability.fridgeAvailableNow}/{data.availability.fridgeTotal}
          </span>
          <span className="kpi-sub">עד {data.settings.fridge_max_loan_hours} שעות לשריון</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">שיטת איסוף והחזרה</span>
          <span className="kpi-value" style={{ fontSize: 18 }}>
            {data.settings.resource_nuki_access_enabled ? 'קוד Nuki זמני' : 'תיאום ידני'}
          </span>
          <span className="kpi-sub">
            {data.settings.resource_nuki_access_enabled
              ? `חלון ${data.settings.resource_nuki_window_minutes} דק׳ לאיסוף והחזרה`
              : 'ללא קוד דלת אוטומטי'}
          </span>
        </div>
      </div>

      {successMsg && (
        <div className="alert alert-success row" style={{ gap: 8 }}>
          <CheckCircle2 size={18} />
          <span>{successMsg}</span>
        </div>
      )}
      {lastWarnings.length > 0 && (
        <div className="alert alert-warn stack-xs">
          {lastWarnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      {/* Main Request Card + Handover Info */}
      <div className="grid-2">
        <section className="card stack-md">
          {/* Resource Type Selector */}
          <div className="form-grid-2">
            <button
              id="tab-resource-chairs"
              type="button"
              className={`btn btn-lg ${resourceType === 'chairs' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setResourceType('chairs');
                setFormError('');
              }}
            >
              <Armchair size={18} /> {t('resources.tabChairs')}
            </button>
            <button
              id="tab-resource-fridge"
              type="button"
              className={`btn btn-lg ${resourceType === 'fridge' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => {
                setResourceType('fridge');
                setFormError('');
              }}
            >
              <Refrigerator size={18} /> {t('resources.tabFridge')}
            </button>
          </div>

          <h2 style={{ margin: 0, fontSize: 19 }}>
            {resourceType === 'chairs'
              ? t('resources.chairsCardTitle')
              : t('resources.fridgeCardTitle')}
          </h2>

          {!auth.authenticated ? (
            <div className="card-subtle stack-md" style={{ textAlign: 'center', padding: 24 }}>
              <div style={{ fontWeight: 600 }}>התחברו כדי לשאול כיסאות או לשריין מקום במקרר</div>
              <Link href="/login" className="btn btn-primary">
                {t('nav.login')}
              </Link>
            </div>
          ) : auth.resident?.clubroom_enabled === false ? (
            <div className="alert alert-warn">{t('errors.clubroomDisabled')}</div>
          ) : (
            <form onSubmit={handleSubmit} className="stack-md">
              {formError && <div className="alert alert-error">{formError}</div>}

              {/* Quick Duration Presets */}
              <div className="stack-xs">
                <span className="label">בחירה מהירה</span>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => applyPreset('weekend')}
                  >
                    שישי–ראשון (סופ״ש)
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => applyPreset('24h')}
                  >
                    24 שעות
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => applyPreset('48h')}
                  >
                    48 שעות
                  </button>
                </div>
              </div>

              {/* Pickup & Return Date/Time */}
              <div className="form-grid-2">
                <div className="field">
                  <label htmlFor="res-pickup-date" className="label">
                    תאריך {resourceType === 'chairs' ? 'איסוף' : 'הכנסה למקרר'}
                  </label>
                  <input
                    id="res-pickup-date"
                    type="date"
                    dir="ltr"
                    className="input"
                    value={pickupDate}
                    onChange={(e) => setPickupDate(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="res-pickup-time" className="label">
                    שעת {resourceType === 'chairs' ? 'איסוף' : 'הכנסה'}
                  </label>
                  <select
                    id="res-pickup-time"
                    dir="ltr"
                    className="select"
                    value={pickupTime}
                    onChange={(e) => setPickupTime(e.target.value)}
                  >
                    {TIME_OPTIONS.map((tm) => (
                      <option key={tm} value={tm}>
                        {tm}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="form-grid-2">
                <div className="field">
                  <label htmlFor="res-return-date" className="label">
                    תאריך {resourceType === 'chairs' ? 'החזרה' : 'פינוי מהמקרר'}
                  </label>
                  <input
                    id="res-return-date"
                    type="date"
                    dir="ltr"
                    className="input"
                    value={returnDate}
                    onChange={(e) => setReturnDate(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="res-return-time" className="label">
                    שעת {resourceType === 'chairs' ? 'החזרה' : 'פינוי'}
                  </label>
                  <select
                    id="res-return-time"
                    dir="ltr"
                    className="select"
                    value={returnTime}
                    onChange={(e) => setReturnTime(e.target.value)}
                  >
                    {TIME_OPTIONS.map((tm) => (
                      <option key={tm} value={tm}>
                        {tm}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Live Window Availability Meter */}
              {livePreview && (() => {
                const overDuration = livePreview.validRange && livePreview.durationHours > maxHours;
                const requestedQty = resourceType === 'chairs' ? quantity : 1;
                const overStock =
                  livePreview.validRange &&
                  (livePreview.available <= 0 || requestedQty > livePreview.available);
                const hasError = !livePreview.validRange || overDuration || overStock;
                return (
                  <div
                    className={`alert ${
                      hasError
                        ? 'alert-error'
                        : livePreview.overlaps.length > 0
                          ? 'alert-warn'
                          : 'alert-info'
                    }`}
                  >
                    {!livePreview.validRange ? (
                      <span>מועד ההחזרה חייב להיות אחרי מועד האיסוף.</span>
                    ) : (
                      <div className="stack-xs">
                        <div className="row-between">
                          <strong>
                            {resourceType === 'chairs'
                              ? `זמינות בחלון שנבחר: ${livePreview.available} מתוך ${livePreview.total} כיסאות`
                              : `זמינות בחלון שנבחר: ${livePreview.available} מתוך ${livePreview.total} מקומות במקרר`}
                          </strong>
                          <span style={{ fontSize: 12.5 }}>
                            משך: {livePreview.durationHours} ש׳ (מקס׳ {maxHours} ש׳)
                          </span>
                        </div>
                        {overDuration && (
                          <div style={{ fontSize: 13 }}>
                            משך הבקשה חורג מהמקסימום המותר ({maxHours} שעות). נא לקצר את הטווח.
                          </div>
                        )}
                        {overStock && (
                          <div style={{ fontSize: 13 }}>
                            {resourceType === 'chairs'
                              ? `הכמות המבוקשת (${quantity}) עולה על הכיסאות הפנויים בחלון זה (${livePreview.available}).`
                              : 'אין מקום פנוי במקרר בחלון הזמן שנבחר.'}
                          </div>
                        )}
                        {livePreview.overlaps.length > 0 && (
                          <div style={{ fontSize: 13 }}>
                            <AlertTriangle
                              size={14}
                              style={{ verticalAlign: 'text-bottom', marginLeft: 4 }}
                            />
                            שים/י לב: קיימים {livePreview.overlaps.length} אירועים במועדון בטווח זה (
                            <span className="mono ltr">
                              {livePreview.overlaps
                                .map((o) => `${o.date} ${o.start_time}–${o.end_time}`)
                                .join(', ')}
                            </span>
                            ).
                            {livePreview.overlaps.some(
                              (o) => !o.sameApartment && (o.collidesPickup || o.collidesReturn)
                            ) &&
                              ' מועד האיסוף או ההחזרה מתנגש ישירות עם אירוע — נא לבחור שעה אחרת או לתאם מראש.'}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Resource-specific fields */}
              {resourceType === 'chairs' ? (
                <div className="field">
                  <label htmlFor="res-quantity" className="label">
                    {t('resources.quantityLabel', { max: data.settings.chairs_max_per_apartment })}
                  </label>
                  <input
                    id="res-quantity"
                    type="number"
                    min={1}
                    max={data.settings.chairs_max_per_apartment}
                    className="input"
                    value={quantity}
                    onChange={(e) => setQuantity(Math.max(1, Number(e.target.value)))}
                    required
                  />
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="res-kosher" className="label">
                    {t('resources.kosherLabel')}
                  </label>
                  <select
                    id="res-kosher"
                    className="select"
                    value={kosherTag}
                    onChange={(e) => setKosherTag(e.target.value as FridgeKosherTag)}
                    required
                  >
                    <option value="pareve">{FRIDGE_KOSHER_TAG_HE.pareve}</option>
                    <option value="dairy">{FRIDGE_KOSHER_TAG_HE.dairy}</option>
                    <option value="meat">{FRIDGE_KOSHER_TAG_HE.meat}</option>
                    <option value="sealed_drinks">{FRIDGE_KOSHER_TAG_HE.sealed_drinks}</option>
                  </select>
                </div>
              )}

              <div className="field">
                <label htmlFor="res-notes" className="label">
                  {t('resources.notesLabel')}
                </label>
                <input
                  id="res-notes"
                  type="text"
                  maxLength={250}
                  className="input"
                  placeholder={
                    resourceType === 'chairs'
                      ? t('resources.chairsNotesPlaceholder')
                      : t('resources.fridgeNotesPlaceholder')
                  }
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {resourceType === 'fridge' && (
                <label className="row card-subtle" style={{ fontSize: 13.5, fontWeight: 600, cursor: 'pointer' }}>
                  <input
                    id="accept-fridge-rules"
                    type="checkbox"
                    checked={acceptedFridgeRules}
                    onChange={(e) => setAcceptedFridgeRules(e.target.checked)}
                  />
                  <span>{t('resources.fridgeRulesAccept')}</span>
                </label>
              )}

              <button
                id="submit-resource-btn"
                type="submit"
                className="btn btn-primary btn-lg btn-full"
                disabled={
                  submitting ||
                  (resourceType === 'fridge' && !acceptedFridgeRules) ||
                  !livePreview?.validRange ||
                  (auth.resident?.role !== 'admin' &&
                    (livePreview.durationHours > maxHours ||
                      livePreview.available <= 0 ||
                      (resourceType === 'chairs' && quantity > livePreview.available)))
                }
              >
                {submitting
                  ? t('resources.submitting')
                  : resourceType === 'chairs'
                    ? t('resources.submitChairs')
                    : t('resources.submitFridge')}
              </button>
            </form>
          )}
        </section>

        {/* Handover Info + Building Coordination Board */}
        <div className="stack-md">
          <section className="card stack-sm">
            <h2 style={{ margin: 0, fontSize: 17 }}>
              <Info size={16} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
              {t('resources.handoverTitle')}
            </h2>
            <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-muted)', lineHeight: 1.6 }}>
              {data.settings.resource_handover_instructions}
            </p>
            {data.settings.resource_nuki_access_enabled && (
              <div className="alert alert-info" style={{ fontSize: 13 }}>
                <KeyRound size={14} style={{ verticalAlign: 'text-bottom', marginLeft: 5 }} />
                הנפקת קוד Nuki קצר ({data.settings.resource_nuki_window_minutes} דק׳) פעילה עבור
                חלונות איסוף והחזרה (עד 36 שעות לפני המועד). הקוד מבוטל אוטומטית אם נקבע אירוע
                במועדון.
              </div>
            )}
          </section>

          <section className="card stack-sm">
            <h2 style={{ margin: 0, fontSize: 17 }}>
              <CalendarDays size={16} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
              אירועי מועדון קרובים (לתיאום איסוף/החזרה)
            </h2>
            {data.clubroomBusy.length === 0 ? (
              <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
                אין אירועים קרובים במועדון הדיירים.
              </div>
            ) : (
              <div className="stack-xs">
                {data.clubroomBusy.slice(0, 6).map((ev) => (
                  <div key={ev.booking_id} className="card-subtle row-between" style={{ fontSize: 13 }}>
                    <span className="mono ltr" style={{ fontWeight: 600 }}>
                      {ev.date} · {ev.start_time}–{ev.end_time}
                    </span>
                    <span style={{ color: 'var(--ink-muted)' }}>{ev.label}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card stack-sm">
            <h2 style={{ margin: 0, fontSize: 17 }}>
              <Package size={16} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
              השאלות פעילות בבניין ({data.activeLoans.length})
            </h2>
            {data.activeLoans.length === 0 ? (
              <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
                אין כרגע השאלות פעילות — כל הציוד והמקרר פנויים.
              </div>
            ) : (
              <div className="stack-xs">
                {data.activeLoans.slice(0, 8).map((loan) => (
                  <div key={loan.loan_id} className="card-subtle row-between" style={{ fontSize: 13 }}>
                    <div>
                      <strong>
                        {loan.resource_type === 'chairs'
                          ? `${loan.quantity} כיסאות`
                          : `מקרר (${FRIDGE_KOSHER_TAG_HE[loan.kosher_tag] || 'כללי'})`}
                      </strong>
                      {loan.apartment && (
                        <span style={{ color: 'var(--ink-muted)' }}> · דירה {loan.apartment}</span>
                      )}
                      {loan.overdue && (
                        <span className="badge badge-failed" style={{ marginRight: 6 }}>
                          באיחור
                        </span>
                      )}
                    </div>
                    <span className="mono ltr" style={{ color: 'var(--ink-muted)', fontSize: 12 }}>
                      {loan.pickup_date} {loan.pickup_time} → {loan.return_date} {loan.return_time}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Resident's Own Loans */}
      {auth.authenticated && (
        <section className="card stack-md">
          <h2 style={{ margin: 0, fontSize: 19 }}>{t('resources.myLoansTitle')}</h2>
          {data.myLoans.length === 0 ? (
            <div style={{ fontSize: 14, color: 'var(--ink-muted)' }}>
              אין לך עדיין השאלות כיסאות או שריוני מקרר.
            </div>
          ) : (
            <div className="stack-sm">
              {data.myLoans.map((loan) => {
                const active = loan.status === 'confirmed' || loan.status === 'pending';
                const overdue = active && loadedAtMs > 0 && Date.parse(loan.end_iso) < loadedAtMs;
                return (
                  <div key={loan.loan_id} className="card-subtle stack-sm">
                    <div className="row-between">
                      <div className="row" style={{ gap: 8 }}>
                        <strong>
                          {loan.resource_type === 'chairs'
                            ? `${loan.quantity} כיסאות`
                            : `שימוש במקרר (${FRIDGE_KOSHER_TAG_HE[loan.kosher_tag] || 'כללי'})`}
                        </strong>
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
                          {overdue ? 'באיחור להחזרה' : RESOURCE_LOAN_STATUS_HE[loan.status]}
                        </span>
                      </div>
                      <span className="mono ltr" style={{ fontSize: 13, color: 'var(--ink-muted)' }}>
                        {loan.pickup_date} {loan.pickup_time} → {loan.return_date} {loan.return_time}
                      </span>
                    </div>

                    {loan.notes && (
                      <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>{loan.notes}</div>
                    )}

                    {active && (loan.nuki_pickup_code || loan.nuki_return_code) && (
                      <div className="form-grid-2">
                        {loan.nuki_pickup_code && (
                          <div className="card row-between" style={{ padding: '10px 12px' }}>
                            <div>
                              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                                קוד Nuki לאיסוף/הכנסה
                              </div>
                              <strong className="mono ltr" style={{ fontSize: 17 }}>
                                {loan.nuki_pickup_code}
                              </strong>
                            </div>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => copyCode(`${loan.loan_id}-p`, loan.nuki_pickup_code)}
                            >
                              {copiedKey === `${loan.loan_id}-p` ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        )}
                        {loan.nuki_return_code && (
                          <div className="card row-between" style={{ padding: '10px 12px' }}>
                            <div>
                              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                                קוד Nuki להחזרה/פינוי
                              </div>
                              <strong className="mono ltr" style={{ fontSize: 17 }}>
                                {loan.nuki_return_code}
                              </strong>
                            </div>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => copyCode(`${loan.loan_id}-r`, loan.nuki_return_code)}
                            >
                              {copiedKey === `${loan.loan_id}-r` ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {active &&
                      [loan.nuki_pickup_status, loan.nuki_return_status].some(
                        (st) => st === 'scheduled' || st === 'revoked' || st === 'failed'
                      ) && (
                        <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                          <KeyRound size={13} style={{ verticalAlign: 'text-bottom', marginLeft: 4 }} />
                          סטטוס קוד Nuki — איסוף/הכנסה: {t(`status.nuki.${loan.nuki_pickup_status}`)} ·
                          החזרה/פינוי: {t(`status.nuki.${loan.nuki_return_status}`)}
                        </div>
                      )}

                    {active && (
                      <div className="row" style={{ gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyLoanId === loan.loan_id}
                          onClick={() => handleLoanAction(loan, 'mark_returned')}
                        >
                          <CheckCircle2 size={14} />{' '}
                          {loan.resource_type === 'fridge' ? 'פיניתי מהמקרר' : 'החזרתי את הכיסאות'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: 'var(--danger)' }}
                          disabled={busyLoanId === loan.loan_id}
                          onClick={() => handleLoanAction(loan, 'cancel')}
                        >
                          <Trash2 size={14} /> {t('resources.cancelLoan')}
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
    </div>
  );
}
