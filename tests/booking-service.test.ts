import { describe, it, expect, beforeEach } from 'vitest';
import { setRepositoryForTests } from '@/lib/sheets/repository';
import {
  approveOrRejectBooking,
  cancelBooking,
  createBookingForResident,
  retryNukiKey,
  runScheduledSync,
  saveWizardPhoto,
  suspendResidentAccess,
} from '@/lib/bookings/service';
import { InMemoryRepo } from './helpers/in-memory-repo';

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

  describe('security guards (SEC-08/09/12/17)', () => {
    async function book(daysAhead: number, start = '18:00', end = '20:00') {
      const date = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const res = await createBookingForResident(repo.residents[1], {
        date,
        start_time: start,
        end_time: end,
        guests_count: 5,
        event_title: 'Test',
        accepted_rules: true,
      });
      expect(res.error).toBeUndefined();
      return res.booking!;
    }

    it('only approves or rejects pending requests', async () => {
      const confirmed = await book(2);
      await expect(approveOrRejectBooking(repo.residents[0], confirmed.booking_id, 'approve')).rejects.toThrow(
        /not pending/
      );
      await cancelBooking(repo.residents[1], confirmed.booking_id);
      await expect(approveOrRejectBooking(repo.residents[0], confirmed.booking_id, 'approve')).rejects.toThrow(
        /not pending/
      );
    });

    it('refuses to approve a pending request that overlaps a confirmed booking', async () => {
      const confirmed = await book(3);
      // Simulate a racing pending request for the same slot (created on another instance)
      repo.bookings.push({ ...confirmed, booking_id: 'BK-RACE', status: 'pending', nuki_auth_id: '', nuki_access_code: '' });
      await expect(approveOrRejectBooking(repo.residents[0], 'BK-RACE', 'approve')).rejects.toThrow(/overlaps/);
    });

    it('does not cancel twice or resurrect cancelled bookings via retry', async () => {
      const b = await book(4);
      await cancelBooking(repo.residents[1], b.booking_id);
      await expect(cancelBooking(repo.residents[1], b.booking_id)).rejects.toThrow(/cannot be cancelled/);
      await expect(retryNukiKey(repo.residents[0], b.booking_id)).rejects.toThrow(/confirmed/);
    });

    it('suspending a resident cancels their upcoming bookings and revokes door codes', async () => {
      const a = await book(5); // advance booking (counts as ongoing order)
      const b = await book(1); // within 2-day short-notice window (allowed because room is free)
      expect(repo.apartmentStats.find((r) => r.apartment === '4B')?.active_now).toBe(2);
      const cancelled = await suspendResidentAccess(repo.residents[0], repo.residents[1].resident_id);
      expect(cancelled).toBe(2);
      for (const id of [a.booking_id, b.booking_id]) {
        const after = await repo.findBookingById(id);
        expect(after?.status).toBe('cancelled');
        expect(after?.nuki_status).toBe('revoked');
      }
      expect(repo.audit.some((e) => e.action === 'RESIDENT_ACCESS_SUSPENDED')).toBe(true);
      const statsRow = repo.apartmentStats.find((r) => r.apartment === '4B');
      expect(statsRow?.active_now).toBe(0);
      expect(statsRow?.total_cancellations).toBeGreaterThanOrEqual(2);
    });

    it('blocks resident photo uploads to cancelled bookings', async () => {
      const b = await book(7);
      await cancelBooking(repo.residents[1], b.booking_id);
      await expect(
        saveWizardPhoto({
          actor: repo.residents[1],
          bookingId: b.booking_id,
          checkpointId: 'CHK-KITCHEN',
          stage: 'before',
          residentNote: '',
          buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
          mimeType: 'image/jpeg',
        })
      ).rejects.toThrow(/לא ניתן להעלות/);
    });

    it('serialises parallel booking requests for the same slot (no double booking)', async () => {
      const date = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const candidate = {
        date,
        start_time: '10:00',
        end_time: '12:00',
        guests_count: 5,
        event_title: 'Race',
        accepted_rules: true,
      };
      const results = await Promise.all([
        createBookingForResident(repo.residents[1], candidate),
        createBookingForResident(repo.residents[0], candidate),
        createBookingForResident(repo.residents[1], candidate),
      ]);
      expect(results.filter((r) => r.booking).length).toBe(1);
    });
  });
});
