export type ResidentRole = 'resident' | 'admin';
export type ResidentStatus = 'active' | 'pending' | 'suspended';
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
