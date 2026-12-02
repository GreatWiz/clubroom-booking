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
import { BOOKING_STATUS_HE, NUKI_STATUS_HE, PHOTO_STATUS_HE } from '@/lib/i18n/he';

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
    if (!confirm('לבטל את ההזמנה ולבטל את קוד הכניסה הזמני ב-Nuki?')) return;
    setBusyId(bookingId);
    setMessage('');
    try {
      const res = await apiFetch(`/api/bookings/${bookingId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setMessage(data.error || 'לא ניתן לבטל את ההזמנה.');
      } else {
        setMessage('ההזמנה בוטלה והמפתח הזמני ב-Nuki הוסר.');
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
          יש להתחבר כדי לצפות בהזמנות שלך
        </h1>
        <p className="page-subtitle">
          צפייה בקוד הכניסה הזמני של Nuki והפעלת אשף צילומי הכניסה והיציאה.
        </p>
        <Link href="/login" className="btn btn-primary btn-lg">
          התחברות
        </Link>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 className="page-title">ההזמנות שלי ומפתח חכם</h1>
          <p className="page-subtitle">
            צפו בקוד הכניסה ל-Nuki, הוסיפו ליומן והפעילו את אשף צילומי הכניסה והיציאה.
          </p>
        </div>
        <Link href="/" className="btn btn-primary">
          הזמנה חדשה
        </Link>
      </div>

      {message && <div className="alert alert-info">{message}</div>}

      {authenticated === null ? (
        <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--ink-muted)' }}>
          טוען את ההזמנות שלך...
        </div>
      ) : bookings.length === 0 ? (
        <div className="card stack-md" style={{ textAlign: 'center', padding: 42 }}>
          <div style={{ fontWeight: 600, fontSize: 17 }}>עדיין אין הזמנות</div>
          <div style={{ color: 'var(--ink-muted)', fontSize: 14 }}>
            בחרו תאריך פנוי בלוח השנה כדי להזמין את מועדון הדיירים לאירוע הבא שלכם.
          </div>
          <div>
            <Link href="/" className="btn btn-primary">
              מעבר ללוח השנה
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
                        {b.event_title || 'הזמנת מועדון הדיירים'}
                      </h2>
                      <span className={`badge badge-${b.status}`}>{BOOKING_STATUS_HE[b.status]}</span>
                    </div>
                    <div className="row" style={{ marginTop: 6, fontSize: 13.5, color: 'var(--ink-muted)' }}>
                      <Clock size={14} />
                      <span className="mono ltr">
                        {b.date} · {b.start_time}–{b.end_time}
                      </span>
                      <span>· {b.guests_count} אורחים</span>
                      <span className="ltr">· {b.booking_id}</span>
                    </div>
                  </div>

                  <div className="row">
                    {active && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => triggerIcsDownload(b.booking_id, b.date)}
                      >
                        <CalendarPlus size={15} /> הוסף ליומן
                      </button>
                    )}
                    {active && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={busyId === b.booking_id}
                        onClick={() => handleCancel(b.booking_id)}
                      >
                        <Trash2 size={14} /> ביטול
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
                          ? 'קוד כניסה לקודן Nuki'
                          : 'הזמנה לאפליקציית Nuki'}
                      </div>
                      <div className="access-pass-code ltr">
                        {b.nuki_status === 'issued'
                          ? b.nuki_access_code
                          : NUKI_STATUS_HE[b.nuki_status]}
                      </div>
                      <div className="access-pass-meta">
                        {settings
                          ? `פעיל ${settings.buffer_before_minutes} דק׳ לפני ההתחלה ועד ${settings.buffer_after_minutes} דק׳ אחרי הסיום`
                          : 'גישה זמנית לזמן האירוע'}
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
                            <Check size={15} /> הועתק!
                          </>
                        ) : (
                          <>
                            <Copy size={15} /> העתק קוד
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
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>1. צילומי כניסה (לפני)</div>
                        <div style={{ marginTop: 4 }}>
                          <span className={`badge badge-${b.before_photos_status}`}>
                            {PHOTO_STATUS_HE[b.before_photos_status]}
                          </span>
                        </div>
                      </div>
                      <Link
                        href={`/wizard?booking=${b.booking_id}&stage=before`}
                        className="btn btn-primary btn-sm"
                      >
                        <Camera size={14} />{' '}
                        {b.before_photos_status === 'complete' ? 'צפייה' : 'התחל אשף'}
                        <ArrowLeft size={14} />
                      </Link>
                    </div>

                    <div className="card-subtle row-between">
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>2. צילומי יציאה (אחרי)</div>
                        <div style={{ marginTop: 4 }}>
                          <span className={`badge badge-${b.after_photos_status}`}>
                            {PHOTO_STATUS_HE[b.after_photos_status]}
                          </span>
                        </div>
                      </div>
                      <Link
                        href={`/wizard?booking=${b.booking_id}&stage=after`}
                        className="btn btn-accent btn-sm"
                      >
                        <Camera size={14} />{' '}
                        {b.after_photos_status === 'complete' ? 'צפייה' : 'התחל אשף'}
                        <ArrowLeft size={14} />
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
