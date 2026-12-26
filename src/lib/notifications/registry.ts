import { getConfig } from '@/lib/config';
import { sendEmail } from '@/lib/notifications/email';
import { escapeHtml, sendAdminAlertNotification } from '@/lib/notifications/router';
import { OCCUPANCY_ROLE_HE, OWNER_APPROVAL_HE, REQUEST_TYPE_HE } from '@/lib/i18n/he';
import type {
  AccessCredential,
  BuildingSettings,
  RegistrationRequest,
  Resident,
} from '@/lib/types';

function wrapPortalHtml(rawTitle: string, bodyHtml: string, rawBuildingName: string): string {
  const title = escapeHtml(rawTitle);
  const buildingName = escapeHtml(rawBuildingName);
  return `<!doctype html>
<html lang="he" dir="rtl">
  <body dir="rtl" style="margin:0;padding:24px;background:#F7F5F0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#1C211E;text-align:right;">
    <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border-radius:14px;padding:28px;border:1px solid #E5E1D8;">
      <div style="font-size:12px;color:#1E4D3B;font-weight:700;margin-bottom:8px;">${buildingName} · פורטל הבניין</div>
      <h1 style="margin:0 0 16px;font-size:21px;line-height:1.35;color:#1C211E;">${title}</h1>
      <div style="font-size:15px;line-height:1.65;color:#3A423D;">${bodyHtml}</div>
      <hr style="border:none;border-top:1px solid #ECE8DF;margin:24px 0 14px;" />
      <p style="margin:0;font-size:12px;color:#727A74;">הודעה אוטומטית מפורטל ${buildingName}.</p>
    </div>
  </body>
</html>`;
}

export async function sendRegistrationOtpEmail(
  email: string,
  code: string,
  settings: BuildingSettings
): Promise<void> {
  const subject = `קוד אימות להרשמה לפורטל ${settings.building_name}: ${code}`;
  const text = `קוד האימות שלך להרשמה לפורטל ${settings.building_name} הוא: ${code}\nהקוד תקף ל-10 דקות.`;
  const html = wrapPortalHtml(
    'קוד אימות להרשמה לבניין',
    `<p>הזינו את קוד 6 הספרות הבא כדי להשלים את טופס ההרשמה:</p>
     <div dir="ltr" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.25em;background:#F3F0E8;padding:16px 20px;border-radius:10px;text-align:center;color:#1E4D3B;margin:16px 0;">${code}</div>
     <p style="font-size:13px;color:#6E756F;">הקוד תקף ל-10 דקות.</p>`,
    settings.building_name
  );
  await sendEmail({ to: email, subject, text, html });
}

export async function sendOwnerEndorsementRequestEmail(
  owner: Resident,
  request: RegistrationRequest,
  settings: BuildingSettings
): Promise<void> {
  const appUrl = getConfig().NEXT_PUBLIC_APP_URL;
  const apartmentUrl = `${appUrl}/apartment`;
  const subject = `בקשת רישום שוכר לדירה ${request.apartment} ממתינה לאימותך`;
  const text = `שלום ${owner.full_name},\n\n${request.applicant_name} ביקש/ה להירשם כשוכר/ת בדירה ${request.apartment} (${request.lease_start || '?'} – ${request.lease_end || '?'}).\nלאימות היכרות השוכר (האישור הסופי והפעלת הגישות מתבצעים ע״י ועד הבית בלבד) היכנסו אל: ${apartmentUrl}`;
  const html = wrapPortalHtml(
    `אימות היכרות שוכר לדירה ${request.apartment}`,
    `<p>שלום ${escapeHtml(owner.full_name)},</p>
     <p><strong>${escapeHtml(request.applicant_name)}</strong> ביקש/ה להירשם כשוכר/ת בדירה <strong>${escapeHtml(request.apartment)}</strong>.</p>
     ${request.lease_start || request.lease_end ? `<p>תקופת שכירות: <span dir="ltr">${escapeHtml(request.lease_start)} – ${escapeHtml(request.lease_end)}</span></p>` : ''}
     <p style="font-size:13.5px;color:#5D6660;">פעולה זו משמשת לאימות היכרות בלבד — האישור הסופי והפעלת הגישות מתבצעים ע״י ועד הבית בלבד.</p>
     <p><a href="${apartmentUrl}" style="display:inline-block;background:#1E4D3B;color:#FFFFFF;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;">צפייה ואימות בדירה שלי</a></p>`,
    settings.building_name
  );
  await sendEmail({ to: owner.email, subject, text, html });
}

export async function sendRequestDecisionEmail(
  request: RegistrationRequest,
  decision: 'approved' | 'rejected',
  settings: BuildingSettings,
  note?: string
): Promise<void> {
  if (!request.applicant_email) return;
  const appUrl = getConfig().NEXT_PUBLIC_APP_URL;
  const isApproved = decision === 'approved';

  // Dedicated move-out email: never tell an offboarded resident that Club Room access is active
  if (request.request_type === 'move_out') {
    const subject = isApproved
      ? `עדכון סיום שכירות / ניתוק גישות בפורטל ${settings.building_name} (דירה ${request.apartment})`
      : `עדכון לגבי דיווח סיום השכירות בפורטל ${settings.building_name} (דירה ${request.apartment})`;
    const text = isApproved
      ? `שלום ${request.applicant_name},\n\nועד הבית אישר את דיווח סיום השכירות / מעבר הדירה עבור דירה ${request.apartment}. גישתך לפורטל ולמועדון הדיירים הוסרה, והרשאות האינטרקום ו-PalGate הועברו להסרה.${note ? `\nהערה: ${note}` : ''}`
      : `שלום ${request.applicant_name},\n\nדיווח סיום השכירות עבור דירה ${request.apartment} לא אושר ע״י ועד הבית וגישתך נשארה ללא שינוי.${note ? `\nהערה: ${note}` : ''}`;
    const html = wrapPortalHtml(
      isApproved ? 'הושלם ניתוק גישות הבניין' : 'דיווח המעבר לא אושר',
      `<p>שלום ${escapeHtml(request.applicant_name)},</p>
       <p>${
         isApproved
           ? `ועד הבית אישר את דיווח סיום השכירות / מעבר הדירה לדירה <strong>${escapeHtml(request.apartment)}</strong>. גישתך לפורטל ולמועדון הדיירים נסגרה, הזמנות עתידיות בוטלו, והרשאות האינטרקום ושערי PalGate הועברו להסרה.`
           : `דיווח סיום השכירות לדירה <strong>${escapeHtml(request.apartment)}</strong> לא אושר ע״י ועד הבית וחשבונך נותר פעיל.`
       }</p>
       ${note ? `<p><strong>הערת הוועד:</strong> ${escapeHtml(note)}</p>` : ''}`,
      settings.building_name
    );
    await sendEmail({ to: request.applicant_email, subject, text, html });
    return;
  }

  const isRemovalOnly =
    request.request_type === 'access_change' &&
    Boolean(request.replaces_credential_ids) &&
    !request.requested_intercom_json &&
    !request.requested_parking_json;

  const subject = isApproved
    ? `בקשתך בפורטל ${settings.building_name} אושרה (דירה ${request.apartment})`
    : `עדכון לגבי בקשתך בפורטל ${settings.building_name} (דירה ${request.apartment})`;
  const text = isApproved
    ? isRemovalOnly
      ? `שלום ${request.applicant_name},\n\nבקשת ההסרה שלך לדירה ${request.apartment} אושרה ע״י ועד הבית והועברה לתור ההסרה מהמערכות.${note ? `\nהערה: ${note}` : ''}`
      : `שלום ${request.applicant_name},\n\nבקשתך (${REQUEST_TYPE_HE[request.request_type]}) לדירה ${request.apartment} אושרה ע״י ועד הבית.\nניתן להתחבר לפורטל: ${appUrl}/login${note ? `\nהערה: ${note}` : ''}`
    : `שלום ${request.applicant_name},\n\nבקשתך (${REQUEST_TYPE_HE[request.request_type]}) לדירה ${request.apartment} לא אושרה.${note ? `\nסיבה: ${note}` : ''}`;

  const approvedBody = isRemovalOnly
    ? `<p>בקשת ההסרה הועברה לתור ההסרה מהאינטרקום / שערי PalGate. תקבלו עדכון ברגע שההסרה תושלם.</p>`
    : `<p>${
        request.request_type === 'access_change'
          ? 'עדכוני האינטרקום / PalGate שאושרו הועברו לתור הביצוע.'
          : 'גישת מועדון הדיירים (במידה והתבקשה) פעילה כעת, ועדכוני האינטרקום/PalGate הועברו לתור הביצוע.'
      }</p><p><a href="${appUrl}/login" style="display:inline-block;background:#1E4D3B;color:#FFFFFF;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;">כניסה לפורטל הבניין</a></p>`;

  const html = wrapPortalHtml(
    isApproved ? 'בקשתך אושרה!' : 'הבקשה לא אושרה',
    `<p>שלום ${escapeHtml(request.applicant_name)},</p>
     <p>בקשתך (<strong>${escapeHtml(REQUEST_TYPE_HE[request.request_type])}</strong>, ${escapeHtml(OCCUPANCY_ROLE_HE[request.claimed_role])}) לדירה <strong>${escapeHtml(request.apartment)}</strong> ${isApproved ? 'אושרה ע״י ועד הבית.' : 'נדחתה ע״י ועד הבית.'}</p>
     ${isApproved ? approvedBody : ''}
     ${note ? `<p><strong>הערת הוועד:</strong> ${escapeHtml(note)}</p>` : ''}`,
    settings.building_name
  );
  await sendEmail({ to: request.applicant_email, subject, text, html });
}

export async function sendCredentialUpdatedEmail(
  resident: Resident | null,
  cred: AccessCredential,
  gateName: string,
  settings: BuildingSettings
): Promise<void> {
  if (!resident?.email) return;
  const activated = cred.status === 'active';
  const subject = activated
    ? `גישת ${gateName} הופעלה (דירה ${cred.apartment})`
    : `גישת ${gateName} הוסרה (דירה ${cred.apartment})`;
  const text = `שלום ${resident.full_name},\n\nהמספר ${cred.value} ${activated ? 'הופעל בהצלחה' : 'הוסר'} במערכת ${gateName} עבור דירה ${cred.apartment}.`;
  const html = wrapPortalHtml(
    activated ? `גישת ${gateName} הופעלה` : `גישת ${gateName} הוסרה`,
    `<p>שלום ${escapeHtml(resident.full_name)},</p>
     <p>העדכון עבור <strong dir="ltr">${escapeHtml(cred.value)}</strong> במערכת <strong>${escapeHtml(gateName)}</strong> (דירה ${escapeHtml(cred.apartment)}) בוצע בהצלחה.</p>`,
    settings.building_name
  );
  await sendEmail({ to: resident.email, subject, text, html });
}

export async function sendLeaseExpiryWarningEmail(
  tenant: Resident,
  owners: Resident[],
  settings: BuildingSettings
): Promise<boolean> {
  const appUrl = getConfig().NEXT_PUBLIC_APP_URL;
  const recipients = [tenant, ...owners].filter((r) => r.email && r.status === 'active');
  if (recipients.length === 0) return false;
  const subject = `תזכורת: חוזה השכירות בדירה ${tenant.apartment} מסתיים בתאריך ${tenant.lease_end_date}`;
  const text = `חוזה השכירות של ${tenant.full_name} בדירה ${tenant.apartment} מסתיים בתאריך ${tenant.lease_end_date}.\nלהארכת חוזה או דיווח סיום שכירות היכנסו אל: ${appUrl}/apartment`;
  const html = wrapPortalHtml(
    `תזכורת תוקף שכירות — דירה ${tenant.apartment}`,
    `<p>חוזה השכירות הרשום עבור <strong>${escapeHtml(tenant.full_name)}</strong> בדירה <strong>${escapeHtml(tenant.apartment)}</strong> עומד להסתיים בתאריך <strong dir="ltr">${escapeHtml(tenant.lease_end_date)}</strong>.</p>
     <p>במידה והחוזה הוארך או שהדייר עוזב, אנא עדכנו בפורטל כדי לשמור על גישה מעודכנת למועדון, לאינטרקום ולשערי PalGate.</p>
     <p><a href="${appUrl}/apartment" style="display:inline-block;background:#1E4D3B;color:#FFFFFF;text-decoration:none;padding:11px 18px;border-radius:9px;font-weight:600;">עדכון פרטי הדירה</a></p>`,
    settings.building_name
  );
  const results = await Promise.all(
    recipients.map((r) => sendEmail({ to: r.email, subject, text, html }))
  );
  return results.some((r) => r.sent);
}

export async function notifyAdminsNewRegistryRequest(
  admins: Resident[],
  request: RegistrationRequest,
  settings: BuildingSettings
): Promise<void> {
  await sendAdminAlertNotification(
    admins,
    `בקשה חדשה בדירה ${request.apartment}: ${REQUEST_TYPE_HE[request.request_type]}`,
    `מבקש/ת: ${request.applicant_name} (${request.applicant_email}, ${request.applicant_phone})\nתפקיד: ${OCCUPANCY_ROLE_HE[request.claimed_role]}\nאימות בעל דירה: ${OWNER_APPROVAL_HE[request.owner_approval_status]}\nלטיפול במסך הוועד: ${getConfig().NEXT_PUBLIC_APP_URL}/admin?tab=requests`,
    settings
  );
}
