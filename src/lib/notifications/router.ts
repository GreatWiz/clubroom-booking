import { getConfig } from '@/lib/config';
import { sendEmail } from '@/lib/notifications/email';
import { buildBookingIcs } from '@/lib/notifications/ics';
import { sendWhatsAppMessage } from '@/lib/notifications/whatsapp';
import type { Booking, BuildingSettings, Resident } from '@/lib/types';

function wrapHtml(title: string, bodyHtml: string, buildingName: string): string {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1C211E;">
    <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;padding:28px;border:1px solid #E5E1D8;">
      <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#1E4D3B;font-weight:700;margin-bottom:8px;">${buildingName} · Club Room</div>
      <h1 style="margin:0 0 16px;font-size:21px;line-height:1.3;color:#1C211E;">${title}</h1>
      <div style="font-size:15px;line-height:1.6;color:#3A423D;">${bodyHtml}</div>
      <hr style="border:none;border-top:1px solid #ECE8DF;margin:24px 0 14px;" />
      <p style="margin:0;font-size:12px;color:#727A74;">Automated message from ${buildingName} Club Room Booking.</p>
    </div>
  </body>
</html>`;
}

export async function sendLoginOtpNotification(
  resident: Resident,
  code: string,
  settings: BuildingSettings
): Promise<void> {
  const subject = `Your ${settings.building_name} sign-in code: ${code}`;
  const text = `Hi ${resident.full_name},\n\nYour Club Room sign-in code is: ${code}\nThis code expires in 10 minutes.\n\nIf you did not request this, you can safely ignore it.`;
  const html = wrapHtml(
    'Your sign-in verification code',
    `<p>Hi ${resident.full_name},</p>
     <p>Enter this 6-digit code to sign in to the Club Room booking portal:</p>
     <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.25em;background:#F3F0E8;padding:16px 20px;border-radius:10px;text-align:center;color:#1E4D3B;margin:16px 0;">${code}</div>
     <p style="font-size:13px;color:#6E756F;">This code expires in 10 minutes.</p>`,
    settings.building_name
  );

  await sendEmail({ to: resident.email, subject, text, html });
  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `${settings.building_name} Club Room login code: ${code} (valid 10 min)`,
    eventType: 'otp',
  });
}

export async function sendBookingConfirmedNotification(
  resident: Resident,
  booking: Booking,
  settings: BuildingSettings
): Promise<void> {
  const appUrl = getConfig().NEXT_PUBLIC_APP_URL;
  const beforeWizardUrl = `${appUrl}/bookings/${booking.booking_id}/wizard/before`;
  const afterWizardUrl = `${appUrl}/bookings/${booking.booking_id}/wizard/after`;
  const ics = buildBookingIcs(booking, settings, appUrl);

  let accessHtml = '';
  let accessText = '';
  if (booking.nuki_auth_type === 'keypad_pin' && booking.nuki_status === 'issued') {
    accessText = `Door Keypad PIN: ${booking.nuki_access_code}\nValid from ${settings.buffer_before_minutes} min before start until ${settings.buffer_after_minutes} min after end.`;
    accessHtml = `<div style="background:#EEF5F1;border:1px solid #C6DFD1;border-radius:12px;padding:16px;margin:16px 0;text-align:center;">
      <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#1E4D3B;font-weight:700;">Temporary Nuki Keypad PIN</div>
      <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:0.22em;color:#163B2D;margin:6px 0;">${booking.nuki_access_code}</div>
      <div style="font-size:12px;color:#476356;">Active ${settings.buffer_before_minutes}m before start to ${settings.buffer_after_minutes}m after end</div>
    </div>`;
  } else if (booking.nuki_auth_type === 'app_invite') {
    accessText =
      booking.nuki_status === 'scheduled'
        ? 'Your temporary Nuki App invite will be emailed automatically 24 hours before your booking.'
        : 'Your temporary Nuki App invite has been issued! Check your inbox from Nuki to activate access in the Nuki App.';
    accessHtml = `<div style="background:#EEF5F1;border:1px solid #C6DFD1;border-radius:12px;padding:14px 16px;margin:16px 0;">
      <strong style="color:#1E4D3B;">Nuki App Access:</strong> ${accessText}
    </div>`;
  } else if (booking.nuki_status === 'failed') {
    accessText =
      'Temporary door key generation is pending retry. The building committee has been notified.';
    accessHtml = `<div style="background:#FEF3EC;border:1px solid #F2C9AE;border-radius:12px;padding:14px 16px;margin:16px 0;color:#8A3D15;">${accessText}</div>`;
  }

  const subject = `Club Room Confirmed: ${booking.date} (${booking.start_time}–${booking.end_time})`;
  const text = [
    `Hi ${resident.full_name},`,
    '',
    `Your Club Room reservation is confirmed!`,
    `Date: ${booking.date}`,
    `Time: ${booking.start_time} – ${booking.end_time}`,
    `Apartment: ${booking.apartment}`,
    accessText ? `\n${accessText}` : '',
    '',
    `When you arrive, complete the 60-second Check-In Photo Wizard:`,
    beforeWizardUrl,
    '',
    `Before leaving, complete the Check-Out Photo Wizard:`,
    afterWizardUrl,
  ]
    .filter(Boolean)
    .join('\n');

  const html = wrapHtml(
    'Your Club Room booking is confirmed',
    `<p>Hi ${resident.full_name},</p>
     <p><strong>${booking.date}</strong> · <strong>${booking.start_time} – ${booking.end_time}</strong> (Apt ${booking.apartment})</p>
     ${accessHtml}
     <p style="margin-top:18px;">When you arrive, please run the quick <strong>Before Photo Wizard</strong> so everything is documented:</p>
     <p><a href="${beforeWizardUrl}" style="display:inline-block;background:#1E4D3B;color:#FFFFFF;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;">Open Check-In Photo Wizard</a></p>
     <p style="font-size:13px;color:#5D6660;">A calendar invite (<code>.ics</code>) is attached to this email.</p>`,
    settings.building_name
  );

  await sendEmail({
    to: resident.email,
    subject,
    text,
    html,
    attachments: [
      {
        filename: `clubroom-${booking.date}.ics`,
        content: ics,
        contentType: 'text/calendar; charset=utf-8; method=PUBLISH',
      },
    ],
  });

  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `${settings.building_name} Club Room confirmed for ${booking.date} ${booking.start_time}-${booking.end_time}.${accessText ? ` ${accessText}` : ''} Check-In Wizard: ${beforeWizardUrl}`,
    eventType: 'booking_confirmed',
  });
}

export async function sendBookingPendingNotification(
  resident: Resident,
  booking: Booking,
  settings: BuildingSettings
): Promise<void> {
  const subject = `Club Room Request Received: ${booking.date} (${booking.start_time}–${booking.end_time})`;
  const text = `Hi ${resident.full_name},\n\nWe received your Club Room request for ${booking.date} (${booking.start_time}–${booking.end_time}). The building committee will review and confirm shortly.`;
  const html = wrapHtml(
    'Booking request received',
    `<p>Hi ${resident.full_name},</p>
     <p>Your request for <strong>${booking.date}</strong> (${booking.start_time} – ${booking.end_time}) is awaiting committee approval. You'll receive your confirmation and temporary door access as soon as it's approved.</p>`,
    settings.building_name
  );
  await sendEmail({ to: resident.email, subject, text, html });
}

export async function sendPostBookingReminderNotification(
  resident: Resident,
  booking: Booking,
  settings: BuildingSettings
): Promise<void> {
  const appUrl = getConfig().NEXT_PUBLIC_APP_URL;
  const afterWizardUrl = `${appUrl}/bookings/${booking.booking_id}/wizard/after`;

  const subject = `Quick Wrap-Up: Complete Your Club Room Check-Out Photos (${booking.date})`;
  const text = [
    `Hi ${resident.full_name},`,
    '',
    `Hope you had a great time in the Club Room!`,
    `Before locking up, please take 60 seconds to complete your Check-Out Photo Wizard (shows your Before photos side-by-side so nothing is missed):`,
    afterWizardUrl,
    '',
    `Quick checklist: empty trash, wipe counters, turn off AC & lights.`,
  ].join('\n');

  const html = wrapHtml(
    'Hope you had a great event — quick check-out reminder',
    `<p>Hi ${resident.full_name},</p>
     <p>Your Club Room booking for <strong>${booking.date} (${booking.start_time} – ${booking.end_time})</strong> is wrapping up.</p>
     <p>Please take 60 seconds to complete the guided <strong>Check-Out Photo Wizard</strong> (each step shows your Check-In photo for easy comparison):</p>
     <p><a href="${afterWizardUrl}" style="display:inline-block;background:#C86D3B;color:#FFFFFF;text-decoration:none;padding:12px 20px;border-radius:9px;font-weight:600;">Start Check-Out Photo Wizard</a></p>
     <p style="font-size:13px;color:#5D6660;">Reminder: empty trash, wipe surfaces, and switch off AC &amp; lights before leaving.</p>`,
    settings.building_name
  );

  await sendEmail({ to: resident.email, subject, text, html });
  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `Thanks for using the ${settings.building_name} Club Room! Please complete your 60-sec Check-Out Photo Wizard before leaving: ${afterWizardUrl}`,
    eventType: 'post_booking_reminder',
  });
}

export async function sendBookingCancelledNotification(
  resident: Resident,
  booking: Booking,
  settings: BuildingSettings,
  reason?: string
): Promise<void> {
  const subject = `Club Room Booking Cancelled: ${booking.date} (${booking.start_time}–${booking.end_time})`;
  const text = `Hi ${resident.full_name},\n\nYour Club Room booking for ${booking.date} (${booking.start_time}–${booking.end_time}) has been cancelled and any temporary door key has been revoked.${reason ? `\nNote: ${reason}` : ''}`;
  const html = wrapHtml(
    'Booking cancelled',
    `<p>Hi ${resident.full_name},</p>
     <p>Your booking for <strong>${booking.date} (${booking.start_time} – ${booking.end_time})</strong> has been cancelled, and any temporary smart lock key has been revoked.</p>
     ${reason ? `<p><strong>Note:</strong> ${reason}</p>` : ''}`,
    settings.building_name
  );
  await sendEmail({ to: resident.email, subject, text, html });
  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `Your ${settings.building_name} Club Room booking for ${booking.date} (${booking.start_time}-${booking.end_time}) was cancelled.`,
    eventType: 'booking_cancelled',
  });
}

export async function sendAdminAlertNotification(
  admins: Resident[],
  subject: string,
  details: string,
  settings: BuildingSettings
): Promise<void> {
  const html = wrapHtml(subject, `<p>${details.replace(/\n/g, '<br/>')}</p>`, settings.building_name);
  await Promise.all(
    admins
      .filter((a) => a.email && a.status === 'active')
      .map((admin) =>
        sendEmail({
          to: admin.email,
          subject: `[Admin] ${subject}`,
          text: details,
          html,
        })
      )
  );
}
