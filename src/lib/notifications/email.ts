import nodemailer from 'nodemailer';
import { getConfig } from '@/lib/config';

export interface EmailAttachment {
  filename: string;
  content: string;
  contentType: string;
}

export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: EmailAttachment[];
}

export interface EmailSendResult {
  sent: boolean;
  provider: string;
  messageId?: string;
  error?: string;
}

export async function sendEmail(payload: EmailPayload): Promise<EmailSendResult> {
  const cfg = getConfig();

  if (cfg.EMAIL_PROVIDER === 'console') {
    // Outside the sandbox demo, never write sign-in codes or door PINs to logs.
    const redact = (v: string) => (cfg.DEMO_MODE ? v : v.replace(/\b\d{6}\b/g, '••••••'));
    console.log(
      `\n[EMAIL:CONSOLE] To: ${payload.to}\nSubject: ${redact(payload.subject)}\n${redact(payload.text)}\n`
    );
    return { sent: true, provider: 'console', messageId: `console-${Date.now()}` };
  }

  if (cfg.EMAIL_PROVIDER === 'resend') {
    if (!cfg.RESEND_API_KEY) {
      return { sent: false, provider: 'resend', error: 'RESEND_API_KEY not configured' };
    }
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: cfg.EMAIL_FROM,
          to: [payload.to],
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
          attachments: payload.attachments?.map((a) => ({
            filename: a.filename,
            content: Buffer.from(a.content, 'utf8').toString('base64'),
          })),
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { sent: false, provider: 'resend', error: `HTTP ${res.status}: ${body}` };
      }
      const data = (await res.json()) as { id?: string };
      return { sent: true, provider: 'resend', messageId: data.id };
    } catch (err) {
      return { sent: false, provider: 'resend', error: String(err) };
    }
  }

  // SMTP (e.g., Gmail App Password)
  try {
    const transporter = nodemailer.createTransport({
      host: cfg.SMTP_HOST,
      port: cfg.SMTP_PORT,
      secure: cfg.SMTP_SECURE,
      auth:
        cfg.SMTP_USER && cfg.SMTP_PASS
          ? { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS }
          : undefined,
    });
    const info = await transporter.sendMail({
      from: cfg.EMAIL_FROM,
      to: payload.to,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      attachments: payload.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
      })),
    });
    return { sent: true, provider: 'smtp', messageId: info.messageId };
  } catch (err) {
    return { sent: false, provider: 'smtp', error: String(err) };
  }
}
