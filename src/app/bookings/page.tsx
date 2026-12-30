'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Camera,
  CalendarPlus,
  Copy,
  Check,
  Trash2,
  KeyRound,
  ArrowLeft,
  Clock,
  Package,
  CheckCircle2,
} from 'lucide-react';
import type { Booking, BuildingSettings, ResourceLoan } from '@/lib/types';
import { apiFetch, triggerIcsDownload } from '@/lib/client/api';
import { formatBookingTimeRange } from '@/lib/bookings/rules';
import { FRIDGE_KOSHER_TAG_HE, RESOURCE_LOAN_STATUS_HE } from '@/lib/i18n/he';
import { useTexts } from '@/components/TextsContext';

export default function MyBookingsPage() {
  const { t } = useTexts();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [resourceLoans, setResourceLoans] = useState<ResourceLoan[]>([]);
  const [settings, setSettings] = useState<BuildingSettings | null>(null);
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [loadedAtMs, setLoadedAtMs] = useState<number>(0);

  const load = useCallback(async () => {
    const [meRes, bRes] = await Promise.all([
      apiFetch('/api/auth/me', { cache: 'no-store' }),
      apiFetch('/api/bookings', { cache: 'no-store' }),
    ]);
    const me = await meRes.json();
    const data = await bRes.json();
    setAuthenticated(Boolean(me.authenticated));
    setSettings(data.settings);
    setBookings(data.myBookings || []);
    setResourceLoans(data.myResourceLoans || []);
    setLoadedAtMs(Date.now());
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, [load]);

  async function copyPin(key: string, pin: string) {
    try {
      await navigator.clipboard.writeText(pin);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {}
  }

  async function handleCancel(bookingId: string) {
    if (!confirm(t('bookings.cancelConfirm'))) return;
    setBusyId(bookingId);
    setMessage('');
    try {
      const res = await apiFetch(`/api/bookings/${bookingId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.error || 'לא ניתן לבטל את ההזמנה.');
      } else {
        setMessage(t('bookings.cancelledNotice'));
        await load();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleResourceAction(
    loan: ResourceLoan,
    action: 'cancel' | 'mark_returned'
  ) {
    if (action === 'cancel' && !confirm('לבטל את בקשת הציוד/המקרר?')) return;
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
    setBusyId(loan.loan_id);
    setMessage('');
    try {
      const res = await apiFetch(`/api/resources/${loan.loan_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.error || 'הפעולה נכשלה.');
      } else {
        setMessage(action === 'mark_returned' ? 'סומן כהוחזר / פונה בהצלחה. תודה!' : 'הבקשה בוטלה.');
        await load();
      }
    } finally {
      setBusyId(null);
    }
  }

  if (authenticated === false) {
    return (
      <div className="card stack-md" style={{ maxWidth: 440, margin: '36px auto', textAlign: 'center' }}>
        <h1 className="page-title" style={{ fontSize: 22 }}>
          {t('bookings.signInTitle')}
        </h1>
        <p className="page-subtitle">{t('bookings.signInSub')}</p>
        <Link href="/login" className="btn btn-primary btn-lg">
          {t('nav.login')}
        </Link>
      </div>
    );
  }

  return (
    <div className="stack-md">
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('bookings.title')}</h1>
          <p className="page-subtitle">{t('bookings.subtitle')}</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {settings?.module_resources_enabled !== false && (
            <Link href="/resources" className="btn btn-secondary btn-sm">
              <Package size={15} /> כיסאות ומקרר
            </Link>
          )}
          <Link href="/clubroom" className="btn btn-primary btn-sm">
            {t('bookings.newBooking')}
          </Link>
        </div>
      </div>

      {message && <div className="alert alert-info">{message}</div>}

      {authenticated === null ? (
        <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--ink-muted)' }}>
          {t('app.loading')}
        </div>
      ) : bookings.length === 0 && resourceLoans.length === 0 ? (
        <div className="card stack-md" style={{ textAlign: 'center', padding: 42 }}>
          <div style={{ fontWeight: 600, fontSize: 17 }}>{t('bookings.emptyTitle')}</div>
          <div style={{ color: 'var(--ink-muted)', fontSize: 14 }}>{t('bookings.emptySub')}</div>
          <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
            <Link href="/clubroom" className="btn btn-primary">
              {t('bookings.browseCalendar')}
            </Link>
            {settings?.module_resources_enabled !== false && (
              <Link href="/resources" className="btn btn-secondary">
                השאלת כיסאות ומקרר
              </Link>
            )}
          </div>
        </div>
      ) : (
        <div className="stack-lg">
          {bookings.length > 0 && (
            <div className="stack-md">
              {bookings.map((b) => {
                const active = b.status === 'confirmed' || b.status === 'pending';
                const beforeDone = b.before_photos_status === 'complete';
                return (
                  <article key={b.booking_id} className="card stack-md">
                    <div className="row-between">
                      <div>
                        <div className="row" style={{ gap: 8 }}>
                          <h2 style={{ margin: 0, fontSize: 18 }}>
                            {b.event_title || t('app.title')}
                          </h2>
                          <span className={`badge badge-${b.status}`}>
                            {t(`status.booking.${b.status}`)}
                          </span>
                        </div>
                        <div className="row" style={{ marginTop: 5, fontSize: 14, color: 'var(--ink-muted)' }}>
                          <Clock size={14} />
                          <span className="mono ltr">
                            {b.date} · {formatBookingTimeRange(b)}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Door Access Pass */}
                    {b.status === 'confirmed' && b.nuki_auth_type !== 'none' && (
                      <div className="access-pass">
                        <div>
                          <div className="access-pass-label">
                            {b.nuki_auth_type === 'keypad_pin'
                              ? t('bookings.nukiPinLabel')
                              : t('bookings.nukiInviteLabel')}
                          </div>
                          <div className="access-pass-code ltr">
                            {b.nuki_status === 'issued'
                              ? b.nuki_access_code
                              : t(`status.nuki.${b.nuki_status}`)}
                          </div>
                          {settings && (
                            <div className="access-pass-meta">
                              {t('bookings.nukiValidity', {
                                before: settings.buffer_before_minutes,
                                after: settings.buffer_after_minutes,
                              })}
                            </div>
                          )}
                        </div>

                        {b.nuki_auth_type === 'keypad_pin' && b.nuki_status === 'issued' ? (
                          <button
                            type="button"
                            className="btn btn-pass btn-sm"
                            onClick={() => copyPin(b.booking_id, b.nuki_access_code)}
                          >
                            {copiedId === b.booking_id ? (
                              <>
                                <Check size={15} /> {t('bookings.copied')}
                              </>
                            ) : (
                              <>
                                <Copy size={15} /> {t('bookings.copyPin')}
                              </>
                            )}
                          </button>
                        ) : (
                          <KeyRound size={24} opacity={0.85} />
                        )}
                      </div>
                    )}

                    {/* Guided Before & After Photo Wizards — highlights next action */}
                    {(b.status === 'confirmed' || b.status === 'completed') && (
                      <div className="compare-grid">
                        <div className="card-subtle row-between">
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                              {t('bookings.wizardBeforeTitle')}
                            </div>
                            <div style={{ marginTop: 4 }}>
                              <span className={`badge badge-${b.before_photos_status}`}>
                                {t(`status.photo.${b.before_photos_status}`)}
                              </span>
                            </div>
                          </div>
                          <Link
                            href={`/wizard?booking=${b.booking_id}&stage=before`}
                            className={`btn btn-sm ${beforeDone ? 'btn-secondary' : 'btn-primary'}`}
                          >
                            <Camera size={14} />{' '}
                            {beforeDone ? t('bookings.reviewWizard') : t('bookings.startWizard')}
                            <ArrowLeft size={14} />
                          </Link>
                        </div>

                        <div className="card-subtle row-between">
                          <div>
                            <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                              {t('bookings.wizardAfterTitle')}
                            </div>
                            <div style={{ marginTop: 4 }}>
                              <span className={`badge badge-${b.after_photos_status}`}>
                                {t(`status.photo.${b.after_photos_status}`)}
                              </span>
                            </div>
                          </div>
                          <Link
                            href={`/wizard?booking=${b.booking_id}&stage=after`}
                            className={`btn btn-sm ${beforeDone ? 'btn-accent' : 'btn-secondary'}`}
                          >
                            <Camera size={14} />{' '}
                            {b.after_photos_status === 'complete'
                              ? t('bookings.reviewWizard')
                              : t('bookings.startWizard')}
                            <ArrowLeft size={14} />
                          </Link>
                        </div>
                      </div>
                    )}

                    {/* Subtle secondary actions */}
                    {active && (
                      <div
                        className="row-between"
                        style={{ paddingTop: 10, borderTop: '1px solid var(--border)' }}
                      >
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => triggerIcsDownload(b.booking_id, b.date)}
                        >
                          <CalendarPlus size={15} /> {t('bookings.addToCalendar')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: 'var(--danger)' }}
                          disabled={busyId === b.booking_id}
                          onClick={() => handleCancel(b.booking_id)}
                        >
                          <Trash2 size={14} /> {t('bookings.cancel')}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {/* Chair Loans & Fridge Reservations */}
          {resourceLoans.length > 0 && (
            <section className="stack-md">
              <div className="row-between">
                <h2 style={{ margin: 0, fontSize: 19 }}>
                  <Package size={18} style={{ verticalAlign: 'text-bottom', marginLeft: 6 }} />
                  {t('resources.myLoansTitle')}
                </h2>
                <Link href="/resources" className="btn btn-secondary btn-sm">
                  בקשה חדשה
                </Link>
              </div>
              {resourceLoans.map((loan) => {
                const active = loan.status === 'confirmed' || loan.status === 'pending';
                const overdue = active && loadedAtMs > 0 && Date.parse(loan.end_iso) < loadedAtMs;
                return (
                  <article key={loan.loan_id} className="card stack-sm">
                    <div className="row-between">
                      <div className="row" style={{ gap: 8 }}>
                        <strong style={{ fontSize: 16 }}>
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
                      <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>{loan.notes}</div>
                    )}

                    {active &&
                      (loan.nuki_pickup_code || loan.nuki_return_code) && (
                        <div className="form-grid-2">
                          {loan.nuki_pickup_code && (
                            <div className="card-subtle row-between">
                              <div>
                                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                                  קוד Nuki לאיסוף/הכנסה
                                </div>
                                <strong className="mono ltr" style={{ fontSize: 18 }}>
                                  {loan.nuki_pickup_code}
                                </strong>
                              </div>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => copyPin(`${loan.loan_id}-p`, loan.nuki_pickup_code)}
                              >
                                {copiedId === `${loan.loan_id}-p` ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                            </div>
                          )}
                          {loan.nuki_return_code && (
                            <div className="card-subtle row-between">
                              <div>
                                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                                  קוד Nuki להחזרה/פינוי
                                </div>
                                <strong className="mono ltr" style={{ fontSize: 18 }}>
                                  {loan.nuki_return_code}
                                </strong>
                              </div>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => copyPin(`${loan.loan_id}-r`, loan.nuki_return_code)}
                              >
                                {copiedId === `${loan.loan_id}-r` ? <Check size={14} /> : <Copy size={14} />}
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                    {active &&
                      ([loan.nuki_pickup_status, loan.nuki_return_status].some(
                        (st) => st === 'scheduled' || st === 'revoked' || st === 'failed'
                      )) && (
                        <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                          <KeyRound size={13} style={{ verticalAlign: 'text-bottom', marginLeft: 4 }} />
                          סטטוס קוד Nuki — איסוף/הכנסה: {t(`status.nuki.${loan.nuki_pickup_status}`)} ·
                          החזרה/פינוי: {t(`status.nuki.${loan.nuki_return_status}`)}
                        </div>
                      )}

                    {active && (
                      <div
                        className="row-between"
                        style={{ paddingTop: 8, borderTop: '1px solid var(--border)' }}
                      >
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyId === loan.loan_id}
                          onClick={() => handleResourceAction(loan, 'mark_returned')}
                        >
                          <CheckCircle2 size={14} />{' '}
                          {loan.resource_type === 'fridge' ? 'פיניתי מהמקרר' : 'החזרתי את הכיסאות'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ color: 'var(--danger)' }}
                          disabled={busyId === loan.loan_id}
                          onClick={() => handleResourceAction(loan, 'cancel')}
                        >
                          <Trash2 size={14} /> {t('resources.cancelLoan')}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
