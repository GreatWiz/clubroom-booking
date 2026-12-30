export type ResidentRole = 'resident' | 'admin';
export type ResidentStatus = 'active' | 'pending' | 'suspended' | 'moved_out';
export type OccupancyRole =
  | 'owner_resident'
  | 'non_resident_owner'
  | 'tenant'
  | 'household_member';
export type PreferredChannel = 'email' | 'whatsapp' | 'both';

export interface Resident {
  resident_id: string;
  full_name: string;
  apartment: string;
  email: string;
  phone_e164: string;
  role: ResidentRole;
  status: ResidentStatus;
  preferred_channel: PreferredChannel;
  notes: string;
  occupancy_role?: OccupancyRole;
  clubroom_enabled?: boolean;
  lease_start_date?: string;
  lease_end_date?: string;
  verified_by?: string;
  updated_at?: string;
}

export type ApartmentOccupancyStatus = 'owner_occupied' | 'rented' | 'vacant' | 'unregistered';

export interface AccessGate {
  gate_id: string;
  name: string;
  system: 'parking' | 'intercom';
  palgate_device_id?: string;
  relay?: string;
  entrance?: string;
  active: boolean;
}

export interface Apartment {
  apartment_id: string;
  entrance: string;
  floor: string;
  occupancy_status: ApartmentOccupancyStatus;
  parking_spots: string; // e.g. "P-14, P-15"
  allowed_gates: string[]; // gate_ids for PalGate parking gates
  max_parking_phones: number;
  max_parking_plates: number;
  intercom_display_name: string;
  max_intercom_phones: number;
  notes: string;
  updated_at: string;
}

export type AccessSystem = 'intercom' | 'parking';
export type AccessCredentialType =
  | 'intercom_phone'
  | 'intercom_label'
  | 'gate_phone'
  | 'license_plate'
  | 'remote_fob';
export type AccessCredentialStatus =
  | 'pending_approval'
  | 'approved_to_provision'
  | 'active'
  | 'pending_revocation'
  | 'revoked'
  | 'rejected';

export interface AccessCredential {
  credential_id: string;
  apartment: string;
  resident_id: string;
  system: AccessSystem;
  gate_id: string;
  credential_type: AccessCredentialType;
  value: string;
  label: string;
  parking_spot: string;
  status: AccessCredentialStatus;
  external_ref: string;
  requested_at: string;
  provisioned_at: string;
  provisioned_by: string;
  revoked_at: string;
  notes: string;
}

export type RegistrationRequestType =
  | 'new_owner'
  | 'new_tenant'
  | 'household_member'
  | 'access_change'
  | 'move_out';
export type OwnerApprovalStatus =
  | 'not_required'
  | 'pending_owner'
  | 'owner_approved'
  | 'owner_rejected';
export type CommitteeRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface RequestedIntercomPayload {
  display_name?: string;
  phones?: string[];
  gate_id?: string;
}

export interface RequestedParkingPayload {
  phones?: Array<{ value: string; label?: string }>;
  plates?: Array<{ value: string; label?: string }>;
  parking_spot?: string;
  gate_ids?: string[];
}

export interface RegistrationRequest {
  request_id: string;
  request_type: RegistrationRequestType;
  apartment: string;
  applicant_name: string;
  applicant_email: string;
  applicant_phone: string;
  claimed_role: OccupancyRole;
  lease_start: string;
  lease_end: string;
  requested_clubroom: boolean;
  requested_intercom_json: string;
  requested_parking_json: string;
  replaces_credential_ids: string;
  proof_file_id: string;
  proof_type: string;
  owner_approval_status: OwnerApprovalStatus;
  owner_approved_by: string;
  committee_status: CommitteeRequestStatus;
  reviewed_by: string;
  review_note: string;
  created_at: string;
  updated_at: string;
}

export type BookingStatus = 'pending' | 'confirmed' | 'cancelled' | 'rejected' | 'completed';
export type NukiMode = 'keypad_pin' | 'app_invite' | 'disabled';
export type NukiAuthType = 'keypad_pin' | 'app_invite' | 'none';
export type NukiStatus = 'not_required' | 'scheduled' | 'issued' | 'failed' | 'revoked' | 'cleaned_up';
export type PhotoCompletionStatus = 'not_started' | 'partial' | 'complete' | 'overdue';

export interface Booking {
  booking_id: string;
  resident_id: string;
  apartment: string;
  resident_name: string;
  date: string; // YYYY-MM-DD (local building date)
  start_time: string; // HH:mm
  end_time: string; // HH:mm
  start_iso: string; // UTC ISO-8601
  end_iso: string; // UTC ISO-8601
  event_title: string;
  guests_count: number;
  status: BookingStatus;
  nuki_auth_id: string;
  nuki_auth_type: NukiAuthType;
  nuki_access_code: string;
  nuki_status: NukiStatus;
  before_photos_status: PhotoCompletionStatus;
  after_photos_status: PhotoCompletionStatus;
  post_booking_reminder_sent: boolean;
  overdue_alert_sent: boolean;
  created_at: string;
  updated_at: string;
  admin_notes: string;
}

export interface BuildingSettings {
  building_name: string;
  timezone: string;
  open_hour: string; // HH:mm
  close_hour: string; // HH:mm
  slot_minutes: number;
  min_duration_minutes: number;
  max_duration_minutes: number;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  max_active_bookings_per_apt: number;
  short_notice_window_days: number;
  max_advance_days: number;
  max_guests: number;
  require_admin_approval: boolean;
  nuki_mode: NukiMode;
  show_apartment_on_calendar: boolean;
  post_booking_reminder_minutes: number; // e.g. 0 = right at end, or -15 = 15m before end
  photo_overdue_minutes: number; // e.g. 120 = flag overdue 2h after end
  rules_markdown: string;
  rules_pdf_enabled: boolean;
  rules_pdf_file_id: string;
  rules_pdf_filename: string;
  // Portal Hub & Registry settings
  hub_announcement_text: string;
  hub_announcement_type: 'info' | 'warn';
  allow_non_resident_owner_clubroom: boolean;
  require_proof_for_owner: boolean;
  require_proof_for_tenant: boolean;
  default_max_intercom_phones: number;
  default_max_parking_phones_per_spot: number;
  default_max_parking_plates_per_spot: number;
  proof_retention_days: number;
  lease_expiry_warning_days: number;
  access_gates_json: string;
  module_registry_enabled: boolean;
  module_resources_enabled: boolean;
  module_maintenance_enabled: boolean;
  module_notices_enabled: boolean;
  module_polls_enabled: boolean;
  // Shared Resources (Chair Lending & Fridge Use)
  chairs_total_inventory: number;
  chairs_reserved_for_clubroom: number;
  chairs_max_per_apartment: number;
  chairs_max_loan_hours: number;
  fridge_max_concurrent_slots: number;
  fridge_max_loan_hours: number;
  resource_nuki_access_enabled: boolean;
  resource_nuki_window_minutes: number;
  resource_handover_instructions: string;
}

export type ResourceType = 'chairs' | 'fridge';
export type ResourceLoanStatus = 'pending' | 'confirmed' | 'returned' | 'cancelled' | 'rejected';
export type FridgeKosherTag = '' | 'pareve' | 'dairy' | 'meat' | 'sealed_drinks';

export interface ResourceLoan {
  loan_id: string;
  resource_type: ResourceType;
  resident_id: string;
  apartment: string;
  resident_name: string;
  quantity: number; // chairs count (1..N) or fridge slots (1)
  kosher_tag: FridgeKosherTag;
  pickup_date: string; // YYYY-MM-DD (local building date)
  pickup_time: string; // HH:mm
  return_date: string; // YYYY-MM-DD (local building date)
  return_time: string; // HH:mm
  start_iso: string; // UTC ISO-8601
  end_iso: string; // UTC ISO-8601
  status: ResourceLoanStatus;
  notes: string;
  admin_notes: string;
  nuki_pickup_auth_id: string;
  nuki_pickup_code: string;
  nuki_pickup_status: NukiStatus;
  nuki_return_auth_id: string;
  nuki_return_code: string;
  nuki_return_status: NukiStatus;
  returned_at: string;
  returned_by: string;
  overdue_alert_sent: boolean;
  created_at: string;
  updated_at: string;
}

export interface PublicResourceLoanEvent {
  loan_id: string;
  resource_type: ResourceType;
  quantity: number;
  kosher_tag: FridgeKosherTag;
  pickup_date: string;
  pickup_time: string;
  return_date: string;
  return_time: string;
  start_iso: string;
  end_iso: string;
  status: ResourceLoanStatus;
  overdue: boolean;
  apartment?: string;
  is_mine: boolean;
}

export type CheckpointStage = 'both' | 'before' | 'after' | 'booking';
export type PhotoStage = 'booking' | 'before' | 'after';
export type AdminReviewStatus = 'pending' | 'ok' | 'issue_flagged';

export interface PhotoCheckpoint {
  checkpoint_id: string;
  label: string;
  instructions: string;
  example_photo_url: string;
  stage: CheckpointStage;
  required: boolean;
  sort_order: number;
  active: boolean;
}

export interface InspectionPhoto {
  photo_id: string;
  booking_id: string;
  checkpoint_id: string;
  checkpoint_label: string;
  stage: PhotoStage;
  storage_file_id: string;
  uploaded_by: string;
  uploaded_at: string;
  resident_note: string;
  admin_review_status: AdminReviewStatus;
}

export interface AuditLogEntry {
  timestamp: string;
  actor_id: string;
  action: string;
  booking_id: string;
  status: 'ok' | 'error' | 'warn';
  details: string;
}

export type AbuseSignalCode =
  | 'frequent_cancellations'
  | 'late_cancellations'
  | 'short_notice_heavy'
  | 'high_usage'
  | 'photo_issues';

export interface ApartmentUsageStat {
  apartment: string;
  residentNames: string[];
  activeBookings: number;
  totalBookings: number;
  confirmedOrCompleted: number;
  cancelled: number;
  lateCancellations: number;
  rejected: number;
  shortNoticeBookings: number;
  totalHours: number;
  overduePhotos: number;
  flaggedPhotos: number;
  cancellationRatePct: number;
  lastBookingAt: string | null;
  abuseSignals: AbuseSignalCode[];
}

export interface BuildingUsageSummary {
  windowDays: number | null;
  totalBookings: number;
  activeNow: number;
  confirmedOrCompleted: number;
  cancelled: number;
  lateCancellations: number;
  rejected: number;
  shortNoticeBookings: number;
  totalHoursBooked: number;
  overduePhotos: number;
  flaggedPhotos: number;
  cancellationRatePct: number;
  flaggedApartmentsCount: number;
}

export interface UsageStatsReport {
  generatedAt: string;
  summary: BuildingUsageSummary;
  apartments: ApartmentUsageStat[];
}

export interface UsageStatsBundle {
  last30d: UsageStatsReport;
  last90d: UsageStatsReport;
  allTime: UsageStatsReport;
}

export interface ApartmentStatsSheetRow {
  apartment: string;
  residents: string;
  active_now: number;
  bookings_30d: number;
  cancellations_30d: number;
  late_cancellations_30d: number;
  short_notice_30d: number;
  hours_30d: number;
  total_bookings: number;
  total_cancellations: number;
  total_late_cancellations: number;
  total_short_notice: number;
  total_hours: number;
  overdue_photos: number;
  flagged_photos: number;
  abuse_flags: string;
  updated_at: string;
}

export interface PublicCalendarEvent {
  booking_id: string;
  date: string;
  end_date?: string;
  start_time: string;
  end_time: string;
  start_iso: string;
  end_iso: string;
  status: BookingStatus;
  label: string;
  is_mine: boolean;
  apartment?: string;
}

export const DEFAULT_ACCESS_GATES: AccessGate[] = [
  {
    gate_id: 'GATE-MAIN',
    name: 'שער חניה ראשי',
    system: 'parking',
    palgate_device_id: '',
    relay: '1',
    active: true,
  },
  {
    gate_id: 'GATE-L1',
    name: 'שער חניה מפלס -1',
    system: 'parking',
    palgate_device_id: '',
    relay: '1',
    active: true,
  },
  {
    gate_id: 'GATE-L2',
    name: 'שער חניה מפלס -2',
    system: 'parking',
    palgate_device_id: '',
    relay: '1',
    active: true,
  },
  {
    gate_id: 'INTERCOM-MAIN',
    name: 'אינטרקום דלת כניסה',
    system: 'intercom',
    entrance: 'ראשי',
    active: true,
  },
];

export function parseAccessGates(json?: string): AccessGate[] {
  if (!json || !json.trim()) return DEFAULT_ACCESS_GATES;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return DEFAULT_ACCESS_GATES;
    const valid = parsed
      .filter((g): g is AccessGate => Boolean(g && typeof g.gate_id === 'string' && typeof g.name === 'string'))
      .map((g) => ({
        gate_id: g.gate_id.trim(),
        name: g.name.trim(),
        system: (g.system === 'intercom' ? 'intercom' : 'parking') as 'parking' | 'intercom',
        palgate_device_id: typeof g.palgate_device_id === 'string' ? g.palgate_device_id : '',
        relay: typeof g.relay === 'string' ? g.relay : '1',
        entrance: typeof g.entrance === 'string' ? g.entrance : '',
        active: g.active !== false,
      }));
    return valid.length > 0 ? valid : DEFAULT_ACCESS_GATES;
  } catch {
    return DEFAULT_ACCESS_GATES;
  }
}

export const DEFAULT_SETTINGS: BuildingSettings = {
  building_name: 'בית האלון',
  timezone: 'Asia/Jerusalem',
  open_hour: '00:00',
  close_hour: '24:00',
  slot_minutes: 30,
  min_duration_minutes: 120,
  max_duration_minutes: 1440,
  buffer_before_minutes: 15,
  buffer_after_minutes: 15,
  max_active_bookings_per_apt: 1,
  short_notice_window_days: 2,
  max_advance_days: 60,
  max_guests: 30,
  require_admin_approval: false,
  nuki_mode: 'keypad_pin',
  show_apartment_on_calendar: false,
  post_booking_reminder_minutes: 0,
  photo_overdue_minutes: 120,
  rules_markdown:
    '1. יש להשאיר את מועדון הדיירים נקי ומסודר כפי שהתקבל.\n2. יש לפנות את כל האשפה והמיחזור לפח המרכזי.\n3. יש לכבות מזגנים, מערכת שמע ותאורה לפני היציאה.\n4. יש לשמור על השקט בהתאם לחוקי הבניין החל מהשעה 22:00.\n5. יש להשלים את אשף הצילומים המהיר בכניסה (לפני) וביציאה (אחרי).',
  rules_pdf_enabled: true,
  rules_pdf_file_id: '',
  rules_pdf_filename: 'תקנון-מועדון-הדיירים.pdf',
  hub_announcement_text: '',
  hub_announcement_type: 'info',
  allow_non_resident_owner_clubroom: false,
  require_proof_for_owner: false,
  require_proof_for_tenant: false,
  default_max_intercom_phones: 2,
  default_max_parking_phones_per_spot: 2,
  default_max_parking_plates_per_spot: 2,
  proof_retention_days: 7,
  lease_expiry_warning_days: 30,
  access_gates_json: JSON.stringify(DEFAULT_ACCESS_GATES),
  module_registry_enabled: true,
  module_resources_enabled: true,
  module_maintenance_enabled: false,
  module_notices_enabled: false,
  module_polls_enabled: false,
  chairs_total_inventory: 40,
  chairs_reserved_for_clubroom: 16,
  chairs_max_per_apartment: 15,
  chairs_max_loan_hours: 96,
  fridge_max_concurrent_slots: 3,
  fridge_max_loan_hours: 72,
  resource_nuki_access_enabled: false,
  resource_nuki_window_minutes: 30,
  resource_handover_instructions:
    'תיאום פתיחת המועדון לאיסוף והחזרה מתבצע מול ועד הבית או בעל/ת המפתח.',
};

export const DEFAULT_CHECKPOINTS: PhotoCheckpoint[] = [
  {
    checkpoint_id: 'CHK-KITCHEN',
    label: 'מטבח וכיור',
    instructions: 'צלמו את השיש הנקי, הכיור הריק והמקרר הסגור.',
    example_photo_url: '',
    stage: 'both',
    required: true,
    sort_order: 1,
    active: true,
  },
  {
    checkpoint_id: 'CHK-MAIN-ROOM',
    label: 'שולחנות וכיסאות',
    instructions: 'עמדו ליד הכניסה וצלמו את החלל המרכזי, השולחנות והכיסאות.',
    example_photo_url: '',
    stage: 'both',
    required: true,
    sort_order: 2,
    active: true,
  },
  {
    checkpoint_id: 'CHK-TRASH',
    label: 'פינת אשפה ומיחזור',
    instructions: 'ודאו שהפחים רוקנו והוכנסה שקית חדשה.',
    example_photo_url: '',
    stage: 'after',
    required: true,
    sort_order: 3,
    active: true,
  },
  {
    checkpoint_id: 'CHK-AC-LIGHTS',
    label: 'מזגן ותאורה כבויים',
    instructions: 'צלמו את יחידת המיזוג והאורות כבויים לפני נעילת הדלת.',
    example_photo_url: '',
    stage: 'after',
    required: true,
    sort_order: 4,
    active: true,
  },
];
