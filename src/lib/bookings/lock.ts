import { withDistributedLock } from '@/lib/security/rate-limit';

// Shared in-process queue + distributed lock for Club Room Bookings and Resource Loans
// so bidirectional single-door Nuki overlap checks and inventory math can never race or deadlock.
let bookingLockChain = Promise.resolve();

export async function withBookingLock<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = bookingLockChain;
  bookingLockChain = prev.then(() => next);
  await prev;
  try {
    return await withDistributedLock('booking', fn);
  } finally {
    release();
  }
}
