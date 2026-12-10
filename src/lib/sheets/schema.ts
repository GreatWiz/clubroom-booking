import type {
  AdminReviewStatus,
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BookingStatus,
  BuildingSettings,
  CheckpointStage,
  InspectionPhoto,
  NukiAuthType,
  NukiMode,
  NukiStatus,
  PhotoCheckpoint,
  PhotoCompletionStatus,
  PhotoStage,
  PreferredChannel,
  Resident,
  ResidentRole,
  ResidentStatus,
} from '@/lib/types';
import { DEFAULT_SETTINGS } from '@/lib/types';

export const SHEET_TABS = {
  RESIDENTS: 'Residents',
  BOOKINGS: 'Bookings',
  SETTINGS: 'Settings',
  PHOTO_CHECKPOINTS: 'PhotoCheckpoints',
  INSPECTION_PHOTOS: 'InspectionPhotos',
  TEXTS: 'Texts',
  AUDIT_LOG: 'AuditLog',
  APARTMENT_STATS: 'ApartmentStats',
} as const;

export const HEADERS = {
  RESIDENTS: [
    'resident_id',
    'full_name',
    'apartment',
    'email',
    'phone_e164',
    'role',
    'status',
    'preferred_channel',
    'notes',
  ],
  BOOKINGS: [
    'booking_id',
    'resident_id',
    'apartment',
    'resident_name',
    'date',
    'start_time',
    'end_time',
    'start_iso',
    'end_iso',
    'event_title',
    'guests_count',
    'status',
    'nuki_auth_id',
    'nuki_auth_type',
    'nuki_access_code',
    'nuki_status',
    'before_photos_status',
    'after_photos_status',
    'post_booking_reminder_sent',
    'overdue_alert_sent',
    'created_at',
    'updated_at',
    'admin_notes',
  ],
  SETTINGS: ['key', 'value'],
  PHOTO_CHECKPOINTS: [
    'checkpoint_id',
    'label',
    'instructions',
    'example_photo_url',
    'stage',
    'required',
    'sort_order',
    'active',
  ],
  INSPECTION_PHOTOS: [
    'photo_id',
    'booking_id',
    'checkpoint_id',
    'checkpoint_label',
    'stage',
    'storage_file_id',
    'uploaded_by',
    'uploaded_at',
    'resident_note',
    'admin_review_status',
  ],
  TEXTS: ['key', 'value'],
  AUDIT_LOG: ['timestamp', 'actor_id', 'action', 'booking_id', 'status', 'details'],
  APARTMENT_STATS: [
    'apartment',
    'residents',
    'active_now',
    'bookings_30d',
    'cancellations_30d',
    'late_cancellations_30d',
    'short_notice_30d',
    'hours_30d',
    'total_bookings',
    'total_cancellations',
    'total_late_cancellations',
    'total_short_notice',
    'total_hours',
    'overdue_photos',
    'flagged_photos',
    'abuse_flags',
    'updated_at',
  ],
} as const;

const toBool = (v: string | undefined, fallback = false): boolean => {
  if (v === undefined || v === '') return fallback;
  return v.toLowerCase() === 'true' || v === '1' || v.toLowerCase() === 'yes';
};

const toNum = (v: string | undefined, fallback: number): number => {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function rowToResident(row: string[]): Resident {
  return {
    resident_id: row[0] ?? '',
    full_name: row[1] ?? '',
    apartment: row[2] ?? '',
    email: (row[3] ?? '').trim().toLowerCase(),
    phone_e164: (row[4] ?? '').trim(),
    role: (row[5] === 'admin' ? 'admin' : 'resident') as ResidentRole,
    status: (['active', 'pending', 'suspended'].includes(row[6] ?? '')
      ? row[6]
      : 'active') as ResidentStatus,
    preferred_channel: (['email', 'whatsapp', 'both'].includes(row[7] ?? '')
      ? row[7]
      : 'email') as PreferredChannel,
    notes: row[8] ?? '',
  };
}

export function residentToRow(r: Resident): string[] {
  return [
    r.resident_id,
    r.full_name,
    r.apartment,
    r.email,
    r.phone_e164,
    r.role,
    r.status,
    r.preferred_channel,
    r.notes,
  ];
}

export function rowToBooking(row: string[]): Booking {
  return {
    booking_id: row[0] ?? '',
    resident_id: row[1] ?? '',
    apartment: row[2] ?? '',
    resident_name: row[3] ?? '',
    date: row[4] ?? '',
    start_time: row[5] ?? '',
    end_time: row[6] ?? '',
    start_iso: row[7] ?? '',
    end_iso: row[8] ?? '',
    event_title: row[9] ?? '',
    guests_count: toNum(row[10], 1),
    status: (row[11] || 'confirmed') as BookingStatus,
    nuki_auth_id: row[12] ?? '',
    nuki_auth_type: (row[13] || 'none') as NukiAuthType,
    nuki_access_code: row[14] ?? '',
    nuki_status: (row[15] || 'not_required') as NukiStatus,
    before_photos_status: (row[16] || 'not_started') as PhotoCompletionStatus,
    after_photos_status: (row[17] || 'not_started') as PhotoCompletionStatus,
    post_booking_reminder_sent: toBool(row[18], false),
    overdue_alert_sent: toBool(row[19], false),
    created_at: row[20] ?? '',
    updated_at: row[21] ?? '',
    admin_notes: row[22] ?? '',
  };
}

export function bookingToRow(b: Booking): string[] {
  return [
    b.booking_id,
    b.resident_id,
    b.apartment,
    b.resident_name,
    b.date,
    b.start_time,
    b.end_time,
    b.start_iso,
    b.end_iso,
    b.event_title,
    String(b.guests_count),
    b.status,
    b.nuki_auth_id,
    b.nuki_auth_type,
    b.nuki_access_code,
    b.nuki_status,
    b.before_photos_status,
    b.after_photos_status,
    String(b.post_booking_reminder_sent),
    String(b.overdue_alert_sent),
    b.created_at,
    b.updated_at,
    b.admin_notes,
  ];
}

export function rowsToSettings(rows: string[][]): BuildingSettings {
  const map = new Map<string, string>();
  for (const row of rows) {
    if (row[0]) map.set(row[0].trim(), row[1] ?? '');
  }
  const nukiMode = map.get('nuki_mode');
  return {
    building_name: map.get('building_name') || DEFAULT_SETTINGS.building_name,
    timezone: map.get('timezone') || DEFAULT_SETTINGS.timezone,
    open_hour: map.get('open_hour') || DEFAULT_SETTINGS.open_hour,
    close_hour: map.get('close_hour') || DEFAULT_SETTINGS.close_hour,
    slot_minutes: toNum(map.get('slot_minutes'), DEFAULT_SETTINGS.slot_minutes),
    min_duration_minutes: toNum(
      map.get('min_duration_minutes'),
      DEFAULT_SETTINGS.min_duration_minutes
    ),
    max_duration_minutes: toNum(
      map.get('max_duration_minutes'),
      DEFAULT_SETTINGS.max_duration_minutes
    ),
    buffer_before_minutes: toNum(
      map.get('buffer_before_minutes'),
      DEFAULT_SETTINGS.buffer_before_minutes
    ),
    buffer_after_minutes: toNum(
      map.get('buffer_after_minutes'),
      DEFAULT_SETTINGS.buffer_after_minutes
    ),
    max_active_bookings_per_apt: toNum(
      map.get('max_active_bookings_per_apt'),
      DEFAULT_SETTINGS.max_active_bookings_per_apt
    ),
    short_notice_window_days: toNum(
      map.get('short_notice_window_days'),
      DEFAULT_SETTINGS.short_notice_window_days
    ),
    max_advance_days: toNum(map.get('max_advance_days'), DEFAULT_SETTINGS.max_advance_days),
    max_guests: toNum(map.get('max_guests'), DEFAULT_SETTINGS.max_guests),
    require_admin_approval: toBool(
      map.get('require_admin_approval'),
      DEFAULT_SETTINGS.require_admin_approval
    ),
    nuki_mode: (nukiMode === 'keypad_pin' || nukiMode === 'app_invite' || nukiMode === 'disabled'
      ? nukiMode
      : DEFAULT_SETTINGS.nuki_mode) as NukiMode,
    show_apartment_on_calendar: toBool(
      map.get('show_apartment_on_calendar'),
      DEFAULT_SETTINGS.show_apartment_on_calendar
    ),
    post_booking_reminder_minutes: toNum(
      map.get('post_booking_reminder_minutes'),
      DEFAULT_SETTINGS.post_booking_reminder_minutes
    ),
    photo_overdue_minutes: toNum(
      map.get('photo_overdue_minutes'),
      DEFAULT_SETTINGS.photo_overdue_minutes
    ),
    rules_markdown: map.get('rules_markdown') || DEFAULT_SETTINGS.rules_markdown,
    rules_pdf_enabled: toBool(map.get('rules_pdf_enabled'), DEFAULT_SETTINGS.rules_pdf_enabled),
    rules_pdf_file_id: map.get('rules_pdf_file_id') ?? DEFAULT_SETTINGS.rules_pdf_file_id,
    rules_pdf_filename: map.get('rules_pdf_filename') || DEFAULT_SETTINGS.rules_pdf_filename,
  };
}

export function settingsToRows(s: BuildingSettings): string[][] {
  return [
    ['building_name', s.building_name],
    ['timezone', s.timezone],
    ['open_hour', s.open_hour],
    ['close_hour', s.close_hour],
    ['slot_minutes', String(s.slot_minutes)],
    ['min_duration_minutes', String(s.min_duration_minutes)],
    ['max_duration_minutes', String(s.max_duration_minutes)],
    ['buffer_before_minutes', String(s.buffer_before_minutes)],
    ['buffer_after_minutes', String(s.buffer_after_minutes)],
    ['max_active_bookings_per_apt', String(s.max_active_bookings_per_apt)],
    ['short_notice_window_days', String(s.short_notice_window_days)],
    ['max_advance_days', String(s.max_advance_days)],
    ['max_guests', String(s.max_guests)],
    ['require_admin_approval', String(s.require_admin_approval)],
    ['nuki_mode', s.nuki_mode],
    ['show_apartment_on_calendar', String(s.show_apartment_on_calendar)],
    ['post_booking_reminder_minutes', String(s.post_booking_reminder_minutes)],
    ['photo_overdue_minutes', String(s.photo_overdue_minutes)],
    ['rules_markdown', s.rules_markdown],
    ['rules_pdf_enabled', String(s.rules_pdf_enabled)],
    ['rules_pdf_file_id', s.rules_pdf_file_id],
    ['rules_pdf_filename', s.rules_pdf_filename],
  ];
}

export function rowToCheckpoint(row: string[]): PhotoCheckpoint {
  return {
    checkpoint_id: row[0] ?? '',
    label: row[1] ?? '',
    instructions: row[2] ?? '',
    example_photo_url: row[3] ?? '',
    stage: (['both', 'before', 'after', 'booking'].includes(row[4] ?? '')
      ? row[4]
      : 'both') as CheckpointStage,
    required: toBool(row[5], true),
    sort_order: toNum(row[6], 99),
    active: toBool(row[7], true),
  };
}

export function checkpointToRow(c: PhotoCheckpoint): string[] {
  return [
    c.checkpoint_id,
    c.label,
    c.instructions,
    c.example_photo_url,
    c.stage,
    String(c.required),
    String(c.sort_order),
    String(c.active),
  ];
}

export function rowToPhoto(row: string[]): InspectionPhoto {
  return {
    photo_id: row[0] ?? '',
    booking_id: row[1] ?? '',
    checkpoint_id: row[2] ?? '',
    checkpoint_label: row[3] ?? '',
    stage: (['booking', 'before', 'after'].includes(row[4] ?? '') ? row[4] : 'before') as PhotoStage,
    storage_file_id: row[5] ?? '',
    uploaded_by: row[6] ?? '',
    uploaded_at: row[7] ?? '',
    resident_note: row[8] ?? '',
    admin_review_status: (['pending', 'ok', 'issue_flagged'].includes(row[9] ?? '')
      ? row[9]
      : 'pending') as AdminReviewStatus,
  };
}

export function photoToRow(p: InspectionPhoto): string[] {
  return [
    p.photo_id,
    p.booking_id,
    p.checkpoint_id,
    p.checkpoint_label,
    p.stage,
    p.storage_file_id,
    p.uploaded_by,
    p.uploaded_at,
    p.resident_note,
    p.admin_review_status,
  ];
}

export function auditToRow(e: AuditLogEntry): string[] {
  return [e.timestamp, e.actor_id, e.action, e.booking_id, e.status, e.details];
}

export function rowToAudit(row: string[]): AuditLogEntry {
  return {
    timestamp: row[0] ?? '',
    actor_id: row[1] ?? '',
    action: row[2] ?? '',
    booking_id: row[3] ?? '',
    status: (row[4] === 'error' || row[4] === 'warn' ? row[4] : 'ok') as AuditLogEntry['status'],
    details: row[5] ?? '',
  };
}

export function apartmentStatsToRow(r: ApartmentStatsSheetRow): string[] {
  return [
    r.apartment,
    r.residents,
    String(r.active_now),
    String(r.bookings_30d),
    String(r.cancellations_30d),
    String(r.late_cancellations_30d),
    String(r.short_notice_30d),
    String(r.hours_30d),
    String(r.total_bookings),
    String(r.total_cancellations),
    String(r.total_late_cancellations),
    String(r.total_short_notice),
    String(r.total_hours),
    String(r.overdue_photos),
    String(r.flagged_photos),
    r.abuse_flags,
    r.updated_at,
  ];
}
