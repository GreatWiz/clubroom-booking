'use client';

import type {
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  PhotoStage,
  PublicCalendarEvent,
  Resident,
} from '@/lib/types';
import { DEFAULT_CHECKPOINTS, DEFAULT_SETTINGS } from '@/lib/types';
import { DEFAULT_TEXTS, mergeTexts } from '@/lib/i18n/texts';
import { getBookingEndDate, validateBookingCandidate } from '@/lib/bookings/rules';
import { computeUsageStatsBundle } from '@/lib/stats/usage-stats';

interface StaticDemoDb {
  settings: BuildingSettings;
  residents: Resident[];
  bookings: Booking[];
  checkpoints: PhotoCheckpoint[];
  photos: InspectionPhoto[];
  photoDataUrls: Record<string, string>; // photo_id -> data:image/jpeg;base64,...
  texts?: Record<string, string>;
  rulesPdfDataUrl?: string;
  auditLogs: AuditLogEntry[];
  sessionResidentId: string | null;
  pendingOtp?: { residentId: string; code: string; token: string };
}

const STORAGE_KEY = 'clubroom_static_demo_he_v5';

function buildSeedDb(): StaticDemoDb {
  const today = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const tomorrow = fmt(new Date(today.getTime() + 24 * 60 * 60 * 1000));
  const nextWeek = fmt(new Date(today.getTime() + 4 * 24 * 60 * 60 * 1000));
  const tenDaysAgo = new Date(today.getTime() - 10 * 24 * 60 * 60 * 1000);
  const fiveDaysAgo = new Date(today.getTime() - 5 * 24 * 60 * 60 * 1000);
  const tenDaysAgoDate = fmt(tenDaysAgo);
  const fiveDaysAgoDate = fmt(fiveDaysAgo);
  const nowIso = today.toISOString();

  return {
    settings: { ...DEFAULT_SETTINGS },
    residents: [
      {
        resident_id: 'RES-ADMIN',
        full_name: 'מאיה לוי (ועד הבית)',
        apartment: '1א',
        email: 'admin@oakwood.house',
        phone_e164: '+972501111111',
        role: 'admin',
        status: 'active',
        preferred_channel: 'email',
        notes: 'יו"ר ועד הבית',
      },
      {
        resident_id: 'RES-001',
        full_name: 'דנה כהן',
        apartment: '4ב',
        email: 'dana@oakwood.house',
        phone_e164: '+972502222222',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'בעלת דירה',
      },
      {
        resident_id: 'RES-002',
        full_name: 'עומר שפירא',
        apartment: '7ג',
        email: 'omer@oakwood.house',
        phone_e164: '+972503333333',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'שוכר',
      },
      {
        resident_id: 'RES-003',
        full_name: 'נועה ברק',
        apartment: '9ד',
        email: 'noa@oakwood.house',
        phone_e164: '+972504444444',
        role: 'resident',
        status: 'active',
        preferred_channel: 'email',
        notes: 'בעלת דירה',
      },
    ],
    bookings: [
      {
        booking_id: `BK-${tomorrow.replace(/-/g, '')}-DEMO1`,
        resident_id: 'RES-001',
        apartment: '4ב',
        resident_name: 'דנה כהן',
        date: tomorrow,
        start_time: '18:00',
        end_time: '21:00',
        start_iso: `${tomorrow}T16:00:00.000Z`,
        end_iso: `${tomorrow}T19:00:00.000Z`,
        event_title: 'ארוחת יום הולדת משפחתית',
        guests_count: 14,
        status: 'confirmed',
        nuki_auth_id: 'demo-auth-1',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '482917',
        nuki_status: 'issued',
        before_photos_status: 'not_started',
        after_photos_status: 'not_started',
        post_booking_reminder_sent: false,
        overdue_alert_sent: false,
        created_at: fiveDaysAgo.toISOString(),
        updated_at: fiveDaysAgo.toISOString(),
        admin_notes: '',
      },
      {
        booking_id: `BK-${nextWeek.replace(/-/g, '')}-DEMO2`,
        resident_id: 'RES-002',
        apartment: '7ג',
        resident_name: 'עומר שפירא',
        date: nextWeek,
        start_time: '16:00',
        end_time: '19:30',
        start_iso: `${nextWeek}T14:00:00.000Z`,
        end_iso: `${nextWeek}T17:30:00.000Z`,
        event_title: 'מפגש ילדים ומשחקי קופסה',
        guests_count: 10,
        status: 'confirmed',
        nuki_auth_id: 'demo-auth-2',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '739154',
        nuki_status: 'issued',
        before_photos_status: 'not_started',
        after_photos_status: 'not_started',
        post_booking_reminder_sent: false,
        overdue_alert_sent: false,
        created_at: nowIso,
        updated_at: nowIso,
        admin_notes: '',
      },
      {
        booking_id: `BK-${tenDaysAgoDate.replace(/-/g, '')}-HIST1`,
        resident_id: 'RES-001',
        apartment: '4ב',
        resident_name: 'דנה כהן',
        date: tenDaysAgoDate,
        start_time: '17:00',
        end_time: '20:00',
        start_iso: `${tenDaysAgoDate}T15:00:00.000Z`,
        end_iso: `${tenDaysAgoDate}T18:00:00.000Z`,
        event_title: 'ערב סרט משפחתי',
        guests_count: 12,
        status: 'completed',
        nuki_auth_id: '',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '',
        nuki_status: 'cleaned_up',
        before_photos_status: 'complete',
        after_photos_status: 'complete',
        post_booking_reminder_sent: true,
        overdue_alert_sent: false,
        created_at: new Date(tenDaysAgo.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString(),
        updated_at: tenDaysAgo.toISOString(),
        admin_notes: '',
      },
      {
        booking_id: `BK-${fiveDaysAgoDate.replace(/-/g, '')}-HIST2`,
        resident_id: 'RES-002',
        apartment: '7ג',
        resident_name: 'עומר שפירא',
        date: fiveDaysAgoDate,
        start_time: '19:00',
        end_time: '22:00',
        start_iso: `${fiveDaysAgoDate}T17:00:00.000Z`,
        end_iso: `${fiveDaysAgoDate}T20:00:00.000Z`,
        event_title: 'אירוע משפחתי',
        guests_count: 18,
        status: 'cancelled',
        nuki_auth_id: '',
        nuki_auth_type: 'keypad_pin',
        nuki_access_code: '',
        nuki_status: 'revoked',
        before_photos_status: 'not_started',
        after_photos_status: 'not_started',
        post_booking_reminder_sent: false,
        overdue_alert_sent: false,
        created_at: tenDaysAgo.toISOString(),
        updated_at: new Date(new Date(`${fiveDaysAgoDate}T17:00:00.000Z`).getTime() - 6 * 60 * 60 * 1000).toISOString(),
        admin_notes: '',
      },
    ],
    checkpoints: [...DEFAULT_CHECKPOINTS],
    photos: [],
    photoDataUrls: {},
    auditLogs: [
      {
        timestamp: nowIso,
        actor_id: 'SYSTEM',
        action: 'STATIC_DEMO_INIT',
        booking_id: '',
        status: 'ok',
        details: 'אתחול תצוגת דמו מקומית בדפדפן',
      },
    ],
    sessionResidentId: 'RES-001',
  };
}

function loadDb(): StaticDemoDb {
  if (typeof window === 'undefined') return buildSeedDb();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seed = buildSeedDb();
      saveDb(seed);
      return seed;
    }
    return JSON.parse(raw) as StaticDemoDb;
  } catch {
    const seed = buildSeedDb();
    saveDb(seed);
    return seed;
  }
}

function saveDb(db: StaticDemoDb): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    // localStorage quota exceeded on very large photo sets
  }
}

function generateDemoNukiPin(): string {
  while (true) {
    let pin = '';
    for (let i = 0; i < 6; i++) {
      pin += String(1 + Math.floor(Math.random() * 9));
    }
    if (!pin.startsWith('12')) return pin;
  }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getStageCheckpoints(checkpoints: PhotoCheckpoint[], stage: PhotoStage): PhotoCheckpoint[] {
  return checkpoints
    .filter((c) => c.active && (stage === 'booking' ? c.stage === 'booking' : c.stage === stage || c.stage === 'both'))
    .sort((a, b) => a.sort_order - b.sort_order);
}

function computePhotoStatus(
  checkpoints: PhotoCheckpoint[],
  photos: InspectionPhoto[],
  stage: 'before' | 'after'
): Booking['before_photos_status'] {
  const applicable = getStageCheckpoints(checkpoints, stage);
  if (applicable.length === 0) return 'complete';
  const uploaded = new Set(photos.filter((p) => p.stage === stage).map((p) => p.checkpoint_id));
  if (uploaded.size === 0) return 'not_started';
  const reqDone = applicable.filter((c) => c.required).every((c) => uploaded.has(c.checkpoint_id));
  return reqDone ? 'complete' : 'partial';
}

export function getStaticPhotoDataUrl(photoId: string): string | null {
  const db = loadDb();
  return db.photoDataUrls[photoId] ?? null;
}

export function buildStaticBookingIcs(bookingId: string): string | null {
  const db = loadDb();
  const b = db.bookings.find((x) => x.booking_id === bookingId);
  if (!b) return null;
  const fmt = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClubRoomBooking//EN',
    'BEGIN:VEVENT',
    `UID:${b.booking_id}@clubroom.local`,
    `DTSTAMP:${fmt(new Date().toISOString())}`,
    `DTSTART:${fmt(b.start_iso)}`,
    `DTEND:${fmt(b.end_iso)}`,
    `SUMMARY:${db.settings.building_name} Club Room — ${b.event_title || `Apt ${b.apartment}`}`,
    `DESCRIPTION:Door Keypad PIN: ${b.nuki_access_code || 'See app'}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

export async function handleStaticDemoApi(path: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method || 'GET').toUpperCase();
  const url = new URL(path, 'http://local.demo');
  const pathname = url.pathname;
  const db = loadDb();
  const current = db.residents.find((r) => r.resident_id === db.sessionResidentId) ?? null;

  // --- AUTH ---
  if (pathname === '/api/auth/me' && method === 'GET') {
    return jsonResponse({
      authenticated: Boolean(current),
      demoMode: true,
      staticDemo: true,
      buildingName: db.settings.building_name,
      resident: current ?? undefined,
    });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    db.sessionResidentId = null;
    saveDb(db);
    return jsonResponse({ ok: true });
  }

  if (pathname === '/api/auth/request-otp' && method === 'POST') {
    const body = JSON.parse(String(init?.body || '{}')) as { identifier?: string };
    const id = (body.identifier || '').trim().toLowerCase();
    const digits = id.replace(/[^\d+]/g, '');
    const match = db.residents.find(
      (r) =>
        r.email.toLowerCase() === id ||
        r.phone_e164.replace(/[^\d+]/g, '') === (digits.startsWith('+') ? digits : `+${digits}`)
    );
    if (!match || match.status !== 'active') {
      return jsonResponse(
        {
          error:
            'הדייר לא נמצא במאגר הדמו. נסו admin@oakwood.house, dana@oakwood.house או +972503333333.',
        },
        404
      );
    }
    const code = String(100000 + Math.floor(Math.random() * 900000));
    const token = `demo-otp-${Date.now()}`;
    db.pendingOtp = { residentId: match.resident_id, code, token };
    saveDb(db);
    return jsonResponse({
      ok: true,
      challengeToken: token,
      channel: 'email',
      // Mirrors the server: no masked email (enumeration-safe) and a 60 s resend cooldown.
      resendAfterSeconds: 60,
      demoCode: code,
    });
  }

  if (pathname === '/api/auth/verify-otp' && method === 'POST') {
    const body = JSON.parse(String(init?.body || '{}')) as { challengeToken?: string; code?: string };
    if (!db.pendingOtp || db.pendingOtp.token !== body.challengeToken || db.pendingOtp.code !== body.code) {
      return jsonResponse({ error: 'קוד האימות שגוי. נסו שוב.' }, 401);
    }
    const resident = db.residents.find((r) => r.resident_id === db.pendingOtp?.residentId);
    if (!resident) return jsonResponse({ error: 'הדייר לא נמצא.' }, 404);
    db.sessionResidentId = resident.resident_id;
    db.pendingOtp = undefined;
    saveDb(db);
    return jsonResponse({ ok: true, resident, token: 'static-demo-token' });
  }

  // --- BOOKINGS ---
  if (pathname === '/api/bookings' && method === 'GET') {
    const calendar: PublicCalendarEvent[] = db.bookings
      .filter((b) => b.status === 'confirmed' || b.status === 'pending')
      .map((b) => {
        const isMine = Boolean(current && b.resident_id === current.resident_id);
        const isAdmin = current?.role === 'admin';
        const showApt = isMine || isAdmin || db.settings.show_apartment_on_calendar;
        return {
          booking_id: b.booking_id,
          date: b.date,
          end_date: getBookingEndDate(b),
          start_time: b.start_time,
          end_time: b.end_time,
          start_iso: b.start_iso,
          end_iso: b.end_iso,
          status: b.status,
          label: isMine
            ? b.event_title || `ההזמנה שלך (דירה ${b.apartment})`
            : showApt
              ? `שמור · דירה ${b.apartment}`
              : b.status === 'pending'
                ? 'ממתין לאישור'
                : 'שמור',
          is_mine: isMine,
          apartment: showApt ? b.apartment : undefined,
        };
      });

    const myBookings = current
      ? db.bookings
          .filter((b) => b.resident_id === current.resident_id)
          .sort((a, b) => b.start_iso.localeCompare(a.start_iso))
      : [];

    return jsonResponse({
      settings: db.settings,
      calendar,
      myBookings,
      checkpoints: db.checkpoints.filter((c) => c.active),
    });
  }

  if (pathname === '/api/bookings' && method === 'POST') {
    if (!current) return jsonResponse({ error: 'יש להתחבר לפני ביצוע הזמנה.' }, 401);
    const body = JSON.parse(String(init?.body || '{}')) as {
      date: string;
      end_date?: string;
      start_time: string;
      end_time: string;
      event_title?: string;
      guests_count?: number;
      accepted_rules?: boolean;
    };

    const validation = validateBookingCandidate(
      {
        date: body.date,
        end_date: body.end_date,
        start_time: body.start_time,
        end_time: body.end_time,
        event_title: body.event_title || 'אירוע פרטי',
        guests_count: Number(body.guests_count || 10),
        accepted_rules: Boolean(body.accepted_rules),
      },
      current,
      db.bookings,
      db.settings,
      new Date(),
      mergeTexts(db.texts ?? {})
    );

    if (!validation.valid || !validation.startIso || !validation.endIso) {
      return jsonResponse({ error: validation.error || 'לא ניתן להשלים את ההזמנה.' }, 409);
    }

    const nowIso = new Date().toISOString();
    const status: Booking['status'] = db.settings.require_admin_approval ? 'pending' : 'confirmed';
    const mode = db.settings.nuki_mode;
    const booking: Booking = {
      booking_id: `BK-${body.date.replace(/-/g, '')}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`,
      resident_id: current.resident_id,
      apartment: current.apartment,
      resident_name: current.full_name,
      date: body.date,
      start_time: body.start_time,
      end_time: validation.normalizedEndTime || body.end_time,
      start_iso: validation.startIso,
      end_iso: validation.endIso,
      event_title: (body.event_title || 'אירוע פרטי').slice(0, 80),
      guests_count: Number(body.guests_count || 10),
      status,
      nuki_auth_id: status === 'confirmed' && mode !== 'disabled' ? `demo-auth-${Date.now()}` : '',
      nuki_auth_type: mode === 'disabled' ? 'none' : mode,
      nuki_access_code:
        status === 'confirmed' && mode === 'keypad_pin'
          ? generateDemoNukiPin()
          : status === 'confirmed' && mode === 'app_invite'
            ? 'NUKI-APP-INVITE-DEMO'
            : '',
      nuki_status:
        mode === 'disabled' ? 'not_required' : status === 'confirmed' ? 'issued' : 'scheduled',
      before_photos_status: 'not_started',
      after_photos_status: 'not_started',
      post_booking_reminder_sent: false,
      overdue_alert_sent: false,
      created_at: nowIso,
      updated_at: nowIso,
      admin_notes: '',
    };
    db.bookings.push(booking);
    saveDb(db);
    return jsonResponse({ ok: true, booking }, 201);
  }

  // --- SINGLE BOOKING PHOTOS ---
  const photosMatch = /^\/api\/bookings\/([^/]+)\/photos$/.exec(pathname);
  if (photosMatch) {
    if (!current) return jsonResponse({ error: 'יש להתחבר תחילה.' }, 401);
    const bookingId = decodeURIComponent(photosMatch[1]);
    const booking = db.bookings.find((b) => b.booking_id === bookingId);
    if (!booking) return jsonResponse({ error: 'ההזמנה לא נמצאה.' }, 404);
    if (current.role !== 'admin' && booking.resident_id !== current.resident_id) {
      return jsonResponse({ error: 'אין הרשאה להזמנה זו.' }, 403);
    }

    if (method === 'GET') {
      const stage = (url.searchParams.get('stage') || 'before') as PhotoStage;
      return jsonResponse({
        booking,
        stage,
        checkpoints: getStageCheckpoints(db.checkpoints, stage),
        photos: db.photos.filter((p) => p.booking_id === bookingId),
      });
    }

    if (method === 'POST' && init?.body instanceof FormData) {
      const fd = init.body;
      const file = fd.get('file');
      const checkpointId = String(fd.get('checkpoint_id') || '');
      const stage = String(fd.get('stage') || 'before') as PhotoStage;
      const residentNote = String(fd.get('resident_note') || '');
      if (!(file instanceof File)) return jsonResponse({ error: 'לא נבחרה תמונה.' }, 400);

      const cp = db.checkpoints.find((c) => c.checkpoint_id === checkpointId);
      if (!cp) return jsonResponse({ error: 'נקודת צילום לא תקינה.' }, 400);

      const dataUrl = await fileToDataUrl(file);
      const photoId = `PHO-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      const photo: InspectionPhoto = {
        photo_id: photoId,
        booking_id: bookingId,
        checkpoint_id: checkpointId,
        checkpoint_label: cp.label,
        stage,
        storage_file_id: photoId,
        uploaded_by: current.resident_id,
        uploaded_at: new Date().toISOString(),
        resident_note: residentNote,
        admin_review_status: 'pending',
      };

      const existingIdx = db.photos.findIndex(
        (p) => p.booking_id === bookingId && p.checkpoint_id === checkpointId && p.stage === stage
      );
      if (existingIdx === -1) db.photos.push(photo);
      else db.photos[existingIdx] = photo;
      db.photoDataUrls[photoId] = dataUrl;

      const bPhotos = db.photos.filter((p) => p.booking_id === bookingId);
      if (stage === 'before') {
        booking.before_photos_status = computePhotoStatus(db.checkpoints, bPhotos, 'before');
      } else if (stage === 'after') {
        booking.after_photos_status = computePhotoStatus(db.checkpoints, bPhotos, 'after');
      }
      saveDb(db);
      return jsonResponse({ ok: true, photo, photoUrl: `/api/photos/${photoId}`, booking });
    }
  }

  // --- SINGLE BOOKING APPROVE/REJECT/DELETE ---
  const singleBookingMatch = /^\/api\/bookings\/([^/]+)$/.exec(pathname);
  if (singleBookingMatch) {
    if (!current) return jsonResponse({ error: 'נדרשת התחברות.' }, 401);
    const bookingId = decodeURIComponent(singleBookingMatch[1]);
    const booking = db.bookings.find((b) => b.booking_id === bookingId);
    if (!booking) return jsonResponse({ error: 'ההזמנה לא נמצאה.' }, 404);

    if (method === 'DELETE') {
      if (current.role !== 'admin' && booking.resident_id !== current.resident_id) {
        return jsonResponse({ error: 'אין הרשאה.' }, 403);
      }
      booking.status = 'cancelled';
      if (booking.nuki_status === 'issued') booking.nuki_status = 'revoked';
      saveDb(db);
      return jsonResponse({ ok: true, booking });
    }

    if (method === 'PATCH') {
      if (current.role !== 'admin') return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      const body = JSON.parse(String(init?.body || '{}')) as { action: 'approve' | 'reject' };
      if (body.action === 'reject') {
        booking.status = 'rejected';
      } else {
        booking.status = 'confirmed';
        if (db.settings.nuki_mode === 'keypad_pin') {
          booking.nuki_access_code = generateDemoNukiPin();
          booking.nuki_status = 'issued';
        } else if (db.settings.nuki_mode === 'app_invite') {
          booking.nuki_access_code = 'NUKI-APP-INVITE-DEMO';
          booking.nuki_status = 'issued';
        }
      }
      saveDb(db);
      return jsonResponse({ ok: true, booking });
    }
  }

  // --- PHOTO REVIEW ---
  const photoReviewMatch = /^\/api\/photos\/([^/]+)$/.exec(pathname);
  if (photoReviewMatch && method === 'PATCH') {
    if (!current || current.role !== 'admin') return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
    const photoId = decodeURIComponent(photoReviewMatch[1]);
    const body = JSON.parse(String(init?.body || '{}')) as {
      admin_review_status: InspectionPhoto['admin_review_status'];
    };
    const photo = db.photos.find((p) => p.photo_id === photoId);
    if (!photo) return jsonResponse({ error: 'הצילום לא נמצא.' }, 404);
    photo.admin_review_status = body.admin_review_status;
    saveDb(db);
    return jsonResponse({ ok: true, photo });
  }

  // --- CHECKPOINTS ---
  if (pathname === '/api/checkpoints') {
    if (method === 'GET') return jsonResponse({ checkpoints: db.checkpoints });
    if (method === 'PUT') {
      if (!current || current.role !== 'admin') return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      const body = JSON.parse(String(init?.body || '{}')) as { checkpoints: PhotoCheckpoint[] };
      db.checkpoints = body.checkpoints;
      saveDb(db);
      return jsonResponse({ ok: true, checkpoints: db.checkpoints });
    }
  }

  // --- ADMIN OVERVIEW ---
  if (pathname === '/api/admin/overview') {
    if (!current || current.role !== 'admin') {
      return jsonResponse(
        { error: 'נדרשת גישת ועד הבית. התחברו באמצעות admin@oakwood.house.' },
        403
      );
    }
    if (method === 'GET') {
      const stats = computeUsageStatsBundle({
        bookings: db.bookings,
        residents: db.residents,
        photos: db.photos,
        auditLogs: db.auditLogs,
        settings: db.settings,
      });
      return jsonResponse({
        demoMode: true,
        spreadsheetUrl: null,
        settings: db.settings,
        residents: db.residents,
        bookings: [...db.bookings].sort((a, b) => b.start_iso.localeCompare(a.start_iso)),
        checkpoints: db.checkpoints,
        photos: db.photos,
        auditLogs: [...db.auditLogs].reverse(),
        lockHealth: {
          configured: false,
          mockMode: true,
          smartlockId: 'DEMO-LOCK-01',
          name: 'דלת מועדון הדיירים (סימולטור Nuki)',
          online: true,
          batteryCharge: 88,
          batteryCritical: false,
          keypadPaired: true,
          activeAuthCount: db.bookings.filter((b) => b.nuki_status === 'issued').length,
          stateName: 'נעול',
        },
        stats,
      });
    }
    if (method === 'PATCH') {
      const body = JSON.parse(String(init?.body || '{}')) as
        | { type: 'settings'; settings: Partial<BuildingSettings> }
        | { type: 'resident'; resident: Resident };
      if (body.type === 'settings') {
        db.settings = { ...db.settings, ...body.settings };
        saveDb(db);
        return jsonResponse({ ok: true, settings: db.settings });
      }
      if (body.type === 'resident') {
        db.residents.push(body.resident);
        saveDb(db);
        return jsonResponse({ ok: true, resident: body.resident });
      }
    }
  }

  if (pathname === '/api/texts') {
    if (method === 'GET') {
      const overrides = db.texts ?? {};
      return jsonResponse({
        texts: mergeTexts(overrides),
        overrides,
        defaults: DEFAULT_TEXTS,
      });
    }
    if (method === 'PUT') {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      const body = JSON.parse(String(init?.body || '{}')) as { texts?: Record<string, string> };
      const diff: Record<string, string> = {};
      for (const [k, v] of Object.entries(body.texts ?? {})) {
        const def = (DEFAULT_TEXTS as Record<string, string>)[k];
        if (v.trim() && v !== def) diff[k] = v;
      }
      db.texts = diff;
      saveDb(db);
      return jsonResponse({ ok: true, texts: mergeTexts(diff), overrides: diff });
    }
    if (method === 'DELETE') {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      db.texts = {};
      saveDb(db);
      return jsonResponse({ ok: true, texts: { ...DEFAULT_TEXTS }, overrides: {} });
    }
  }

  if (pathname === '/api/rules-pdf') {
    if (method === 'POST' && init?.body instanceof FormData) {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      const file = init.body.get('file');
      if (!(file instanceof File)) return jsonResponse({ error: 'לא נבחר קובץ PDF.' }, 400);
      const dataUrl = await fileToDataUrl(file);
      db.rulesPdfDataUrl = dataUrl;
      db.settings.rules_pdf_enabled = true;
      db.settings.rules_pdf_file_id = `demo-pdf-${Date.now()}`;
      db.settings.rules_pdf_filename = file.name || 'תקנון-מועדון-הדיירים.pdf';
      saveDb(db);
      return jsonResponse({ ok: true, settings: db.settings });
    }
    if (method === 'DELETE') {
      if (!current || current.role !== 'admin') {
        return jsonResponse({ error: 'נדרשת הרשאת ועד הבית.' }, 403);
      }
      db.rulesPdfDataUrl = undefined;
      db.settings.rules_pdf_enabled = false;
      db.settings.rules_pdf_file_id = '';
      saveDb(db);
      return jsonResponse({ ok: true, settings: db.settings });
    }
  }

  if (pathname === '/api/cron/sync') {
    return jsonResponse({
      ok: true,
      summary: {
        scheduledInvitesIssued: 0,
        postBookingRemindersSent: 0,
        overduePhotosFlagged: 0,
        expiredNukiCleanedUp: 0,
        bookingsCompleted: 0,
      },
    });
  }

  return jsonResponse({ error: `Unsupported demo endpoint: ${method} ${pathname}` }, 404);
}

export function getStaticRulesPdfUrl(basePath: string): string {
  const db = loadDb();
  if (db.rulesPdfDataUrl) return db.rulesPdfDataUrl;
  return `${basePath}/sample-rules.pdf`;
}
