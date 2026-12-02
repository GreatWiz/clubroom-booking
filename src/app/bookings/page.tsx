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
  ArrowRight,
  Clock,
} from 'lucide-react';
import type { Booking, BuildingSettings } from '@/lib/types';
import { apiFetch, triggerIcsDownload } from '@/lib/client/api';

export default function MyBookingsPage() {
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
    if (!confirm('Cancel this booking and revoke its temporary Nuki door access?')) return;
    setBusyId(bookingId);
    setMessage('');
    try {
      const res = await apiFetch(`/api/bookings/${bookingId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.error || 'Could not cancel booking.');
      } else {
        setMessage('Booking cancelled and temporary Nuki access revoked.');
        await load();
      }
    } finally {
      setBusyId(null);
    }
  }

  if (authenticated === false) {
    return (
      <div className="card stack-md" style={{ maxWidth: 460, margin: '36px auto', textAlign: 'center' }}>
        <h1 className="page-title" style={{ fontSize: 22 }}>
          Sign in to view your bookings
        </h1>
        <p className="page-subtitle">
          Access your temporary Nuki door PINs and Before/After photo walkthroughs.
        </p>
        <Link href="/login" className="btn btn-primary btn-lg">
          Sign In
        </Link>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">My Bookings &amp; Access Pass</h1>
          <p className="page-subtitle">
            View your Nuki door keys, export calendar invites, and launch your Check-In / Check-Out photo wizards.
          </p>
        </div>
        <Link href="/" className="btn btn-primary">
          New Reservation
        </Link>
      </div>

      {message && <div className="alert alert-info">{message}</div>}

      {authenticated === null ? (
        <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--ink-muted)' }}>
          Loading your bookings...
        </div>
      ) : bookings.length === 0 ? (
        <div className="card stack-md" style={{ textAlign: 'center', padding: 42 }}>
          <div style={{ fontWeight: 600, fontSize: 17 }}>No bookings yet</div>
          <div style={{ color: 'var(--ink-muted)', fontSize: 14 }}>
            Pick a date on the calendar to reserve the club room for your next gathering.
          </div>
          <div>
            <Link href="/" className="btn btn-primary">
              Browse Calendar
            </Link>
          </div>
        </div>
      ) : (
        <div className="stack-md">
          {bookings.map((b) => {
            const active = b.status === 'confirmed' || b.status === 'pending';
            return (
              <article key={b.booking_id} className="card stack-md">
                <div className="row-between">
                  <div>
                    <div className="row" style={{ gap: 8 }}>
                      <h2 style={{ margin: 0, fontSize: 18 }}>
                        {b.event_title || 'Club Room Reservation'}
                      </h2>
                      <span className={`badge badge-${b.status}`}>{b.status}</span>
                    </div>
                    <div className="row" style={{ marginTop: 6, fontSize: 13.5, color: 'var(--ink-muted)' }}>
                      <Clock size={14} />
                      <span className="mono">
                        {b.date} · {b.start_time}–{b.end_time}
                      </span>
                      <span>· {b.guests_count} guests</span>
                      <span>· ID {b.booking_id}</span>
                    </div>
                  </div>

                  <div className="row">
                    {active && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => triggerIcsDownload(b.booking_id, b.date)}
                      >
                        <CalendarPlus size={15} /> .ics
                      </button>
                    )}
                    {active && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busyId === b.booking_id}
                        onClick={() => handleCancel(b.booking_id)}
                      >
                        <Trash2 size={14} /> Cancel
                      </button>
                    )}
                  </div>
                </div>

                {/* Nuki Access Pass */}
                {b.status === 'confirmed' && b.nuki_auth_type !== 'none' && (
                  <div className="access-pass">
                    <div>
                      <div className="access-pass-label">
                        {b.nuki_auth_type === 'keypad_pin'
                          ? 'Nuki Keypad PIN Code'
                          : 'Nuki Smart Lock App Invite'}
                      </div>
                      <div className="access-pass-code">
                        {b.nuki_status === 'issued'
                          ? b.nuki_access_code
                          : b.nuki_status === 'scheduled'
                            ? 'Scheduled (24h before)'
                            : b.nuki_status === 'failed'
                              ? 'Pending retry'
                              : b.nuki_status}
                      </div>
                      <div className="access-pass-meta">
                        {settings
                          ? `Valid ${settings.buffer_before_minutes}m before start until ${settings.buffer_after_minutes}m after end`
                          : 'Temporary time-limited access'}
                      </div>
                    </div>

                    {b.nuki_auth_type === 'keypad_pin' && b.nuki_status === 'issued' ? (
                      <button
                        type="button"
                        className="btn btn-pass btn-sm"
                        onClick={() => copyPin(b.booking_id, b.nuki_access_code)}
                      >
                        {copiedId === b.booking_id ? (
                          <>
                            <Check size={15} /> Copied
                          </>
                        ) : (
                          <>
                            <Copy size={15} /> Copy PIN
                          </>
                        )}
                      </button>
                    ) : (
                      <KeyRound size={24} opacity={0.85} />
                    )}
                  </div>
                )}

                {/* Guided Before & After Photo Wizard Launchers */}
                {(b.status === 'confirmed' || b.status === 'completed') && (
                  <div className="compare-grid">
                    <div className="card-subtle row-between">
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>1. Check-In (Before)</div>
                        <div style={{ marginTop: 4 }}>
                          <span className={`badge badge-${b.before_photos_status}`}>
                            {b.before_photos_status.replace('_', ' ')}
                          </span>
                        </div>
                      </div>
                      <Link
                        href={`/wizard?booking=${b.booking_id}&stage=before`}
                        className="btn btn-primary btn-sm"
                      >
                        <Camera size={14} />{' '}
                        {b.before_photos_status === 'complete' ? 'Review' : 'Start Wizard'}
                        <ArrowRight size={14} />
                      </Link>
                    </div>

                    <div className="card-subtle row-between">
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>2. Check-Out (After)</div>
                        <div style={{ marginTop: 4 }}>
                          <span className={`badge badge-${b.after_photos_status}`}>
                            {b.after_photos_status.replace('_', ' ')}
                          </span>
                        </div>
                      </div>
                      <Link
                        href={`/wizard?booking=${b.booking_id}&stage=after`}
                        className="btn btn-accent btn-sm"
                      >
                        <Camera size={14} />{' '}
                        {b.after_photos_status === 'complete' ? 'Review' : 'Start Wizard'}
                        <ArrowRight size={14} />
                      </Link>
                    </div>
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
