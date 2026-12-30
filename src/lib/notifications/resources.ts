import { getConfig } from '@/lib/config';
import {
  FRIDGE_KOSHER_TAG_HE,
  NUKI_STATUS_HE,
  RESOURCE_LOAN_STATUS_HE,
} from '@/lib/i18n/he';
import { sendEmail } from '@/lib/notifications/email';
import { escapeHtml } from '@/lib/notifications/router';
import type { BuildingSettings, FridgeKosherTag, Resident, ResourceLoan } from '@/lib/types';

export const KOSHER_TAG_HE: Record<FridgeKosherTag, string> = {
  ...FRIDGE_KOSHER_TAG_HE,
  '': '',
};

function cleanSubject(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

function wrapHtml(rawTitle: string, bodyHtml: string, rawBuildingName: string): string {
  const title = escapeHtml(rawTitle);
  const buildingName = escapeHtml(rawBuildingName);
  return `<!doctype html>
<html lang="he" dir="rtl">
  <body dir="rtl" style="margin:0;padding:24px;background:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1C211E;text-align:right;">
    <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;padding:28px;border:1px solid #E5E1D8;">
      <div style="font-size:12px;color:#1E4D3B;font-weight:700;margin-bottom:8px;">${buildingName} · ציוד ומקרר</div>
      <h1 style="margin:0 0 16px;font-size:21px;line-height:1.35;color:#1C211E;">${title}</h1>
      <div style="font-size:15px;line-height:1.65;color:#3A423D;">${bodyHtml}</div>
      <hr style="border:none;border-top:1px solid #ECE8DF;margin:24px 0 14px;" />
      <p style="margin:0;font-size:12px;color:#727A74;">הודעה אוטומטית מפורטל הבניין — ${buildingName}.</p>
    </div>
  </body>
</html>`;
}

function describeLoanHe(loan: ResourceLoan): string {
  if (loan.resource_type === 'chairs') {
    return `השאלת ${loan.quantity} כיסאות`;
  }
  const tag = KOSHER_TAG_HE[loan.kosher_tag] || '';
  return tag ? `שימוש במקרר (${tag})` : 'שימוש במקרר';
}

export async function sendResourceLoanConfirmationEmail(
  resident: Resident,
  loan: ResourceLoan,
  settings: BuildingSettings,
  warnings: string[] = []
): Promise<boolean> {
  const cfg = getConfig();
  const label = describeLoanHe(loan);
  const subject = cleanSubject(`${label} אושרה (${loan.pickup_date}) — ${settings.building_name}`);

  const pickupWhenHtml = `<span dir="ltr">${escapeHtml(loan.pickup_date)} ${escapeHtml(loan.pickup_time)}</span>`;
  const returnWhenHtml = `<span dir="ltr">${escapeHtml(loan.return_date)} ${escapeHtml(loan.return_time)}</span>`;

  let accessHtml = `<p style="background:#F3F0E8;padding:12px 14px;border-radius:10px;font-size:14px;"><strong>פתיחת המועדון:</strong> ${escapeHtml(settings.resource_handover_instructions)}</p>`;
  let accessText = `פתיחת המועדון: ${settings.resource_handover_instructions}`;

  if (settings.resource_nuki_access_enabled && settings.nuki_mode === 'keypad_pin') {
    const pickupPart =
      loan.nuki_pickup_status === 'issued' && loan.nuki_pickup_code
        ? `קוד איסוף/הכנסה (${pickupWhenHtml}): <strong dir="ltr">${escapeHtml(loan.nuki_pickup_code)}</strong>`
        : loan.nuki_pickup_status === 'scheduled'
          ? `קוד איסוף/הכנסה יישלח אוטומטית כ-24 שעות לפני המועד`
          : `תיאום פתיחה ידני (או שימוש בקוד ההזמנה הקיימת שלך)`;
    const returnPart =
      loan.nuki_return_status === 'issued' && loan.nuki_return_code
        ? `קוד החזרה/פינוי (${returnWhenHtml}): <strong dir="ltr">${escapeHtml(loan.nuki_return_code)}</strong>`
        : loan.nuki_return_status === 'scheduled'
          ? `קוד החזרה/פינוי יישלח אוטומטית כ-24 שעות לפני המועד`
          : `תיאום פתיחה ידני`;
    accessHtml = `<div style="background:#EAF4EE;padding:14px;border-radius:10px;border:1px solid #C5E0CF;margin:14px 0;">
      <div style="font-weight:700;color:#1E4D3B;margin-bottom:6px;">קודי גישה זמניים לקודן Nuki (חלון ${settings.resource_nuki_window_minutes} דק׳)</div>
      <div style="font-size:14px;">• ${pickupPart}</div>
      <div style="font-size:14px;margin-top:4px;">• ${returnPart}</div>
    </div>`;
    const pickupTextVal = loan.nuki_pickup_code || NUKI_STATUS_HE[loan.nuki_pickup_status];
    const returnTextVal = loan.nuki_return_code || NUKI_STATUS_HE[loan.nuki_return_status];
    accessText = `קוד איסוף/הכנסה: ${pickupTextVal} | קוד החזרה/פינוי: ${returnTextVal}`;
  }

  const warnHtml =
    warnings.length > 0
      ? `<div style="background:#FEF3C7;border:1px solid #F59E0B;border-radius:10px;padding:12px;margin:14px 0;font-size:14px;color:#78350F;">${warnings
          .map((w) => `<div>⚠️ ${escapeHtml(w)}</div>`)
          .join('')}</div>`
      : '';

  const fridgeChecklist =
    loan.resource_type === 'fridge'
      ? `<p style="font-size:13px;color:#555;">תזכורת למקרר המשותף: יש לארוז היטב בקופסה אטומה, לסמן <strong>דירה ${escapeHtml(loan.apartment)}</strong> ולפנות עד מועד הסיום.</p>`
      : '';

  const html = wrapHtml(
    `${label} אושרה`,
    `<p>שלום ${escapeHtml(resident.full_name)},</p>
     <p>בקשתך ל<strong>${escapeHtml(label)}</strong> אושרה אוטומטית.</p>
     <ul style="padding-right:20px;">
       <li><strong>דירה:</strong> ${escapeHtml(loan.apartment)}</li>
       <li><strong>${loan.resource_type === 'fridge' ? 'הכנסה למקרר' : 'איסוף'}:</strong> ${pickupWhenHtml}</li>
       <li><strong>${loan.resource_type === 'fridge' ? 'פינוי מהמקרר' : 'החזרה'}:</strong> ${returnWhenHtml}</li>
       ${loan.notes ? `<li><strong>הערה:</strong> ${escapeHtml(loan.notes)}</li>` : ''}
     </ul>
     ${accessHtml}
     ${warnHtml}
     ${fridgeChecklist}
     <p><a href="${escapeHtml(cfg.NEXT_PUBLIC_APP_URL)}/resources" style="color:#1E4D3B;font-weight:700;">לצפייה וסימון החזרה בפורטל ←</a></p>`,
    settings.building_name
  );

  const text = `שלום ${resident.full_name},\n${label} אושרה (דירה ${loan.apartment}).\nאיסוף/הכנסה: ${loan.pickup_date} ${loan.pickup_time}\nהחזרה/פינוי: ${loan.return_date} ${loan.return_time}\n${accessText}\n${cfg.NEXT_PUBLIC_APP_URL}/resources`;

  const res = await sendEmail({ to: resident.email, subject, text, html });
  return res.sent;
}

export async function sendResourceLoanCommitteeNotification(
  admins: Resident[],
  headline: string,
  loan: ResourceLoan,
  extraLine: string,
  settings: BuildingSettings
): Promise<boolean> {
  const activeAdmins = admins.filter((a) => a.role === 'admin' && a.status === 'active' && a.email);
  if (activeAdmins.length === 0) return false;

  const cfg = getConfig();
  const label = describeLoanHe(loan);
  const statusHe = RESOURCE_LOAN_STATUS_HE[loan.status] ?? loan.status;
  const subject = cleanSubject(`[ועד הבית] ${headline}: ${label} — דירה ${loan.apartment}`);
  // NEVER include live Nuki PINs in committee alert emails
  const html = wrapHtml(
    headline,
    `<p><strong>${escapeHtml(label)}</strong> — דירה ${escapeHtml(loan.apartment)} (${escapeHtml(loan.resident_name)})</p>
     <ul style="padding-right:20px;">
       <li><strong>מזהה:</strong> <span dir="ltr">${escapeHtml(loan.loan_id)}</span></li>
       <li><strong>טווח:</strong> <span dir="ltr">${escapeHtml(loan.pickup_date)} ${escapeHtml(loan.pickup_time)} → ${escapeHtml(loan.return_date)} ${escapeHtml(loan.return_time)}</span></li>
       <li><strong>סטטוס:</strong> ${escapeHtml(statusHe)}</li>
       ${loan.notes ? `<li><strong>הערת דייר:</strong> ${escapeHtml(loan.notes)}</li>` : ''}
     </ul>
     ${extraLine ? `<p>${escapeHtml(extraLine)}</p>` : ''}
     <p><a href="${escapeHtml(cfg.NEXT_PUBLIC_APP_URL)}/admin?tab=resources" style="color:#1E4D3B;font-weight:700;">לניהול בלוח הוועד ←</a></p>`,
    settings.building_name
  );
  const text = `${headline}: ${label} (דירה ${loan.apartment}, ${loan.resident_name})\nסטטוס: ${statusHe}\nטווח: ${loan.pickup_date} ${loan.pickup_time} -> ${loan.return_date} ${loan.return_time}\n${extraLine}\n${cfg.NEXT_PUBLIC_APP_URL}/admin?tab=resources`;

  let sentAny = false;
  for (const admin of activeAdmins) {
    const res = await sendEmail({ to: admin.email, subject, text, html });
    if (res.sent) sentAny = true;
  }
  return sentAny;
}

export async function sendResourceLoanNukiIssuedEmail(
  resident: Resident,
  loan: ResourceLoan,
  which: 'pickup' | 'return',
  code: string,
  settings: BuildingSettings
): Promise<boolean> {
  if (!resident.email) return false;
  const label = describeLoanHe(loan);
  const phaseLabel =
    which === 'pickup'
      ? loan.resource_type === 'fridge'
        ? 'הכנסה למקרר'
        : 'איסוף הכיסאות'
      : loan.resource_type === 'fridge'
        ? 'פינוי המקרר'
        : 'החזרת הכיסאות';
  const whenDate = which === 'pickup' ? loan.pickup_date : loan.return_date;
  const whenTime = which === 'pickup' ? loan.pickup_time : loan.return_time;
  const subject = cleanSubject(`קוד כניסה ל${phaseLabel} (${whenDate} ${whenTime}) — ${settings.building_name}`);
  const html = wrapHtml(
    `קוד Nuki ל${phaseLabel}`,
    `<p>שלום ${escapeHtml(resident.full_name)},</p>
     <p>קוד הכניסה הזמני שלך עבור <strong>${escapeHtml(label)}</strong> (<span dir="ltr">${escapeHtml(whenDate)} ${escapeHtml(whenTime)}</span>, חלון ${settings.resource_nuki_window_minutes} דק׳):</p>
     <div dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.25em;background:#EAF4EE;padding:16px 20px;border-radius:10px;text-align:center;color:#1E4D3B;margin:16px 0;">${escapeHtml(code)}</div>`,
    settings.building_name
  );
  const text = `שלום ${resident.full_name},\nקוד הכניסה הזמני ל${phaseLabel} (${whenDate} ${whenTime}): ${code}`;
  try {
    const res = await sendEmail({ to: resident.email, subject, text, html });
    return res.sent;
  } catch {
    return false;
  }
}

export async function sendResourceLoanPinRevokedDueToBookingEmail(
  resident: Resident | null,
  admins: Resident[],
  loan: ResourceLoan,
  collidingWindows: Array<'pickup' | 'return'>,
  bookingDate: string,
  bookingRange: string,
  settings: BuildingSettings
): Promise<void> {
  const label = describeLoanHe(loan);
  const winHe = collidingWindows
    .map((w) => (w === 'pickup' ? 'איסוף/הכנסה' : 'החזרה/פינוי'))
    .join(' ו-');
  const reason = `הוזמן אירוע פרטי במועדון הדיירים (${bookingDate} ${bookingRange}), ולכן קוד הגישה הזמני ל${winHe} בוטל למניעת כניסה בזמן האירוע. אנא תאמו מועד חלופי מול ועד הבית.`;

  if (resident?.email) {
    const subject = cleanSubject(`עדכון גישה ל${label} — אירוע במועדון הדיירים (${bookingDate})`);
    const html = wrapHtml(
      'קוד הגישה הזמני עודכן',
      `<p>שלום ${escapeHtml(resident.full_name)},</p><p>${escapeHtml(reason)}</p>`,
      settings.building_name
    );
    await sendEmail({
      to: resident.email,
      subject,
      text: `שלום ${resident.full_name},\n${reason}`,
      html,
    });
  }

  await sendResourceLoanCommitteeNotification(
    admins,
    'בוטל קוד גישה לציוד עקב הזמנת מועדון',
    loan,
    reason,
    settings
  );
}

export async function sendResourceLoanOverdueEmail(
  resident: Resident | null,
  admins: Resident[],
  loan: ResourceLoan,
  settings: BuildingSettings
): Promise<boolean> {
  const cfg = getConfig();
  const label = describeLoanHe(loan);
  const subject = cleanSubject(`תזכורת החזרה/פינוי באיחור: ${label} (דירה ${loan.apartment})`);
  const msg =
    loan.resource_type === 'chairs'
      ? `חלף מועד החזרת ${loan.quantity} הכיסאות (${loan.return_date} ${loan.return_time}). יש להחזירם למועדון ולסמן "הוחזר" בפורטל כדי לשחררם לשאר הדיירים.`
      : `חלף מועד פינוי המקרר (${loan.return_date} ${loan.return_time}). יש לפנות את הפריטים מהמקרר המשותף ולסמן "פונה" בפורטל.`;

  let sentAny = false;
  if (resident?.email) {
    try {
      const html = wrapHtml(
        'תזכורת: מועד ההחזרה חלף',
        `<p>שלום ${escapeHtml(resident.full_name)},</p><p>${escapeHtml(msg)}</p>
         <p><a href="${escapeHtml(cfg.NEXT_PUBLIC_APP_URL)}/resources" style="color:#1E4D3B;font-weight:700;">לסימון החזרה/פינוי ←</a></p>`,
        settings.building_name
      );
      const res = await sendEmail({ to: resident.email, subject, text: msg, html });
      if (res.sent) sentAny = true;
    } catch {
      // continue to notify committee
    }
  }
  try {
    const adminSent = await sendResourceLoanCommitteeNotification(
      admins,
      'איחור בהחזרת ציוד / פינוי מקרר',
      loan,
      msg,
      settings
    );
    if (adminSent) sentAny = true;
  } catch {
    // ignore
  }
  return sentAny;
}
