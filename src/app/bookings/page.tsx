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
} from 'lucide-react';
import type { Booking, BuildingSettings } from '@/lib/types';
import { apiFetch, triggerIcsDownload } from '@/lib/client/api';
import { formatBookingTimeRange } from '@/lib/bookings/rules';
import { useTexts } from '@/components/TextsContext';

export default function MyBookingsPage() {
  const { t } = useTexts();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [settings, setSettings] = useState<BuildingSettings | null>(null);
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');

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
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(id);
  }, [load]);

  async function copyPin(bookingId: string, pin: string) {
    try {
      await navigator.clipboard.writeText(pin);
      setCopiedId(bookingId);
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
        <Link href="/clubroom" className="btn btn-primary">
          {t('bookings.newBooking')}
        </Link>
      </div>

      {message && <div className="alert alert-info">{message}</div>}

      {authenticated === null ? (
        <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--ink-muted)' }}>
          {t('app.loading')}
        </div>
      ) : bookings.length === 0 ? (
        <div className="card stack-md" style={{ textAlign: 'center', padding: 42 }}>
          <div style={{ fontWeight: 600, fontSize: 17 }}>{t('bookings.emptyTitle')}</div>
          <div style={{ color: 'var(--ink-muted)', fontSize: 14 }}>{t('bookings.emptySub')}</div>
          <div>
            <Link href="/clubroom" className="btn btn-primary">
              {t('bookings.browseCalendar')}
            </Link>
          </div>
        </div>
      ) : (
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
    </div>
  );
}
