import { describe, it, expect, beforeEach } from 'vitest';
import { setRepositoryForTests } from '@/lib/sheets/repository';
import type { DataRepository } from '@/lib/sheets/types';
import {
  cancelBooking,
  createBookingForResident,
  runScheduledSync,
  saveWizardPhoto,
} from '@/lib/bookings/service';
import {
  DEFAULT_CHECKPOINTS,
  DEFAULT_SETTINGS,
  type AuditLogEntry,
  type Booking,
  type BuildingSettings,
  type InspectionPhoto,
  type PhotoCheckpoint,
  type Resident,
} from '@/lib/types';

class InMemoryRepo implements DataRepository {
  settings: BuildingSettings = { ...DEFAULT_SETTINGS };
  residents: Resident[] = [
    {
      resident_id: 'RES-ADMIN',
      full_name: 'Admin',
      apartment: '1A',
      email: 'admin@test.house',
      phone_e164: '+972501111111',
      role: 'admin',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
    },
    {
      resident_id: 'RES-001',
      full_name: 'Dana',
      apartment: '4B',
      email: 'dana@test.house',
      phone_e164: '+972502222222',
      role: 'resident',
      status: 'active',
      preferred_channel: 'email',
      notes: '',
    },
  ];
  bookings: Booking[] = [];
  checkpoints: PhotoCheckpoint[] = [...DEFAULT_CHECKPOINTS];
  photos: InspectionPhoto[] = [];
  audit: AuditLogEntry[] = [];

  async getSettings() { return this.settings; }
  async updateSettings(p: Partial<BuildingSettings>) {
    this.settings = { ...this.settings, ...p };
    return this.settings;
  }
  async listResidents() { return this.residents; }
  async findResidentById(id: string) { return this.residents.find((r) => r.resident_id === id) ?? null; }
  async findResidentByIdentifier(id: string) {
    return this.residents.find((r) => r.email === id.toLowerCase() || r.phone_e164 === id) ?? null;
  }
  async upsertResident(r: Resident) {
    const idx = this.residents.findIndex((x) => x.resident_id === r.resident_id);
    if (idx === -1) this.residents.push(r);
    else this.residents[idx] = r;
    return r;
  }
  async listBookings() { return this.bookings; }
  async findBookingById(id: string) { return this.bookings.find((b) => b.booking_id === id) ?? null; }
  async createBooking(b: Booking) {
    this.bookings.push(b);
    return b;
  }
  async updateBooking(id: string, patch: Partial<Booking>) {
    const idx = this.bookings.findIndex((b) => b.booking_id === id);
    this.bookings[idx] = { ...this.bookings[idx], ...patch };
    return this.bookings[idx];
  }
  async listCheckpoints() { return this.checkpoints; }
  async saveCheckpoints(c: PhotoCheckpoint[]) {
    this.checkpoints = c;
    return c;
  }
  async listPhotos(bookingId?: string) {
    return bookingId ? this.photos.filter((p) => p.booking_id === bookingId) : this.photos;
  }
  async findPhotoById(id: string) { return this.photos.find((p) => p.photo_id === id) ?? null; }
  async upsertPhoto(p: InspectionPhoto) {
    const idx = this.photos.findIndex(
      (x) => x.booking_id === p.booking_id && x.checkpoint_id === p.checkpoint_id && x.stage === p.stage
    );
    if (idx === -1) this.photos.push(p);
    else this.photos[idx] = p;
    return p;
  }
  async updatePhotoReview(id: string, status: InspectionPhoto['admin_review_status']) {
    const idx = this.photos.findIndex((p) => p.photo_id === id);
    this.photos[idx] = { ...this.photos[idx], admin_review_status: status };
    return this.photos[idx];
  }
  texts: Record<string, string> = {};
  async getTexts() { return this.texts; }
  async saveTexts(t: Record<string, string>) {
    this.texts = t;
    return this.texts;
  }
  async appendAudit(e: AuditLogEntry) { this.audit.push(e); }
  async listAuditLogs(limit = 50) { return this.audit.slice(-limit); }
}

describe('End-to-end Booking, Nuki, Photo Wizard & Post-Booking Reminder Service', () => {
  let repo: InMemoryRepo;

  beforeEach(() => {
    repo = new InMemoryRepo();
    setRepositoryForTests(repo);
  });

  it('creates booking with Nuki Keypad PIN, completes Before photos, sends post-booking reminder, flags overdue, and cleans up Nuki key', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const dateStr = tomorrow.toISOString().slice(0, 10);
    const resident = repo.residents[1];

    const created = await createBookingForResident(resident, {
      date: dateStr,
      start_time: '18:00',
      end_time: '20:00',
      guests_count: 12,
      event_title: 'Anniversary',
      accepted_rules: true,
    });

    expect(created.error).toBeUndefined();
    expect(created.booking?.status).toBe('confirmed');
    expect(created.booking?.nuki_status).toBe('issued');
    expect(created.booking?.nuki_access_code).toMatch(/^[1-9]{6}$/);

    const bookingId = created.booking!.booking_id;

    // Upload both required Before wizard photos
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    await saveWizardPhoto({
      actor: resident,
      bookingId,
      checkpointId: 'CHK-KITCHEN',
      stage: 'before',
      residentNote: '',
      buffer: fakeJpeg,
      mimeType: 'image/jpeg',
    });
    const second = await saveWizardPhoto({
      actor: resident,
      bookingId,
      checkpointId: 'CHK-MAIN-ROOM',
      stage: 'before',
      residentNote: 'All clean',
      buffer: fakeJpeg,
      mimeType: 'image/jpeg',
    });
    expect(second.booking.before_photos_status).toBe('complete');

    // Run cron right at end of booking -> sends post-booking reminder!
    const endTime = new Date(created.booking!.end_iso);
    const syncAtEnd = await runScheduledSync(new Date(endTime.getTime() + 60_000));
    expect(syncAtEnd.postBookingRemindersSent).toBe(1);
    expect((await repo.findBookingById(bookingId))?.post_booking_reminder_sent).toBe(true);

    // Run cron 3 hours later -> flags overdue After photos
    const syncOverdue = await runScheduledSync(new Date(endTime.getTime() + 3 * 60 * 60 * 1000));
    expect(syncOverdue.overduePhotosFlagged).toBe(1);
    expect((await repo.findBookingById(bookingId))?.after_photos_status).toBe('overdue');

    // Run cron 25 hours later -> cleans up expired Nuki authorization
    const syncCleanup = await runScheduledSync(new Date(endTime.getTime() + 25 * 60 * 60 * 1000));
    expect(syncCleanup.expiredNukiCleanedUp).toBe(1);
    expect((await repo.findBookingById(bookingId))?.nuki_status).toBe('cleaned_up');
  });

  it('schedules Nuki App Invite when booking is >36h away and revokes on cancellation', async () => {
    repo.settings.nuki_mode = 'app_invite';
    const nextWeek = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
    const dateStr = nextWeek.toISOString().slice(0, 10);
    const resident = repo.residents[1];

    const created = await createBookingForResident(resident, {
      date: dateStr,
      start_time: '15:00',
      end_time: '17:00',
      guests_count: 8,
      event_title: 'Book Club',
      accepted_rules: true,
    });
    expect(created.booking?.nuki_auth_type).toBe('app_invite');
    expect(created.booking?.nuki_status).toBe('scheduled');

    // Simulate cron 24h before start -> issues the App Invite
    const startMs = new Date(created.booking!.start_iso).getTime();
    const sync24h = await runScheduledSync(new Date(startMs - 24 * 60 * 60 * 1000));
    expect(sync24h.scheduledInvitesIssued).toBe(1);
    const issuedBooking = await repo.findBookingById(created.booking!.booking_id);
    expect(issuedBooking?.nuki_status).toBe('issued');

    // Cancel booking -> revokes Nuki auth
    const cancelled = await cancelBooking(resident, created.booking!.booking_id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.nuki_status).toBe('revoked');
  });
});
