import type {
  AccessCredential,
  Apartment,
  ApartmentStatsSheetRow,
  AuditLogEntry,
  Booking,
  BuildingSettings,
  InspectionPhoto,
  PhotoCheckpoint,
  RegistrationRequest,
  Resident,
  ResourceLoan,
} from '@/lib/types';

export interface DataRepository {
  getSettings(): Promise<BuildingSettings>;
  updateSettings(partial: Partial<BuildingSettings>): Promise<BuildingSettings>;

  listResidents(options?: { fresh?: boolean }): Promise<Resident[]>;
  findResidentById(residentId: string): Promise<Resident | null>;
  findResidentByIdentifier(identifier: string): Promise<Resident | null>;
  findResidentsByIdentifier?(identifier: string): Promise<Resident[]>;
  upsertResident(resident: Resident): Promise<Resident>;

  /** `fresh: true` bypasses any per-instance cache (used inside the booking critical section). */
  listBookings(options?: { fresh?: boolean }): Promise<Booking[]>;
  findBookingById(bookingId: string): Promise<Booking | null>;
  createBooking(booking: Booking): Promise<Booking>;
  updateBooking(bookingId: string, patch: Partial<Booking>): Promise<Booking>;

  listCheckpoints(): Promise<PhotoCheckpoint[]>;
  saveCheckpoints(checkpoints: PhotoCheckpoint[]): Promise<PhotoCheckpoint[]>;

  listPhotos(bookingId?: string, options?: { fresh?: boolean }): Promise<InspectionPhoto[]>;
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

  // Building Registry & Access Credentials
  listApartments(options?: { fresh?: boolean }): Promise<Apartment[]>;
  findApartmentById(apartmentId: string): Promise<Apartment | null>;
  upsertApartment(apartment: Apartment): Promise<Apartment>;
  saveApartments(apartments: Apartment[]): Promise<Apartment[]>;

  listAccessCredentials(
    filter?: {
      apartment?: string;
      residentId?: string;
      gateId?: string;
    },
    options?: { fresh?: boolean }
  ): Promise<AccessCredential[]>;
  findAccessCredentialById(credentialId: string): Promise<AccessCredential | null>;
  upsertAccessCredential(credential: AccessCredential): Promise<AccessCredential>;
  appendAccessCredentials?(credentials: AccessCredential[]): Promise<AccessCredential[]>;
  batchUpdateAccessCredentials?(credentials: AccessCredential[]): Promise<void>;

  listRegistrationRequests(options?: { fresh?: boolean }): Promise<RegistrationRequest[]>;
  findRegistrationRequestById(requestId: string): Promise<RegistrationRequest | null>;
  upsertRegistrationRequest(request: RegistrationRequest): Promise<RegistrationRequest>;

  // Shared Resources (Chair Lending & Fridge Use)
  listResourceLoans(options?: { fresh?: boolean }): Promise<ResourceLoan[]>;
  findResourceLoanById(loanId: string): Promise<ResourceLoan | null>;
  createResourceLoan(loan: ResourceLoan): Promise<ResourceLoan>;
  updateResourceLoan(loanId: string, patch: Partial<ResourceLoan>): Promise<ResourceLoan>;

  /** Optional single-call batch prefetch for Google Sheets quota optimization. */
  prefetchTabs?(tabs: string[]): Promise<void>;
}
