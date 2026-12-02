import { getConfig } from '@/lib/config';
import { sendEmail } from '@/lib/notifications/email';
import { buildBookingIcs } from '@/lib/notifications/ics';
import { sendWhatsAppMessage } from '@/lib/notifications/whatsapp';
import type { Booking, BuildingSettings, Resident } from '@/lib/types';

function wrapHtml(title: string, bodyHtml: string, buildingName: string): string {
  return `<!doctype html>
<html lang="he" dir="rtl">
  <body dir="rtl" style="margin:0;padding:24px;background:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1C211E;text-align:right;">
    <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;padding:28px;border:1px solid #E5E1D8;">
      <div style="font-size:12px;color:#1E4D3B;font-weight:700;margin-bottom:8px;">${buildingName} · מועדון הדיירים</div>
      <h1 style="margin:0 0 16px;font-size:21px;line-height:1.35;color:#1C211E;">${title}</h1>
      <div style="font-size:15px;line-height:1.65;color:#3A423D;">${bodyHtml}</div>
      <hr style="border:none;border-top:1px solid #ECE8DF;margin:24px 0 14px;" />
      <p style="margin:0;font-size:12px;color:#727A74;">הודעה אוטומטית ממערכת הזמנת מועדון הדיירים — ${buildingName}.</p>
    </div>
  </body>
</html>`;
}

export async function sendLoginOtpNotification(
  resident: Resident,
  code: string,
  settings: BuildingSettings
): Promise<void> {
  const subject = `קוד אימות לכניסה למועדון הדיירים (${settings.building_name}): ${code}`;
  const text = `שלום ${resident.full_name},\n\nקוד האימות שלך לכניסה למערכת הוא: ${code}\nהקוד תקף ל-10 דקות.\n\nאם לא ביקשת קוד זה, ניתן להתעלם מהודעה זו.`;
  const html = wrapHtml(
    'קוד האימות שלך להתחברות',
    `<p>שלום ${resident.full_name},</p>
     <p>יש להזין את קוד 6 הספרות הבא כדי להתחבר למערכת הזמנת מועדון הדיירים:</p>
     <div dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.25em;background:#F3F0E8;padding:16px 20px;border-radius:10px;text-align:center;color:#1E4D3B;margin:16px 0;">${code}</div>
     <p style="font-size:13px;color:#6E756F;">הקוד תקף למשך 10 דקות.</p>`,
    settings.building_name
  );

  await sendEmail({ to: resident.email, subject, text, html });
  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `קוד כניסה למועדון הדיירים (${settings.building_name}): ${code} (תקף ל-10 דקות)`,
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
    accessText = `קוד זמני לקודן Nuki: ${booking.nuki_access_code}\nפעיל ${settings.buffer_before_minutes} דקות לפני ההתחלה ועד ${settings.buffer_after_minutes} דקות אחרי הסיום.`;
    accessHtml = `<div style="background:#EEF5F1;border:1px solid #C6DFD1;border-radius:12px;padding:16px;margin:16px 0;text-align:center;">
      <div style="font-size:12px;color:#1E4D3B;font-weight:700;">קוד כניסה זמני לקודן Nuki</div>
      <div dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:0.22em;color:#163B2D;margin:6px 0;">${booking.nuki_access_code}</div>
      <div style="font-size:12px;color:#476356;">פעיל ${settings.buffer_before_minutes} דקות לפני ההתחלה ועד ${settings.buffer_after_minutes} דקות אחרי הסיום</div>
    </div>`;
  } else if (booking.nuki_auth_type === 'app_invite') {
    accessText =
      booking.nuki_status === 'scheduled'
        ? 'הזמנה זמנית לאפליקציית Nuki תישלח אליך אוטומטית 24 שעות לפני האירוע.'
        : 'הזמנה זמנית לאפליקציית Nuki הונפקה! בדקו את תיבת המייל מ-Nuki להפעלת המפתח.';
    accessHtml = `<div style="background:#EEF5F1;border:1px solid #C6DFD1;border-radius:12px;padding:14px 16px;margin:16px 0;">
      <strong style="color:#1E4D3B;">גישה באפליקציית Nuki:</strong> ${accessText}
    </div>`;
  } else if (booking.nuki_status === 'failed') {
    accessText = 'הנפקת המפתח הזמני ממתינה לניסיון חוזר. ועד הבית קיבל התראה.';
    accessHtml = `<div style="background:#FEF3EC;border:1px solid #F2C9AE;border-radius:12px;padding:14px 16px;margin:16px 0;color:#8A3D15;">${accessText}</div>`;
  }

  const subject = `הזמנת מועדון הדיירים אושרה: ${booking.date} (${booking.start_time}–${booking.end_time})`;
  const text = [
    `שלום ${resident.full_name},`,
    '',
    `ההזמנה שלך למועדון הדיירים אושרה!`,
    `תאריך: ${booking.date}`,
    `שעות: ${booking.start_time} – ${booking.end_time}`,
    `דירה: ${booking.apartment}`,
    accessText ? `\n${accessText}` : '',
    '',
    `בהגעה למועדון, יש להשלים את אשף צילומי הכניסה (כ-60 שניות):`,
    beforeWizardUrl,
    '',
    `בסיום האירוע, יש להשלים את אשף צילומי היציאה:`,
    afterWizardUrl,
  ]
    .filter(Boolean)
    .join('\n');

  const html = wrapHtml(
    'ההזמנה שלך למועדון הדיירים אושרה',
    `<p>שלום ${resident.full_name},</p>
     <p><strong dir="ltr">${booking.date}</strong> · <strong dir="ltr">${booking.start_time} – ${booking.end_time}</strong> (דירה ${booking.apartment})</p>
     ${accessHtml}
     <p style="margin-top:18px;">עם ההגעה למועדון, אנא מלאו את <strong>אשף צילומי הכניסה (לפני)</strong>:</p>
     <p><a href="${beforeWizardUrl}" style="display:inline-block;background:#1E4D3B;color:#FFFFFF;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;">פתיחת אשף צילומי כניסה</a></p>
     <p style="font-size:13px;color:#5D6660;">קובץ זימון ליומן (<code>.ics</code>) מצורף למייל זה.</p>`,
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
    text: `הזמנת מועדון הדיירים (${settings.building_name}) אושרה לתאריך ${booking.date} בין ${booking.start_time}-${booking.end_time}.${accessText ? ` ${accessText}` : ''} אשף כניסה: ${beforeWizardUrl}`,
    eventType: 'booking_confirmed',
  });
}

export async function sendBookingPendingNotification(
  resident: Resident,
  booking: Booking,
  settings: BuildingSettings
): Promise<void> {
  const subject = `בקשת הזמנה למועדון הדיירים התקבלה: ${booking.date} (${booking.start_time}–${booking.end_time})`;
  const text = `שלום ${resident.full_name},\n\nבקשתך להזמנת מועדון הדיירים בתאריך ${booking.date} (${booking.start_time}–${booking.end_time}) התקבלה וממתינה לאישור ועד הבית.`;
  const html = wrapHtml(
    'בקשת ההזמנה התקבלה',
    `<p>שלום ${resident.full_name},</p>
     <p>בקשתך לתאריך <strong dir="ltr">${booking.date}</strong> (<span dir="ltr">${booking.start_time} – ${booking.end_time}</span>) ממתינה לאישור ועד הבית. מיד עם האישור יישלחו אליך האישור וקוד הכניסה הזמני.</p>`,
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

  const subject = `תזכורת מהירה לסיום: השלמת צילומי יציאה ממועדון הדיירים (${booking.date})`;
  const text = [
    `שלום ${resident.full_name},`,
    '',
    `מקווים שנהניתם במועדון הדיירים!`,
    `לפני הנעילה, אנא הקדישו דקה להשלמת אשף צילומי היציאה (מציג את צילומי הכניסה שלכם להשוואה נוחה):`,
    afterWizardUrl,
    '',
    `תזכורת קצרה: פינוי אשפה, ניגוב משטחים וכיבוי מזגנים ואורות.`,
  ].join('\n');

  const html = wrapHtml(
    'מקווים שנהניתם — תזכורת קצרה לפני היציאה',
    `<p>שלום ${resident.full_name},</p>
     <p>השימוש במועדון הדיירים בתאריך <strong dir="ltr">${booking.date} (${booking.start_time} – ${booking.end_time})</strong> עומד להסתיים.</p>
     <p>אנא הקדישו 60 שניות להשלמת <strong>אשף צילומי היציאה (אחרי)</strong> — בכל שלב תראו את הצילום שצילמתם בכניסה:</p>
     <p><a href="${afterWizardUrl}" style="display:inline-block;background:#C86D3B;color:#FFFFFF;text-decoration:none;padding:12px 20px;border-radius:9px;font-weight:600;">התחלת אשף צילומי יציאה</a></p>
     <p style="font-size:13px;color:#5D6660;">תזכורת: פינוי אשפה, ניקוי משטחים וכיבוי מזגנים ותאורה לפני הנעילה.</p>`,
    settings.building_name
  );

  await sendEmail({ to: resident.email, subject, text, html });
  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `תודה על השימוש במועדון הדיירים (${settings.building_name})! אנא השלימו את אשף צילומי היציאה לפני הנעילה: ${afterWizardUrl}`,
    eventType: 'post_booking_reminder',
  });
}

export async function sendBookingCancelledNotification(
  resident: Resident,
  booking: Booking,
  settings: BuildingSettings,
  reason?: string
): Promise<void> {
  const subject = `בוטלה הזמנת מועדון הדיירים: ${booking.date} (${booking.start_time}–${booking.end_time})`;
  const text = `שלום ${resident.full_name},\n\nהזמנתך למועדון הדיירים בתאריך ${booking.date} (${booking.start_time}–${booking.end_time}) בוטלה והקוד הזמני לדלת בוטל.${reason ? `\nהערה: ${reason}` : ''}`;
  const html = wrapHtml(
    'ההזמנה בוטלה',
    `<p>שלום ${resident.full_name},</p>
     <p>הזמנתך לתאריך <strong dir="ltr">${booking.date} (${booking.start_time} – ${booking.end_time})</strong> בוטלה, וכל קוד כניסה זמני שהונפק בוטל מהמנעול.</p>
     ${reason ? `<p><strong>הערה:</strong> ${reason}</p>` : ''}`,
    settings.building_name
  );
  await sendEmail({ to: resident.email, subject, text, html });
  await sendWhatsAppMessage({
    toPhoneE164: resident.phone_e164,
    text: `הזמנת מועדון הדיירים (${settings.building_name}) לתאריך ${booking.date} (${booking.start_time}-${booking.end_time}) בוטלה.`,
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
          subject: `[ועד הבית] ${subject}`,
          text: details,
          html,
        })
      )
  );
}
