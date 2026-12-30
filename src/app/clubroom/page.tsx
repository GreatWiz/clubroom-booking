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
  Package,
  X,
} from 'lucide-react';
import type {
  Booking,
  BuildingSettings,
  PhotoCheckpoint,
  PublicCalendarEvent,
  PublicResourceLoanEvent,
} from '@/lib/types';
import { compressImageFile } from '@/lib/client/image-compress';
import { apiFetch, resolveRulesPdfUrl } from '@/lib/client/api';
import {
  addDaysToYmd,
  bookingContinuesToNextDay,
  formatBookingTimeRange,
  formatHoursNumber,
  is24HourSchedule,
  isWithinShortNoticeWindow,
  localDateTimeToUtcIso,
  timeToMinutes,
} from '@/lib/bookings/rules';
import { FRIDGE_KOSHER_TAG_HE } from '@/lib/i18n/he';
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

interface DayScheduleItem {
  event: PublicCalendarEvent;
  isContinuation: boolean;
}

interface EndSlotOption {
  durationMinutes: number;
  endDate: string;
  endTime: string;
  label: string;
}

function formatYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function minutesToHhmm(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function buildStartSlots(settings: BuildingSettings): string[] {
  const step = Math.max(15, settings.slot_minutes || 30);
  const full24 = is24HourSchedule(settings);
  const openMin = Math.max(0, timeToMinutes(settings.open_hour, false));
  const closeMin = timeToMinutes(settings.close_hour, true);
  const minDur = Math.max(step, settings.min_duration_minutes || 120);
  const lastStart = full24 ? 1440 - step : Math.max(openMin, closeMin - minDur);
  const slots: string[] = [];
  for (let m = openMin; m <= lastStart; m += step) {
    slots.push(minutesToHhmm(m));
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
  const [activeResources, setActiveResources] = useState<PublicResourceLoanEvent[]>([]);
  const [myBookings, setMyBookings] = useState<Booking[]>([]);
  const [loadedAtMs, setLoadedAtMs] = useState<number>(0);
  const [checkpoints, setCheckpoints] = useState<PhotoCheckpoint[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [showPdfInline, setShowPdfInline] = useState(true);
  const [startTime, setStartTime] = useState('18:00');
  const [durationMinutes, setDurationMinutes] = useState(180);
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
      setActiveResources(calData.activeResources || []);
      setMyBookings(calData.myBookings || []);
      setLoadedAtMs(Date.now());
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
    const map = new Map<string, DayScheduleItem[]>();
    const pushItem = (dateKey: string, item: DayScheduleItem) => {
      const arr = map.get(dateKey) ?? [];
      arr.push(item);
      map.set(dateKey, arr);
    };
    for (const ev of calendar) {
      pushItem(ev.date, { event: ev, isContinuation: false });
      if (bookingContinuesToNextDay(ev)) {
        pushItem(addDaysToYmd(ev.date, 1), { event: ev, isContinuation: true });
      }
    }
    return map;
  }, [calendar]);

  const selectedEvents = useMemo(() => {
    return (eventsByDate.get(selectedDate) ?? []).sort((a, b) => {
      if (a.isContinuation !== b.isContinuation) return a.isContinuation ? -1 : 1;
      return a.event.start_time.localeCompare(b.event.start_time);
    });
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

  const startSlots = useMemo(() => {
    if (!settings) return [];
    return buildStartSlots(settings);
  }, [settings]);

  const effectiveStartTime = useMemo(() => {
    if (startSlots.length === 0) return startTime;
    return startSlots.includes(startTime) ? startTime : startSlots[0];
  }, [startSlots, startTime]);

  const endOptions = useMemo((): EndSlotOption[] => {
    if (!settings) return [];
    const step = Math.max(15, settings.slot_minutes || 30);
    const startMin = timeToMinutes(effectiveStartTime, false);
    if (startMin < 0) return [];
    const full24 = is24HourSchedule(settings);
    const closeMin = timeToMinutes(settings.close_hour, true);
    const minDur = Math.max(step, settings.min_duration_minutes || 120);
    const maxDur = Math.max(minDur, settings.max_duration_minutes || 1440);
    const cappedMaxDur = full24 ? maxDur : Math.min(maxDur, Math.max(minDur, closeMin - startMin));
    const nextDayWord = t('order.nextDayTag');

    const opts: EndSlotOption[] = [];
    for (let d = minDur; d <= cappedMaxDur; d += step) {
      const totalEndMin = startMin + d;
      const dayOffset = totalEndMin >= 1440 ? 1 : 0;
      const endTime = minutesToHhmm(totalEndMin);
      const endDate = addDaysToYmd(selectedDate, dayOffset);
      const hoursText = t('order.durationHours', { hours: formatHoursNumber(d) });
      let label: string;
      if (totalEndMin === 1440) {
        label = `24:00 (${hoursText})`;
      } else if (dayOffset > 0) {
        label = `${endTime} · ${nextDayWord} (${hoursText})`;
      } else {
        label = `${endTime} (${hoursText})`;
      }
      opts.push({ durationMinutes: d, endDate, endTime, label });
    }
    return opts;
  }, [settings, effectiveStartTime, selectedDate, t]);

  const selectedEndOption = useMemo(() => {
    if (endOptions.length === 0) return null;
    return (
      endOptions.find((o) => o.durationMinutes === durationMinutes) ??
      endOptions[endOptions.length - 1]
    );
  }, [endOptions, durationMinutes]);

  const quickDurationOptions = useMemo(() => {
    const candidates = [120, 240, 480, 1440];
    return candidates.filter((d) => endOptions.some((o) => o.durationMinutes === d));
  }, [endOptions]);

  const bookingStageCheckpoints = useMemo(
    () => checkpoints.filter((c) => c.active && c.stage === 'booking'),
    [checkpoints]
  );

  const hasOngoingBooking = useMemo(() => {
    if (!loadedAtMs) return false;
    return myBookings.some(
      (b) =>
        (b.status === 'confirmed' || b.status === 'pending') &&
        new Date(b.end_iso).getTime() > loadedAtMs
    );
  }, [myBookings, loadedAtMs]);

  const isSelectedShortNotice = useMemo(() => {
    if (!settings || !loadedAtMs || settings.short_notice_window_days <= 0) return false;
    const startIso = localDateTimeToUtcIso(selectedDate, effectiveStartTime, settings.timezone);
    return isWithinShortNoticeWindow(startIso, settings, new Date(loadedAtMs));
  }, [settings, loadedAtMs, selectedDate, effectiveStartTime]);

  const overlappingResources = useMemo(() => {
    if (!settings || !selectedEndOption || activeResources.length === 0) return [];
    const startMs = Date.parse(
      localDateTimeToUtcIso(selectedDate, effectiveStartTime, settings.timezone)
    );
    const endMs = Date.parse(
      localDateTimeToUtcIso(
        selectedEndOption.endDate,
        selectedEndOption.endTime,
        settings.timezone
      )
    );
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];
    return activeResources.filter((r) => {
      const rStart = Date.parse(r.start_iso);
      const rEnd = Math.max(Date.parse(r.end_iso), loadedAtMs);
      return Number.isFinite(rStart) && Number.isFinite(rEnd) && rStart < endMs && startMs < rEnd;
    });
  }, [settings, selectedEndOption, selectedDate, effectiveStartTime, activeResources, loadedAtMs]);

  function openOrderModal() {
    setFormError('');
    setCreatedBooking(null);
    setBookingStageFiles({});
    setAcceptedRules(false);
    setShowPdfInline(true);
    if (settings) {
      const defaultDur = Math.min(
        settings.max_duration_minutes,
        Math.max(settings.min_duration_minutes, 180)
      );
      setDurationMinutes(defaultDur);
    }
    setModalOpen(true);
  }

  async function handleOrderSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEndOption) return;
    setFormError('');
    setSubmitting(true);

    try {
      const res = await apiFetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: selectedDate,
          end_date: selectedEndOption.endDate,
          start_time: effectiveStartTime,
          end_time: selectedEndOption.endTime,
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
      <div className="row-between" style={{ gap: 12 }}>
        <div>
          <h1 className="page-title">{t('home.title')}</h1>
          <p className="page-subtitle">{t('home.subtitle')}</p>
        </div>
        {auth.authenticated && (
          <Link href="/bookings" className="btn btn-secondary btn-sm">
            ההזמנות שלי וקוד Nuki
          </Link>
        )}
      </div>

      {settings?.module_resources_enabled !== false && (
        <Link
          href="/resources"
          className="card-subtle row-between"
          style={{ textDecoration: 'none', padding: '10px 14px' }}
        >
          <div className="row" style={{ gap: 8, fontSize: 13.5 }}>
            <Package size={16} color="var(--primary)" />
            <span>{t('resources.clubroomBanner')}</span>
          </div>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--primary)' }}>
            לכיסאות ומקרר ←
          </span>
        </Link>
      )}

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
                      {evs.slice(0, 3).map((item) => (
                        <span
                          key={`${item.event.booking_id}-${item.isContinuation ? 'c' : 's'}`}
                          className={`cal-dot ${item.event.is_mine ? 'mine' : ''}`}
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
                {selectedEvents.map(({ event: ev, isContinuation }) => (
                  <div
                    key={`${ev.booking_id}-${isContinuation ? 'cont' : 'main'}`}
                    className="card-subtle row-between"
                    style={
                      ev.is_mine
                        ? { background: 'var(--surface-tint)', borderColor: 'rgba(30,77,59,0.22)' }
                        : undefined
                    }
                  >
                    <div>
                      <div className="mono ltr" style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {isContinuation
                          ? t('home.continuedFromPrev', { end: ev.end_time })
                          : formatBookingTimeRange(ev)}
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
                auth.resident?.clubroom_enabled === false ? (
                  <div className="alert alert-warn">{t('errors.clubroomDisabled')}</div>
                ) : (
                  <button
                    id="open-booking-btn"
                    type="button"
                    className="btn btn-primary btn-lg btn-full"
                    onClick={openOrderModal}
                  >
                    {t('home.reserveDateBtn', { date: shortSelected })}
                  </button>
                )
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
                  minHours: formatHoursNumber(settings.min_duration_minutes),
                  maxHours: formatHoursNumber(settings.max_duration_minutes),
                  guests: settings.max_guests,
                  activeLimit: settings.max_active_bookings_per_apt,
                  shortDays: settings.short_notice_window_days,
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
                {hasOngoingBooking && isSelectedShortNotice && (
                  <div className="alert alert-info">
                    {t('order.shortNoticeBadge', { days: settings.short_notice_window_days })}
                  </div>
                )}
                {overlappingResources.length > 0 && (
                  <div className="alert alert-warn" style={{ fontSize: 13 }}>
                    <strong>שימו לב לציוד ומקרר המועדון במועד זה: </strong>
                    {(() => {
                      const chairsOut = overlappingResources
                        .filter((r) => r.resource_type === 'chairs')
                        .reduce((acc, r) => acc + r.quantity, 0);
                      const fridgeItems = overlappingResources.filter(
                        (r) => r.resource_type === 'fridge'
                      );
                      const parts: string[] = [];
                      if (chairsOut > 0) {
                        parts.push(
                          `${chairsOut} כיסאות מושאלים לדיירים (נשמרו לפחות ${settings.chairs_reserved_for_clubroom} כיסאות במועדון)`
                        );
                      }
                      if (fridgeItems.length > 0) {
                        const tags = fridgeItems
                          .map((f) => FRIDGE_KOSHER_TAG_HE[f.kosher_tag] || 'כללי')
                          .join(', ');
                        parts.push(
                          `${fridgeItems.length} פריטים של דיירים שמורים במקרר (${tags}) — נא להשאיר מסומנים`
                        );
                      }
                      return parts.join(' · ');
                    })()}
                  </div>
                )}

                <div className="stack-sm">
                  <div className="form-grid-2">
                    <div className="field">
                      <label htmlFor="start-time" className="label">
                        {t('order.startTime')}
                      </label>
                      <select
                        id="start-time"
                        dir="ltr"
                        className="select"
                        value={effectiveStartTime}
                        onChange={(e) => setStartTime(e.target.value)}
                      >
                        {startSlots.map((tVal) => (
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
                        className="select"
                        value={selectedEndOption?.durationMinutes ?? ''}
                        onChange={(e) => setDurationMinutes(Number(e.target.value))}
                      >
                        {endOptions.map((opt) => (
                          <option key={opt.durationMinutes} value={opt.durationMinutes}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {quickDurationOptions.length > 0 && (
                    <div className="row" style={{ gap: 6 }}>
                      {quickDurationOptions.map((dur) => {
                        const active = selectedEndOption?.durationMinutes === dur;
                        return (
                          <button
                            key={dur}
                            type="button"
                            className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                            style={{ padding: '5px 11px', fontSize: 12.5 }}
                            onClick={() => setDurationMinutes(dur)}
                          >
                            {t('order.durationHours', { hours: formatHoursNumber(dur) })}
                          </button>
                        );
                      })}
                    </div>
                  )}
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
