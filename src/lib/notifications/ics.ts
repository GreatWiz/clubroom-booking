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
  const summary = `${settings.building_name} Club Room — ${booking.event_title || `Apt ${booking.apartment}`}`;
  const wizardBefore = `${appUrl}/bookings/${booking.booking_id}/wizard/before`;
  const wizardAfter = `${appUrl}/bookings/${booking.booking_id}/wizard/after`;
  const accessNote =
    booking.nuki_auth_type === 'keypad_pin' && booking.nuki_access_code
      ? `Door Keypad PIN: ${booking.nuki_access_code} (active ${settings.buffer_before_minutes}m before to ${settings.buffer_after_minutes}m after)`
      : booking.nuki_auth_type === 'app_invite'
        ? 'Nuki App Invite will be sent to your email.'
        : 'See building committee for door access.';

  const description = [
    `Booking ID: ${booking.booking_id}`,
    `Apartment: ${booking.apartment}`,
    accessNote,
    `Check-In Photo Wizard: ${wizardBefore}`,
    `Check-Out Photo Wizard: ${wizardAfter}`,
  ].join('\n');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClubRoomBooking//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${booking.booking_id}@clubroom.local`,
    `DTSTAMP:${formatIcsDate(new Date().toISOString())}`,
    `DTSTART:${formatIcsDate(booking.start_iso)}`,
    `DTEND:${formatIcsDate(booking.end_iso)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(`${settings.building_name} Club Room`)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
