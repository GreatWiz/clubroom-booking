'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Users,
  Camera,
  CheckCircle2,
  KeyRound,
  Plus,
  X,
} from 'lucide-react';
import type {
  Booking,
  BuildingSettings,
  PhotoCheckpoint,
  PublicCalendarEvent,
} from '@/lib/types';
import { compressImageFile } from '@/lib/client/image-compress';
import { apiFetch } from '@/lib/client/api';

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

  // Ordering modal state
  const [modalOpen, setModalOpen] = useState(false);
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
    refreshData();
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

  const beforeAfterCount = useMemo(
    () => checkpoints.filter((c) => c.active && c.stage !== 'booking').length,
    [checkpoints]
  );

  function openOrderModal() {
    setFormError('');
    setCreatedBooking(null);
    setBookingStageFiles({});
    setAcceptedRules(false);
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
          event_title: eventTitle || 'Private Gathering',
          guests_count: guestsCount,
          accepted_rules: acceptedRules,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(data.error || 'Could not complete reservation.');
        return;
      }

      const booking: Booking = data.booking;

      // Upload any optional booking-stage photos configured by the committee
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
      setFormError('Network error while creating booking.');
    } finally {
      setSubmitting(false);
    }
  }

  const monthLabel = viewMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const selectedLabel = new Date(`${selectedDate}T12:00:00`).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">Reserve the Club Room</h1>
          <p className="page-subtitle">
            Pick an available date below. Confirmed bookings receive instant temporary Nuki door access.
          </p>
        </div>

        {auth.authenticated ? (
          <button
            id="open-booking-btn"
            type="button"
            className="btn btn-primary btn-lg"
            onClick={openOrderModal}
          >
            <Plus size={18} /> Order for {selectedDate.slice(5)}
          </button>
        ) : (
          <Link href="/login" className="btn btn-primary btn-lg">
            Sign In to Reserve
          </Link>
        )}
      </div>

      {loading ? (
        <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-muted)' }}>
          Loading availability...
        </div>
      ) : (
        <div className="grid-2">
          {/* Calendar Card */}
          <section className="card" aria-label="Monthly availability calendar">
            <div className="cal-header">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))
                }
                aria-label="Previous month"
              >
                <ChevronLeft size={18} />
              </button>
              <div className="cal-month">{monthLabel}</div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() =>
                  setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))
                }
                aria-label="Next month"
              >
                <ChevronRight size={18} />
              </button>
            </div>

            <div className="cal-weekdays">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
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
                marginTop: 16,
                paddingTop: 12,
                borderTop: '1px solid var(--border)',
                fontSize: 12.5,
                color: 'var(--ink-muted)',
              }}
            >
              <span className="row" style={{ gap: 6 }}>
                <span className="cal-dot mine" /> Your booking
              </span>
              <span className="row" style={{ gap: 6 }}>
                <span className="cal-dot" /> Reserved by neighbor
              </span>
            </div>
          </section>

          {/* Selected Day Schedule */}
          <section className="card stack-md" aria-label="Selected date schedule">
            <div className="row-between">
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-soft)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                  Schedule
                </div>
                <h2 style={{ margin: '2px 0 0', fontSize: 19 }}>{selectedLabel}</h2>
              </div>
              {settings && (
                <span className="badge badge-neutral">
                  {settings.open_hour}–{settings.close_hour}
                </span>
              )}
            </div>

            {selectedEvents.length === 0 ? (
              <div className="card-subtle" style={{ textAlign: 'center', padding: '26px 16px' }}>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Open all day</div>
                <div style={{ fontSize: 13.5, color: 'var(--ink-muted)' }}>
                  No reservations on this date yet.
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
                      <div className="mono" style={{ fontSize: 13.5, fontWeight: 600 }}>
                        {ev.start_time} – {ev.end_time}
                      </div>
                      <div style={{ fontSize: 14, color: 'var(--ink-muted)', marginTop: 2 }}>
                        {ev.label}
                      </div>
                    </div>
                    <span className={`badge badge-${ev.status}`}>{ev.status}</span>
                  </div>
                ))}
              </div>
            )}

            {settings && (
              <div className="stack-sm" style={{ fontSize: 13, color: 'var(--ink-muted)', paddingTop: 6 }}>
                <div className="row" style={{ gap: 8 }}>
                  <Clock size={15} />
                  <span>
                    {settings.min_duration_minutes / 60}–{settings.max_duration_minutes / 60} hrs per
                    booking · {settings.buffer_before_minutes}m turnover buffer
                  </span>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <Users size={15} />
                  <span>
                    Up to {settings.max_guests} guests · {settings.max_bookings_per_apt_month}{' '}
                    bookings/month per apartment
                  </span>
                </div>
                <div className="row" style={{ gap: 8 }}>
                  <Camera size={15} />
                  <span>
                    Includes guided {beforeAfterCount}-spot Before &amp; After photo wizard
                  </span>
                </div>
              </div>
            )}

            {selectedDate >= todayStr &&
              (auth.authenticated ? (
                <button
                  type="button"
                  className="btn btn-primary btn-lg btn-full"
                  onClick={openOrderModal}
                >
                  Reserve Club Room on {selectedDate.slice(5)}
                </button>
              ) : (
                <Link href="/login" className="btn btn-primary btn-lg btn-full">
                  Sign In to Book This Date
                </Link>
              ))}
          </section>
        </div>
      )}

      {/* Ordering Modal */}
      {modalOpen && settings && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Order Club Room">
          <div className="modal-card stack-md">
            <div className="row-between">
              <h2 style={{ margin: 0, fontSize: 20 }}>
                {createdBooking ? 'Reservation Submitted' : `Order Club Room · ${selectedDate}`}
              </h2>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setModalOpen(false)}
                aria-label="Close"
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
                      ? 'Your booking is confirmed and a confirmation email with a calendar invite has been sent.'
                      : 'Your request has been sent to the building committee for approval.'}
                  </span>
                </div>

                {createdBooking.status === 'confirmed' &&
                  createdBooking.nuki_auth_type === 'keypad_pin' &&
                  createdBooking.nuki_access_code && (
                    <div className="access-pass">
                      <div>
                        <div className="access-pass-label">Temporary Nuki Keypad PIN</div>
                        <div className="access-pass-code">{createdBooking.nuki_access_code}</div>
                        <div className="access-pass-meta">
                          Active {settings.buffer_before_minutes}m before start to{' '}
                          {settings.buffer_after_minutes}m after end
                        </div>
                      </div>
                      <KeyRound size={28} opacity={0.85} />
                    </div>
                  )}

                {createdBooking.status === 'confirmed' &&
                  createdBooking.nuki_auth_type === 'app_invite' && (
                    <div className="alert alert-info">
                      <strong>Nuki App Access:</strong>{' '}
                      {createdBooking.nuki_status === 'scheduled'
                        ? 'Your temporary Nuki App invite will be emailed automatically 24 hours before your event.'
                        : 'Your temporary Nuki App invite has been issued! Check your inbox.'}
                    </div>
                  )}

                <div className="row">
                  <Link
                    href={`/wizard?booking=${createdBooking.booking_id}&stage=before`}
                    className="btn btn-primary"
                    style={{ flex: 1 }}
                  >
                    <Camera size={16} /> Preview Check-In Wizard
                  </Link>
                  <Link href="/bookings" className="btn btn-secondary" style={{ flex: 1 }}>
                    View My Bookings
                  </Link>
                </div>
              </div>
            ) : (
              <form onSubmit={handleOrderSubmit} className="stack-md">
                {formError && <div className="alert alert-error">{formError}</div>}

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="start-time" className="label">
                      Start Time
                    </label>
                    <select
                      id="start-time"
                      className="select"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                    >
                      {timeSlots.slice(0, -1).map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field">
                    <label htmlFor="end-time" className="label">
                      End Time
                    </label>
                    <select
                      id="end-time"
                      className="select"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                    >
                      {timeSlots.slice(1).map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor="event-title" className="label">
                      Event Name (private)
                    </label>
                    <input
                      id="event-title"
                      type="text"
                      className="input"
                      placeholder="Birthday Dinner"
                      value={eventTitle}
                      onChange={(e) => setEventTitle(e.target.value)}
                    />
                  </div>

                  <div className="field">
                    <label htmlFor="guests-count" className="label">
                      Expected Guests (max {settings.max_guests})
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
                    <div style={{ fontWeight: 700, fontSize: 13 }}>Booking Attachments</div>
                    {bookingStageCheckpoints.map((cp) => (
                      <div key={cp.checkpoint_id} className="field">
                        <label className="label">
                          {cp.label} {cp.required ? '*' : '(optional)'}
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

                <div className="card-subtle stack-sm">
                  <div style={{ fontWeight: 700, fontSize: 13 }}>
                    Club Room House Rules &amp; Photo Walkthrough
                  </div>
                  <div
                    style={{
                      fontSize: 13,
                      color: 'var(--ink-muted)',
                      whiteSpace: 'pre-line',
                      lineHeight: 1.5,
                    }}
                  >
                    {settings.rules_markdown}
                  </div>
                  <label className="row" style={{ fontSize: 13.5, fontWeight: 600, cursor: 'pointer', marginTop: 4 }}>
                    <input
                      id="accept-rules"
                      type="checkbox"
                      checked={acceptedRules}
                      onChange={(e) => setAcceptedRules(e.target.checked)}
                    />
                    <span>I agree to the house rules and Before/After photo wizard.</span>
                  </label>
                </div>

                <button
                  id="submit-booking-btn"
                  type="submit"
                  className="btn btn-primary btn-lg btn-full"
                  disabled={submitting || !acceptedRules}
                >
                  {submitting
                    ? 'Reserving & generating key...'
                    : settings.require_admin_approval
                      ? 'Submit Booking Request'
                      : 'Confirm Reservation'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
