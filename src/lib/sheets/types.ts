import type {
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  Resident,
} from '@/lib/types';

export interface DataRepository {
  getSettings(): Promise<BuildingSettings>;
  updateSettings(partial: Partial<BuildingSettings>): Promise<BuildingSettings>;

  listResidents(): Promise<Resident[]>;
  findResidentById(residentId: string): Promise<Resident | null>;
  findResidentByIdentifier(identifier: string): Promise<Resident | null>;
  upsertResident(resident: Resident): Promise<Resident>;

  /** `fresh: true` bypasses any per-instance cache (used inside the booking critical section). */
  listBookings(options?: { fresh?: boolean }): Promise<Booking[]>;
  findBookingById(bookingId: string): Promise<Booking | null>;
  createBooking(booking: Booking): Promise<Booking>;
  updateBooking(bookingId: string, patch: Partial<Booking>): Promise<Booking>;

  listCheckpoints(): Promise<PhotoCheckpoint[]>;
  saveCheckpoints(checkpoints: PhotoCheckpoint[]): Promise<PhotoCheckpoint[]>;

  listPhotos(bookingId?: string): Promise<InspectionPhoto[]>;
  findPhotoById(photoId: string): Promise<InspectionPhoto | null>;
  upsertPhoto(photo: InspectionPhoto): Promise<InspectionPhoto>;
  updatePhotoReview(
    photoId: string,
    status: InspectionPhoto['admin_review_status']
  ): Promise<InspectionPhoto>;

  getTexts(): Promise<Record<string, string>>;
  saveTexts(texts: Record<string, string>): Promise<Record<string, string>>;

  appendAudit(entry: AuditLogEntry): Promise<void>;
  listAuditLogs(limit?: number): Promise<AuditLogEntry[]>;

  saveApartmentStats(rows: ApartmentStatsSheetRow[]): Promise<void>;
}
