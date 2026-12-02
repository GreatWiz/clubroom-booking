import type {
  AdminReviewStatus,
  BookingStatus,
  CheckpointStage,
  NukiMode,
  NukiStatus,
  PhotoCompletionStatus,
  ResidentRole,
  ResidentStatus,
} from '@/lib/types';

export const BOOKING_STATUS_HE: Record<BookingStatus, string> = {
  pending: 'ממתין לאישור',
  confirmed: 'מאושר',
  cancelled: 'בוטל',
  rejected: 'נדחה',
  completed: 'הסתיים',
};

export const PHOTO_STATUS_HE: Record<PhotoCompletionStatus, string> = {
  not_started: 'טרם בוצע',
  partial: 'חלקי',
  complete: 'הושלם',
  overdue: 'באיחור',
};

export const NUKI_STATUS_HE: Record<NukiStatus, string> = {
  not_required: 'לא נדרש',
  scheduled: 'מתוזמן (24 שעות לפני)',
  issued: 'הונפק',
  failed: 'נכשל — דורש ניסיון חוזר',
  revoked: 'בוטל',
  cleaned_up: 'נוקה מהמנעול',
};

export const NUKI_MODE_HE: Record<NukiMode, string> = {
  keypad_pin: 'קודן Nuki (קוד 6 ספרות)',
  app_invite: 'הזמנה לאפליקציית Nuki',
  disabled: 'ללא Nuki',
};

export const STAGE_HE: Record<CheckpointStage, string> = {
  both: 'כניסה ויציאה (לפני ואחרי)',
  before: 'כניסה (לפני) בלבד',
  after: 'יציאה (אחרי) בלבד',
  booking: 'קובץ בטופס ההזמנה',
};

export const REVIEW_STATUS_HE: Record<AdminReviewStatus, string> = {
  pending: 'ממתין לבדיקה',
  ok: 'תקין',
  issue_flagged: 'דווחה בעיה',
};

export const ROLE_HE: Record<ResidentRole, string> = {
  resident: 'דייר/ת',
  admin: 'ועד הבית',
};

export const RESIDENT_STATUS_HE: Record<ResidentStatus, string> = {
  active: 'פעיל',
  pending: 'ממתין',
  suspended: 'מושהה',
};
