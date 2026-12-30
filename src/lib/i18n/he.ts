import type {
  AccessCredentialStatus,
  AccessCredentialType,
  AdminReviewStatus,
  ApartmentOccupancyStatus,
  BookingStatus,
  CheckpointStage,
  CommitteeRequestStatus,
  FridgeKosherTag,
  NukiMode,
  NukiStatus,
  OccupancyRole,
  OwnerApprovalStatus,
  PhotoCompletionStatus,
  RegistrationRequestType,
  ResidentRole,
  ResidentStatus,
  ResourceLoanStatus,
  ResourceType,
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
  moved_out: 'עזב/ה',
};

export const OCCUPANCY_ROLE_HE: Record<OccupancyRole, string> = {
  owner_resident: 'בעל/ת דירה (גר בדירה)',
  non_resident_owner: 'בעל/ת דירה (משכיר)',
  tenant: 'שוכר/ת',
  household_member: 'בן/בת בית',
};

export const APARTMENT_OCCUPANCY_HE: Record<ApartmentOccupancyStatus, string> = {
  owner_occupied: 'בעלים גר',
  rented: 'מושכרת',
  vacant: 'ריקה',
  unregistered: 'טרם נרשמה',
};

export const CREDENTIAL_STATUS_HE: Record<AccessCredentialStatus, string> = {
  pending_approval: 'ממתין לאישור',
  approved_to_provision: 'ממתין לעדכון במערכת',
  active: 'פעיל',
  pending_revocation: 'ממתין להסרה',
  revoked: 'הוסר',
  rejected: 'נדחה',
};

export const CREDENTIAL_TYPE_HE: Record<AccessCredentialType, string> = {
  intercom_phone: 'טלפון אינטרקום',
  intercom_label: 'שם בפאנל אינטרקום',
  gate_phone: 'טלפון שער PalGate',
  license_plate: 'לוחית רישוי',
  remote_fob: 'שלט / צ׳יפ',
};

export const REQUEST_TYPE_HE: Record<RegistrationRequestType, string> = {
  new_owner: 'רישום בעל/ת דירה',
  new_tenant: 'רישום שוכר/ת',
  household_member: 'הוספת בן/בת בית',
  access_change: 'עדכון אינטרקום / חניה',
  move_out: 'דיווח סיום שכירות / מעבר',
};

export const OWNER_APPROVAL_HE: Record<OwnerApprovalStatus, string> = {
  not_required: 'לא נדרש',
  pending_owner: 'ממתין לאימות בעל הדירה',
  owner_approved: 'אומת ע״י בעל הדירה (ממתין לוועד)',
  owner_rejected: 'לא אומת ע״י בעל הדירה',
};

export const COMMITTEE_STATUS_HE: Record<CommitteeRequestStatus, string> = {
  pending: 'ממתין לוועד',
  approved: 'אושר',
  rejected: 'נדחה',
  cancelled: 'בוטל',
};

export const RESOURCE_TYPE_HE: Record<ResourceType, string> = {
  chairs: 'כיסאות',
  fridge: 'מקרר המועדון',
};

export const RESOURCE_LOAN_STATUS_HE: Record<ResourceLoanStatus, string> = {
  pending: 'ממתין לאישור',
  confirmed: 'מאושר',
  returned: 'הוחזר / פונה',
  cancelled: 'בוטל',
  rejected: 'נדחה',
};

export const FRIDGE_KOSHER_TAG_HE: Record<FridgeKosherTag, string> = {
  '': 'לא צוין',
  pareve: 'פרווה',
  dairy: 'חלבי',
  meat: 'בשרי',
  sealed_drinks: 'שתייה סגורה',
};
