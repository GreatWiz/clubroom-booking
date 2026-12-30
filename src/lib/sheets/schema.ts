import type {
  AccessCredential,
  AccessCredentialStatus,
  AccessCredentialType,
  AccessSystem,
  AdminReviewStatus,
  Apartment,
  ApartmentOccupancyStatus,
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BookingStatus,
  BuildingSettings,
  CheckpointStage,
  CommitteeRequestStatus,
  FridgeKosherTag,
  InspectionPhoto,
  NukiAuthType,
  NukiMode,
  NukiStatus,
  OccupancyRole,
  OwnerApprovalStatus,
  PhotoCheckpoint,
  PhotoCompletionStatus,
  PhotoStage,
  PreferredChannel,
  RegistrationRequest,
  RegistrationRequestType,
  Resident,
  ResidentRole,
  ResidentStatus,
  ResourceLoan,
  ResourceLoanStatus,
  ResourceType,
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
  APARTMENTS: 'Apartments',
  ACCESS_CREDENTIALS: 'AccessCredentials',
  REGISTRATION_REQUESTS: 'RegistrationRequests',
  RESOURCE_LOANS: 'ResourceLoans',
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
    'occupancy_role',
    'clubroom_enabled',
    'lease_start_date',
    'lease_end_date',
    'verified_by',
    'updated_at',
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
  APARTMENTS: [
    'apartment_id',
    'entrance',
    'floor',
    'occupancy_status',
    'parking_spots',
    'allowed_gates',
    'max_parking_phones',
    'max_parking_plates',
    'intercom_display_name',
    'max_intercom_phones',
    'notes',
    'updated_at',
  ],
  ACCESS_CREDENTIALS: [
    'credential_id',
    'apartment',
    'resident_id',
    'system',
    'gate_id',
    'credential_type',
    'value',
    'label',
    'parking_spot',
    'status',
    'external_ref',
    'requested_at',
    'provisioned_at',
    'provisioned_by',
    'revoked_at',
    'notes',
  ],
  REGISTRATION_REQUESTS: [
    'request_id',
    'request_type',
    'apartment',
    'applicant_name',
    'applicant_email',
    'applicant_phone',
    'claimed_role',
    'lease_start',
    'lease_end',
    'requested_clubroom',
    'requested_intercom_json',
    'requested_parking_json',
    'replaces_credential_ids',
    'proof_file_id',
    'proof_type',
    'owner_approval_status',
    'owner_approved_by',
    'committee_status',
    'reviewed_by',
    'review_note',
    'created_at',
    'updated_at',
  ],
  RESOURCE_LOANS: [
    'loan_id',
    'resource_type',
    'resident_id',
    'apartment',
    'resident_name',
    'quantity',
    'kosher_tag',
    'pickup_date',
    'pickup_time',
    'return_date',
    'return_time',
    'start_iso',
    'end_iso',
    'status',
    'notes',
    'admin_notes',
    'nuki_pickup_auth_id',
    'nuki_pickup_code',
    'nuki_pickup_status',
    'nuki_return_auth_id',
    'nuki_return_code',
    'nuki_return_status',
    'returned_at',
    'returned_by',
    'overdue_alert_sent',
    'created_at',
    'updated_at',
  ],
} as const;

export function colCountToLetter(colCount: number): string {
  let n = Math.max(1, colCount);
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Exact last column letter per tab (prevents Google Sheets v4 HTTP 400 "exceeds grid limits" errors). */
export const TAB_LAST_COL: Record<string, string> = {
  [SHEET_TABS.RESIDENTS]: colCountToLetter(HEADERS.RESIDENTS.length),
  [SHEET_TABS.BOOKINGS]: colCountToLetter(HEADERS.BOOKINGS.length),
  [SHEET_TABS.SETTINGS]: colCountToLetter(HEADERS.SETTINGS.length),
  [SHEET_TABS.PHOTO_CHECKPOINTS]: colCountToLetter(HEADERS.PHOTO_CHECKPOINTS.length),
  [SHEET_TABS.INSPECTION_PHOTOS]: colCountToLetter(HEADERS.INSPECTION_PHOTOS.length),
  [SHEET_TABS.TEXTS]: colCountToLetter(HEADERS.TEXTS.length),
  [SHEET_TABS.AUDIT_LOG]: colCountToLetter(HEADERS.AUDIT_LOG.length),
  [SHEET_TABS.APARTMENT_STATS]: colCountToLetter(HEADERS.APARTMENT_STATS.length),
  [SHEET_TABS.APARTMENTS]: colCountToLetter(HEADERS.APARTMENTS.length),
  [SHEET_TABS.ACCESS_CREDENTIALS]: colCountToLetter(HEADERS.ACCESS_CREDENTIALS.length),
  [SHEET_TABS.REGISTRATION_REQUESTS]: colCountToLetter(HEADERS.REGISTRATION_REQUESTS.length),
  [SHEET_TABS.RESOURCE_LOANS]: colCountToLetter(HEADERS.RESOURCE_LOANS.length),
};

export function getTabLastCol(tab: string): string {
  return TAB_LAST_COL[tab] ?? 'Z';
}

const toBool = (v: string | undefined, fallback = false): boolean => {
  if (v === undefined || v === '') return fallback;
  return v.toLowerCase() === 'true' || v === '1' || v.toLowerCase() === 'yes';
};

const toNum = (v: string | undefined, fallback: number): number => {
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const VALID_OCCUPANCY_ROLES: OccupancyRole[] = [
  'owner_resident',
  'non_resident_owner',
  'tenant',
  'household_member',
];

export function rowToResident(row: string[]): Resident {
  const occupancyRole = (
    VALID_OCCUPANCY_ROLES.includes(row[9] as OccupancyRole) ? row[9] : 'owner_resident'
  ) as OccupancyRole;
  const defaultClubroom = occupancyRole !== 'non_resident_owner';
  return {
    resident_id: row[0] ?? '',
    full_name: row[1] ?? '',
    apartment: row[2] ?? '',
    email: (row[3] ?? '').trim().toLowerCase(),
    phone_e164: (row[4] ?? '').trim(),
    role: (row[5] === 'admin' ? 'admin' : 'resident') as ResidentRole,
    status: (['active', 'pending', 'suspended', 'moved_out'].includes(row[6] ?? '')
      ? row[6]
      : 'active') as ResidentStatus,
    preferred_channel: (['email', 'whatsapp', 'both'].includes(row[7] ?? '')
      ? row[7]
      : 'email') as PreferredChannel,
    notes: row[8] ?? '',
    occupancy_role: occupancyRole,
    clubroom_enabled: toBool(row[10], defaultClubroom),
    lease_start_date: row[11] ?? '',
    lease_end_date: row[12] ?? '',
    verified_by: row[13] ?? '',
    updated_at: row[14] ?? '',
  };
}

export function residentToRow(r: Resident): string[] {
  const occupancyRole = r.occupancy_role ?? 'owner_resident';
  const clubroomEnabled = r.clubroom_enabled ?? occupancyRole !== 'non_resident_owner';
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
    occupancyRole,
    String(clubroomEnabled),
    r.lease_start_date ?? '',
    r.lease_end_date ?? '',
    r.verified_by ?? '',
    r.updated_at ?? '',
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
    hub_announcement_text: map.get('hub_announcement_text') ?? DEFAULT_SETTINGS.hub_announcement_text,
    hub_announcement_type: (map.get('hub_announcement_type') === 'warn' ? 'warn' : 'info') as
      | 'info'
      | 'warn',
    allow_non_resident_owner_clubroom: toBool(
      map.get('allow_non_resident_owner_clubroom'),
      DEFAULT_SETTINGS.allow_non_resident_owner_clubroom
    ),
    require_proof_for_owner: toBool(
      map.get('require_proof_for_owner'),
      DEFAULT_SETTINGS.require_proof_for_owner
    ),
    require_proof_for_tenant: toBool(
      map.get('require_proof_for_tenant'),
      DEFAULT_SETTINGS.require_proof_for_tenant
    ),
    default_max_intercom_phones: toNum(
      map.get('default_max_intercom_phones'),
      DEFAULT_SETTINGS.default_max_intercom_phones
    ),
    default_max_parking_phones_per_spot: toNum(
      map.get('default_max_parking_phones_per_spot'),
      DEFAULT_SETTINGS.default_max_parking_phones_per_spot
    ),
    default_max_parking_plates_per_spot: toNum(
      map.get('default_max_parking_plates_per_spot'),
      DEFAULT_SETTINGS.default_max_parking_plates_per_spot
    ),
    proof_retention_days: toNum(
      map.get('proof_retention_days'),
      DEFAULT_SETTINGS.proof_retention_days
    ),
    lease_expiry_warning_days: toNum(
      map.get('lease_expiry_warning_days'),
      DEFAULT_SETTINGS.lease_expiry_warning_days
    ),
    access_gates_json: map.get('access_gates_json') || DEFAULT_SETTINGS.access_gates_json,
    module_registry_enabled: toBool(
      map.get('module_registry_enabled'),
      DEFAULT_SETTINGS.module_registry_enabled
    ),
    module_resources_enabled: toBool(
      map.get('module_resources_enabled'),
      DEFAULT_SETTINGS.module_resources_enabled
    ),
    module_maintenance_enabled: toBool(
      map.get('module_maintenance_enabled'),
      DEFAULT_SETTINGS.module_maintenance_enabled
    ),
    module_notices_enabled: toBool(
      map.get('module_notices_enabled'),
      DEFAULT_SETTINGS.module_notices_enabled
    ),
    module_polls_enabled: toBool(
      map.get('module_polls_enabled'),
      DEFAULT_SETTINGS.module_polls_enabled
    ),
    chairs_total_inventory: toNum(
      map.get('chairs_total_inventory'),
      DEFAULT_SETTINGS.chairs_total_inventory
    ),
    chairs_reserved_for_clubroom: toNum(
      map.get('chairs_reserved_for_clubroom'),
      DEFAULT_SETTINGS.chairs_reserved_for_clubroom
    ),
    chairs_max_per_apartment: toNum(
      map.get('chairs_max_per_apartment'),
      DEFAULT_SETTINGS.chairs_max_per_apartment
    ),
    chairs_max_loan_hours: toNum(
      map.get('chairs_max_loan_hours'),
      DEFAULT_SETTINGS.chairs_max_loan_hours
    ),
    fridge_max_concurrent_slots: toNum(
      map.get('fridge_max_concurrent_slots'),
      DEFAULT_SETTINGS.fridge_max_concurrent_slots
    ),
    fridge_max_loan_hours: toNum(
      map.get('fridge_max_loan_hours'),
      DEFAULT_SETTINGS.fridge_max_loan_hours
    ),
    resource_nuki_access_enabled: toBool(
      map.get('resource_nuki_access_enabled'),
      DEFAULT_SETTINGS.resource_nuki_access_enabled
    ),
    resource_nuki_window_minutes: toNum(
      map.get('resource_nuki_window_minutes'),
      DEFAULT_SETTINGS.resource_nuki_window_minutes
    ),
    resource_handover_instructions:
      map.get('resource_handover_instructions') ?? DEFAULT_SETTINGS.resource_handover_instructions,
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
    ['hub_announcement_text', s.hub_announcement_text ?? ''],
    ['hub_announcement_type', s.hub_announcement_type ?? 'info'],
    ['allow_non_resident_owner_clubroom', String(s.allow_non_resident_owner_clubroom ?? false)],
    ['require_proof_for_owner', String(s.require_proof_for_owner ?? false)],
    ['require_proof_for_tenant', String(s.require_proof_for_tenant ?? false)],
    ['default_max_intercom_phones', String(s.default_max_intercom_phones ?? 2)],
    ['default_max_parking_phones_per_spot', String(s.default_max_parking_phones_per_spot ?? 2)],
    ['default_max_parking_plates_per_spot', String(s.default_max_parking_plates_per_spot ?? 2)],
    ['proof_retention_days', String(s.proof_retention_days ?? 7)],
    ['lease_expiry_warning_days', String(s.lease_expiry_warning_days ?? 30)],
    ['access_gates_json', s.access_gates_json || DEFAULT_SETTINGS.access_gates_json],
    ['module_registry_enabled', String(s.module_registry_enabled ?? true)],
    ['module_resources_enabled', String(s.module_resources_enabled ?? true)],
    ['module_maintenance_enabled', String(s.module_maintenance_enabled ?? false)],
    ['module_notices_enabled', String(s.module_notices_enabled ?? false)],
    ['module_polls_enabled', String(s.module_polls_enabled ?? false)],
    ['chairs_total_inventory', String(s.chairs_total_inventory ?? DEFAULT_SETTINGS.chairs_total_inventory)],
    [
      'chairs_reserved_for_clubroom',
      String(s.chairs_reserved_for_clubroom ?? DEFAULT_SETTINGS.chairs_reserved_for_clubroom),
    ],
    [
      'chairs_max_per_apartment',
      String(s.chairs_max_per_apartment ?? DEFAULT_SETTINGS.chairs_max_per_apartment),
    ],
    ['chairs_max_loan_hours', String(s.chairs_max_loan_hours ?? DEFAULT_SETTINGS.chairs_max_loan_hours)],
    [
      'fridge_max_concurrent_slots',
      String(s.fridge_max_concurrent_slots ?? DEFAULT_SETTINGS.fridge_max_concurrent_slots),
    ],
    ['fridge_max_loan_hours', String(s.fridge_max_loan_hours ?? DEFAULT_SETTINGS.fridge_max_loan_hours)],
    [
      'resource_nuki_access_enabled',
      String(s.resource_nuki_access_enabled ?? DEFAULT_SETTINGS.resource_nuki_access_enabled),
    ],
    [
      'resource_nuki_window_minutes',
      String(s.resource_nuki_window_minutes ?? DEFAULT_SETTINGS.resource_nuki_window_minutes),
    ],
    [
      'resource_handover_instructions',
      s.resource_handover_instructions ?? DEFAULT_SETTINGS.resource_handover_instructions,
    ],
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

export function rowToApartment(row: string[]): Apartment {
  const occ = row[3] ?? '';
  const occupancy_status = (
    ['owner_occupied', 'rented', 'vacant', 'unregistered'].includes(occ) ? occ : 'unregistered'
  ) as ApartmentOccupancyStatus;
  const allowed_gates = (row[5] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    apartment_id: (row[0] ?? '').trim(),
    entrance: row[1] ?? '',
    floor: row[2] ?? '',
    occupancy_status,
    parking_spots: row[4] ?? '',
    allowed_gates,
    max_parking_phones: toNum(row[6], DEFAULT_SETTINGS.default_max_parking_phones_per_spot),
    max_parking_plates: toNum(row[7], DEFAULT_SETTINGS.default_max_parking_plates_per_spot),
    intercom_display_name: row[8] ?? '',
    max_intercom_phones: toNum(row[9], DEFAULT_SETTINGS.default_max_intercom_phones),
    notes: row[10] ?? '',
    updated_at: row[11] ?? '',
  };
}

export function apartmentToRow(a: Apartment): string[] {
  return [
    a.apartment_id,
    a.entrance,
    a.floor,
    a.occupancy_status,
    a.parking_spots,
    a.allowed_gates.join(','),
    String(a.max_parking_phones),
    String(a.max_parking_plates),
    a.intercom_display_name,
    String(a.max_intercom_phones),
    a.notes,
    a.updated_at,
  ];
}

export function rowToCredential(row: string[]): AccessCredential {
  const sys = row[3] === 'intercom' ? 'intercom' : 'parking';
  const type = (
    ['intercom_phone', 'intercom_label', 'gate_phone', 'license_plate', 'remote_fob'].includes(
      row[5] ?? ''
    )
      ? row[5]
      : sys === 'intercom'
        ? 'intercom_phone'
        : 'gate_phone'
  ) as AccessCredentialType;
  const status = (
    [
      'pending_approval',
      'approved_to_provision',
      'active',
      'pending_revocation',
      'revoked',
      'rejected',
    ].includes(row[9] ?? '')
      ? row[9]
      : 'pending_approval'
  ) as AccessCredentialStatus;
  return {
    credential_id: row[0] ?? '',
    apartment: row[1] ?? '',
    resident_id: row[2] ?? '',
    system: sys as AccessSystem,
    gate_id: row[4] ?? '',
    credential_type: type,
    value: row[6] ?? '',
    label: row[7] ?? '',
    parking_spot: row[8] ?? '',
    status,
    external_ref: row[10] ?? '',
    requested_at: row[11] ?? '',
    provisioned_at: row[12] ?? '',
    provisioned_by: row[13] ?? '',
    revoked_at: row[14] ?? '',
    notes: row[15] ?? '',
  };
}

export function credentialToRow(c: AccessCredential): string[] {
  return [
    c.credential_id,
    c.apartment,
    c.resident_id,
    c.system,
    c.gate_id,
    c.credential_type,
    c.value,
    c.label,
    c.parking_spot,
    c.status,
    c.external_ref,
    c.requested_at,
    c.provisioned_at,
    c.provisioned_by,
    c.revoked_at,
    c.notes,
  ];
}

export function rowToRegistrationRequest(row: string[]): RegistrationRequest {
  const reqType = (
    ['new_owner', 'new_tenant', 'household_member', 'access_change', 'move_out'].includes(
      row[1] ?? ''
    )
      ? row[1]
      : 'new_owner'
  ) as RegistrationRequestType;
  const claimedRole = (
    VALID_OCCUPANCY_ROLES.includes(row[6] as OccupancyRole) ? row[6] : 'owner_resident'
  ) as OccupancyRole;
  const ownerStatus = (
    ['not_required', 'pending_owner', 'owner_approved', 'owner_rejected'].includes(row[15] ?? '')
      ? row[15]
      : 'not_required'
  ) as OwnerApprovalStatus;
  const commStatus = (
    ['pending', 'approved', 'rejected', 'cancelled'].includes(row[17] ?? '') ? row[17] : 'pending'
  ) as CommitteeRequestStatus;
  return {
    request_id: row[0] ?? '',
    request_type: reqType,
    apartment: row[2] ?? '',
    applicant_name: row[3] ?? '',
    applicant_email: (row[4] ?? '').trim().toLowerCase(),
    applicant_phone: (row[5] ?? '').trim(),
    claimed_role: claimedRole,
    lease_start: row[7] ?? '',
    lease_end: row[8] ?? '',
    requested_clubroom: toBool(row[9], true),
    requested_intercom_json: row[10] ?? '',
    requested_parking_json: row[11] ?? '',
    replaces_credential_ids: row[12] ?? '',
    proof_file_id: row[13] ?? '',
    proof_type: row[14] ?? '',
    owner_approval_status: ownerStatus,
    owner_approved_by: row[16] ?? '',
    committee_status: commStatus,
    reviewed_by: row[18] ?? '',
    review_note: row[19] ?? '',
    created_at: row[20] ?? '',
    updated_at: row[21] ?? '',
  };
}

export function registrationRequestToRow(r: RegistrationRequest): string[] {
  return [
    r.request_id,
    r.request_type,
    r.apartment,
    r.applicant_name,
    r.applicant_email,
    r.applicant_phone,
    r.claimed_role,
    r.lease_start,
    r.lease_end,
    String(r.requested_clubroom),
    r.requested_intercom_json,
    r.requested_parking_json,
    r.replaces_credential_ids,
    r.proof_file_id,
    r.proof_type,
    r.owner_approval_status,
    r.owner_approved_by,
    r.committee_status,
    r.reviewed_by,
    r.review_note,
    r.created_at,
    r.updated_at,
  ];
}

const VALID_RESOURCE_TYPES: ResourceType[] = ['chairs', 'fridge'];
const VALID_RESOURCE_LOAN_STATUSES: ResourceLoanStatus[] = [
  'pending',
  'confirmed',
  'returned',
  'cancelled',
  'rejected',
];
const VALID_FRIDGE_KOSHER_TAGS: FridgeKosherTag[] = [
  '',
  'pareve',
  'dairy',
  'meat',
  'sealed_drinks',
];

export function rowToResourceLoan(row: string[]): ResourceLoan {
  const rt = (row[1] ?? '').trim() as ResourceType;
  const st = (row[13] ?? '').trim() as ResourceLoanStatus;
  const kt = (row[6] ?? '').trim() as FridgeKosherTag;
  const pickupNuki = (row[18] ?? 'not_required').trim() as NukiStatus;
  const returnNuki = (row[21] ?? 'not_required').trim() as NukiStatus;
  return {
    loan_id: row[0] ?? '',
    resource_type: VALID_RESOURCE_TYPES.includes(rt) ? rt : 'chairs',
    resident_id: row[2] ?? '',
    apartment: row[3] ?? '',
    resident_name: row[4] ?? '',
    quantity: Math.max(1, toNum(row[5], 1)),
    kosher_tag: VALID_FRIDGE_KOSHER_TAGS.includes(kt) ? kt : '',
    pickup_date: row[7] ?? '',
    pickup_time: row[8] ?? '',
    return_date: row[9] ?? '',
    return_time: row[10] ?? '',
    start_iso: row[11] ?? '',
    end_iso: row[12] ?? '',
    status: VALID_RESOURCE_LOAN_STATUSES.includes(st) ? st : 'confirmed',
    notes: row[14] ?? '',
    admin_notes: row[15] ?? '',
    nuki_pickup_auth_id: row[16] ?? '',
    nuki_pickup_code: row[17] ?? '',
    nuki_pickup_status: pickupNuki || 'not_required',
    nuki_return_auth_id: row[19] ?? '',
    nuki_return_code: row[20] ?? '',
    nuki_return_status: returnNuki || 'not_required',
    returned_at: row[22] ?? '',
    returned_by: row[23] ?? '',
    overdue_alert_sent: toBool(row[24], false),
    created_at: row[25] ?? '',
    updated_at: row[26] ?? '',
  };
}

export function resourceLoanToRow(l: ResourceLoan): string[] {
  return [
    l.loan_id,
    l.resource_type,
    l.resident_id,
    l.apartment,
    l.resident_name,
    String(l.quantity),
    l.kosher_tag ?? '',
    l.pickup_date,
    l.pickup_time,
    l.return_date,
    l.return_time,
    l.start_iso,
    l.end_iso,
    l.status,
    l.notes,
    l.admin_notes,
    l.nuki_pickup_auth_id,
    l.nuki_pickup_code,
    l.nuki_pickup_status,
    l.nuki_return_auth_id,
    l.nuki_return_code,
    l.nuki_return_status,
    l.returned_at,
    l.returned_by,
    String(l.overdue_alert_sent),
    l.created_at,
    l.updated_at,
  ];
}
