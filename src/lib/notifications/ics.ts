import type { Booking, BuildingSettings } from '@/lib/types';

function formatIcsDate(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

export function buildBookingIcs(
  booking: Booking,
  settings: BuildingSettings,
  appUrl: string
): string {
  const summary = `מועדון הדיירים (${settings.building_name}) — ${booking.event_title || `דירה ${booking.apartment}`}`;
  const wizardBefore = `${appUrl}/bookings/${booking.booking_id}/wizard/before`;
  const wizardAfter = `${appUrl}/bookings/${booking.booking_id}/wizard/after`;
  const accessNote =
    booking.nuki_auth_type === 'keypad_pin' && booking.nuki_access_code
      ? `קוד כניסה לקודן Nuki: ${booking.nuki_access_code} (פעיל ${settings.buffer_before_minutes} דק׳ לפני ועד ${settings.buffer_after_minutes} דק׳ אחרי)`
      : booking.nuki_auth_type === 'app_invite'
        ? 'הזמנה זמנית לאפליקציית Nuki תישלח למייל.'
        : 'לפרטי כניסה פנו לועד הבית.';

  const description = [
    `מזהה הזמנה: ${booking.booking_id}`,
    `דירה: ${booking.apartment}`,
    accessNote,
    `אשף צילומי כניסה (לפני): ${wizardBefore}`,
    `אשף צילומי יציאה (אחרי): ${wizardAfter}`,
  ].join('\n');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClubRoomBooking//HE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${booking.booking_id}@clubroom.local`,
    `DTSTAMP:${formatIcsDate(new Date().toISOString())}`,
    `DTSTART:${formatIcsDate(booking.start_iso)}`,
    `DTEND:${formatIcsDate(booking.end_iso)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(`מועדון הדיירים — ${settings.building_name}`)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
