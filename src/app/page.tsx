'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  Camera,
  CheckCircle2,
  KeyRound,
  FileText,
  ExternalLink,
  X,
} from 'lucide-react';
import type {
  Booking,
  BuildingSettings,
  PhotoCheckpoint,
  PublicCalendarEvent,
} from '@/lib/types';
import { compressImageFile } from '@/lib/client/image-compress';
import { apiFetch, resolveRulesPdfUrl } from '@/lib/client/api';
import { useTexts } from '@/components/TextsContext';

interface AuthMe {
  authenticated: boolean;
  resident?: {
    resident_id: string;
    full_name: string;
    apartment: string;
    role: 'resident' | 'admin';
  };
}

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildTimeSlots(openHour: string, closeHour: string, stepMinutes: number): string[] {
  const [oh, om] = openHour.split(':').map(Number);
  const [ch, cm] = closeHour.split(':').map(Number);
  const start = oh * 60 + om;
  const end = ch * 60 + cm;
  const slots: string[] = [];
  for (let m = start; m <= end; m += stepMinutes) {
    const h = Math.floor(m / 60);
    const min = m % 60;
    slots.push(`${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`);
  }
  return slots;
}

export default function HomePage() {
  const { t } = useTexts();
  const todayStr = useMemo(() => formatYmd(new Date()), []);
  const [viewMonth, setViewMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDate, setSelectedDate] = useState(todayStr);

  const [auth, setAuth] = useState<AuthMe>({ authenticated: false });
  const [settings, setSettings] = useState<BuildingSettings | null>(null);
  const [calendar, setCalendar] = useState<PublicCalendarEvent[]>([]);
  const [checkpoints, setCheckpoints] = useState<PhotoCheckpoint[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [showPdfInline, setShowPdfInline] = useState(true);
  const [startTime, setStartTime] = useState('18:00');
  const [endTime, setEndTime] = useState('21:00');
  const [eventTitle, setEventTitle] = useState('');
  const [guestsCount, setGuestsCount] = useState(12);
  const [acceptedRules, setAcceptedRules] = useState(false);
  const [bookingStageFiles, setBookingStageFiles] = useState<Record<string, File>>({});
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [createdBooking, setCreatedBooking] = useState<Booking | null>(null);

  const refreshData = useCallback(async () => {
    try {
      const [meRes, calRes] = await Promise.all([
        apiFetch('/api/auth/me', { cache: 'no-store' }),
        apiFetch('/api/bookings', { cache: 'no-store' }),
      ]);
      const meData = await meRes.json();
      const calData = await calRes.json();
      setAuth({ authenticated: Boolean(meData.authenticated), resident: meData.resident });
      setSettings(calData.settings);
      setCalendar(calData.calendar || []);
      setCheckpoints(calData.checkpoints || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void refreshData();
    }, 0);
    return () => clearTimeout(id);
  }, [refreshData]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, PublicCalendarEvent[]>();
    for (const ev of calendar) {
      const arr = map.get(ev.date) ?? [];
      arr.push(ev);
      map.set(ev.date, arr);
    }
    return map;
  }, [calendar]);

  const selectedEvents = useMemo(() => {
    return (eventsByDate.get(selectedDate) ?? []).sort((a, b) =>
      a.start_time.localeCompare(b.start_time)
    );
  }, [eventsByDate, selectedDate]);

  const calendarCells = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstDow = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ dateStr: string; dayNum: number } | null> = [];
    for (let i = 0; i < firstDow; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({
        dateStr: `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        dayNum: d,
      });
    }
    return cells;
  }, [viewMonth]);

  const timeSlots = useMemo(() => {
    if (!settings) return [];
    return buildTimeSlots(settings.open_hour, settings.close_hour, settings.slot_minutes || 30);
  }, [settings]);

  const bookingStageCheckpoints = useMemo(
    () => checkpoints.filter((c) => c.active && c.stage === 'booking'),
    [checkpoints]
  );

  function openOrderModal() {
    setFormError('');
    setCreatedBooking(null);
    setBookingStageFiles({});
    setAcceptedRules(false);
    setShowPdfInline(true);
    setModalOpen(true);
  }

  async function handleOrderSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setSubmitting(true);

    try {
      const res = await apiFetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: selectedDate,
          start_time: startTime,
          end_time: endTime,
          event_title: eventTitle || 'אירוע פרטי',
          guests_count: guestsCount,
          accepted_rules: acceptedRules,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'לא ניתן להשלים את ההזמנה.');
        return;
      }

      const booking: Booking = data.booking;

      for (const [checkpointId, file] of Object.entries(bookingStageFiles)) {
        const compressed = await compressImageFile(file);
        const fd = new FormData();
        fd.append('file', compressed);
        fd.append('checkpoint_id', checkpointId);
        fd.append('stage', 'booking');
        fd.append('resident_note', '');
        await apiFetch(`/api/bookings/${booking.booking_id}/photos`, {
          method: 'POST',
          body: fd,
        });
      }

      setCreatedBooking(booking);
      setEventTitle('');
      await refreshData();
    } catch {
      setFormError('שגיאת תקשורת בזמן ביצוע ההזמנה.');
    } finally {
      setSubmitting(false);
    }
  }

  const monthLabel = viewMonth.toLocaleDateString('he-IL', { month: 'long', year: 'numeric' });
  const selectedLabel = new Date(`${selectedDate}T12:00:00`).toLocaleDateString('he-IL', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const shortSelected = new Date(`${selectedDate}T12:00:00`).toLocaleDateString('he-IL', {
    day: 'numeric',
    month: 'numeric',
  });
  const pdfUrl = resolveRulesPdfUrl();

  return (
    <div className="stack-md">
      <div>
        <h1 className="page-title">{t('home.title')}</h1>
        <p className="page-subtitle">{t('home.subtitle')}</p>
      </div>

      {loading ? (
        <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
          {t('app.loading')}
        </div>
      ) : (
        <div className="grid-2">
          {/* Calendar */}
          <section className="card" aria-label={t('nav.calendar')}>
            <div className="cal-header">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))
                }
                aria-label="חודש קודם"
              >
                <ChevronRight size={18} />
              </button>
              <div className="cal-month">{monthLabel}</div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))
                }
                aria-label="חודש הבא"
              >
                <ChevronLeft size={18} />
              </button>
            </div>

            <div className="cal-weekdays">
              {['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'].map((d) => (
                <div key={d}>{d}</div>
              ))}
            </div>

            <div className="cal-grid">
              {calendarCells.map((cell, idx) => {
                if (!cell) return <div key={`empty-${idx}`} />;
                const evs = eventsByDate.get(cell.dateStr) ?? [];
                const isSelected = cell.dateStr === selectedDate;
                const isToday = cell.dateStr === todayStr;
                const isPast = cell.dateStr < todayStr;
                return (
                  <button
                    key={cell.dateStr}
                    type="button"
                    className={`cal-day ${isSelected ? 'selected' : ''} ${
                      isToday ? 'today' : ''
                    } ${isPast ? 'past' : ''}`}
                    onClick={() => setSelectedDate(cell.dateStr)}
                  >
                    <span>{cell.dayNum}</span>
                    <span className="cal-dots">
                      {evs.slice(0, 3).map((ev) => (
                        <span
                          key={ev.booking_id}
                          className={`cal-dot ${ev.is_mine ? 'mine' : ''}`}
                        />
                      ))}
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              className="row"
              style={{
                marginTop: 14,
                paddingTop: 10,
                borderTop: '1px solid var(--border)',
                fontSize: 12.5,
                color: 'var(--ink-muted)',
              }}
            >
              <span className="row" style={{ gap: 6 }}>
                <span className="cal-dot mine" /> {t('home.legendMine')}
              </span>
              <span className="row" style={{ gap: 6 }}>
                <span className="cal-dot" /> {t('home.legendOther')}
              </span>
            </div>
          </section>

          {/* Selected Day Panel — Single Clear CTA */}
          <section className="card stack-md" aria-label={t('home.scheduleLabel')}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)' }}>
                {t('home.scheduleLabel')}
              </div>
              <h2 style={{ margin: '2px 0 0', fontSize: 20 }}>{selectedLabel}</h2>
            </div>

            {selectedEvents.length === 0 ? (
              <div className="card-subtle" style={{ textAlign: 'center', padding: '24px 16px' }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>{t('home.openAllDay')}</div>
                <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
                  {t('home.openAllDaySub')}
                </div>
              </div>
            ) : (
              <div className="stack-sm">
                {selectedEvents.map((ev) => (
                  <div
                    key={ev.booking_id}
                    className="card-subtle row-between"
                    style={
                      ev.is_mine
                        ? { background: 'var(--surface-tint)', borderColor: 'rgba(30,77,59,0.22)' }
                        : undefined
                    }
                  >
                    <div>
                      <div className="mono ltr" style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {ev.start_time} – {ev.end_time}
                      </div>
                      <div style={{ fontSize: 14, color: 'var(--ink-muted)', marginTop: 2 }}>
                        {ev.label}
                      </div>
                    </div>
                    <span className={`badge badge-${ev.status}`}>
                      {t(`status.booking.${ev.status}`)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {selectedDate >= todayStr &&
              (auth.authenticated ? (
                <button
                  id="open-booking-btn"
                  type="button"
                  className="btn btn-primary btn-lg btn-full"
                  onClick={openOrderModal}
                >
                  {t('home.reserveDateBtn', { date: shortSelected })}
                </button>
              ) : (
                <Link href="/login" className="btn btn-primary btn-lg btn-full">
                  {t('home.signInToBook')}
                </Link>
              ))}

            {settings && (
              <div className="info-strip">
                {t('home.rulesStrip', {
                  open: settings.open_hour,
                  close: settings.close_hour,
                  guests: settings.max_guests,
                  quota: settings.max_bookings_per_apt_month,
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Ordering Modal with Rules PDF Viewer */}
      {modalOpen && settings && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('order.modalTitle', { date: selectedLabel })}
        >
          <div className="modal-card stack-md">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: 20 }}>
                {createdBooking
                  ? t('order.successTitle')
                  : t('order.modalTitle', { date: selectedLabel })}
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setModalOpen(false)}
                aria-label="סגירה"
              >
                <X size={18} />
              </button>
            </div>

            {createdBooking ? (
              <div className="stack-md">
                <div className="alert alert-success row">
                  <CheckCircle2 size={18} />
                  <span>
                    {createdBooking.status === 'confirmed'
                      ? t('order.confirmedMsg')
                      : t('order.pendingMsg')}
                  </span>
                </div>

                {createdBooking.status === 'confirmed' &&
                  createdBooking.nuki_auth_type === 'keypad_pin' &&
                  createdBooking.nuki_access_code && (
                    <div className="access-pass">
                      <div>
                        <div className="access-pass-label">{t('bookings.nukiPinLabel')}</div>
                        <div className="access-pass-code ltr">
                          {createdBooking.nuki_access_code}
                        </div>
                        <div className="access-pass-meta">
                          {t('bookings.nukiValidity', {
                            before: settings.buffer_before_minutes,
                            after: settings.buffer_after_minutes,
                          })}
                        </div>
                      </div>
                      <KeyRound size={28} opacity={0.85} />
                    </div>
                  )}

                <div className="row">
                  <Link
                    href={`/wizard?booking=${createdBooking.booking_id}&stage=before`}
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                  >
                    <Camera size={16} /> {t('order.previewWizard')}
                  </Link>
                  <Link href="/bookings" className="btn btn-secondary" style={{ flex: 1 }}>
                    {t('order.goToBookings')}
                  </Link>
                </div>
              </div>
            ) : (
              <form onSubmit={handleOrderSubmit} className="stack-md">
                {formError && <div className="alert alert-error">{formError}</div>}

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="start-time" className="label">
                      {t('order.startTime')}
                    </label>
                    <select
                      id="start-time"
                      dir="ltr"
                      className="select"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                    >
                      {timeSlots.slice(0, -1).map((tVal) => (
                        <option key={tVal} value={tVal}>
                          {tVal}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="end-time" className="label">
                      {t('order.endTime')}
                    </label>
                    <select
                      id="end-time"
                      dir="ltr"
                      className="select"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                    >
                      {timeSlots.slice(1).map((tVal) => (
                        <option key={tVal} value={tVal}>
                          {tVal}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="event-title" className="label">
                      {t('order.eventTitle')}
                    </label>
                    <input
                      id="event-title"
                      type="text"
                      className="input"
                      placeholder={t('order.eventPlaceholder')}
                      value={eventTitle}
                      onChange={(e) => setEventTitle(e.target.value)}
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="guests-count" className="label">
                      {t('order.guestsCount', { max: settings.max_guests })}
                    </label>
                    <input
                      id="guests-count"
                      type="number"
                      min={1}
                      max={settings.max_guests}
                      className="input"
                      value={guestsCount}
                      onChange={(e) => setGuestsCount(Number(e.target.value))}
                    />
                  </div>
                </div>

                {bookingStageCheckpoints.length > 0 && (
                  <div className="card-subtle stack-sm">
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      {t('order.attachmentsTitle')}
                    </div>
                    {bookingStageCheckpoints.map((cp) => (
                      <div key={cp.checkpoint_id} className="field">
                        <label className="label">
                          {cp.label} {cp.required ? '*' : ''}
                        </label>
                        <input
                          type="file"
                          accept="image/*"
                          required={cp.required}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            setBookingStageFiles((prev) => ({ ...prev, [cp.checkpoint_id]: f }));
                          }}
                        />
                      </div>
                    ))}
                  </div>
                )}

                {/* Rules PDF Display (or fallback to text rules) */}
                <div className="card-subtle stack-sm">
                  {settings.rules_pdf_enabled ? (
                    <>
                      <div className="row-between">
                        <div className="row" style={{ gap: 7, fontWeight: 700, fontSize: 13.5 }}>
                          <FileText size={16} color="var(--primary)" />
                          <span>{settings.rules_pdf_filename || t('order.rulesPdfTitle')}</span>
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setShowPdfInline((v) => !v)}
                          >
                            {showPdfInline
                              ? t('order.rulesPdfHidePreview')
                              : t('order.rulesPdfShowPreview')}
                          </button>
                          <a
                            href={pdfUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn-secondary btn-sm"
                          >
                            <ExternalLink size={13} /> {t('order.rulesPdfOpenFull')}
                          </a>
                        </div>
                      </div>

                      {showPdfInline && (
                        <iframe
                          src={`${pdfUrl}#toolbar=0&view=FitH`}
                          title={t('order.rulesPdfTitle')}
                          className="pdf-frame"
                        />
                      )}
                    </>
                  ) : (
                    <>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>
                        {t('order.rulesTextTitle')}
                      </div>
                      <div
                        style={{
                          fontSize: 13,
                          color: 'var(--ink-muted)',
                          whiteSpace: 'pre-line',
                          lineHeight: 1.55,
                        }}
                      >
                        {settings.rules_markdown}
                      </div>
                    </>
                  )}

                  <label
                    className="row"
                    style={{ fontSize: 13.5, fontWeight: 600, cursor: 'pointer', marginTop: 4 }}
                  >
                    <input
                      id="accept-rules"
                      type="checkbox"
                      checked={acceptedRules}
                      onChange={(e) => setAcceptedRules(e.target.checked)}
                    />
                    <span>{t('order.acceptRules')}</span>
                  </label>
                </div>

                <button
                  id="submit-booking-btn"
                  type="submit"
                  className="btn btn-primary btn-lg btn-full"
                  disabled={submitting || !acceptedRules}
                >
                  {submitting
                    ? t('order.submitting')
                    : settings.require_admin_approval
                      ? t('order.submitRequest')
                      : t('order.submitConfirm')}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
