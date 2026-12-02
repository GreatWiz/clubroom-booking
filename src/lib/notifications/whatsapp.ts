import { getConfig } from '@/lib/config';

export interface WhatsAppMessagePayload {
  toPhoneE164: string;
  text: string;
  eventType:
    | 'otp'
    | 'booking_confirmed'
    | 'access_key'
    | 'post_booking_reminder'
    | 'booking_cancelled';
}

export interface WhatsAppSendResult {
  sent: boolean;
  provider: string;
  skipped?: boolean;
  error?: string;
}

/**
 * Pluggable WhatsApp adapter.
 * Defaults to "disabled" for v1 (email-first).
 * Ready for later expansion via:
 * - "webhook": POST JSON to your own self-hosted WhatsApp bridge / dedicated phone gateway
 * - "meta_cloud": Official Meta WhatsApp Business Cloud API
 */
export async function sendWhatsAppMessage(
  payload: WhatsAppMessagePayload
): Promise<WhatsAppSendResult> {
  const cfg = getConfig();
  if (cfg.WHATSAPP_PROVIDER === 'disabled' || !payload.toPhoneE164) {
    return { sent: false, provider: 'disabled', skipped: true };
  }

  if (cfg.WHATSAPP_PROVIDER === 'webhook') {
    if (!cfg.WHATSAPP_WEBHOOK_URL) {
      return { sent: false, provider: 'webhook', error: 'WHATSAPP_WEBHOOK_URL not configured' };
    }
    try {
      const res = await fetch(cfg.WHATSAPP_WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.WHATSAPP_WEBHOOK_TOKEN
            ? { Authorization: `Bearer ${cfg.WHATSAPP_WEBHOOK_TOKEN}` }
            : {}),
        },
        body: JSON.stringify({
          to: payload.toPhoneE164,
          text: payload.text,
          type: payload.eventType,
        }),
      });
      if (!res.ok) {
        return { sent: false, provider: 'webhook', error: `HTTP ${res.status}` };
      }
      return { sent: true, provider: 'webhook' };
    } catch (err) {
      return { sent: false, provider: 'webhook', error: String(err) };
    }
  }

  // Meta WhatsApp Business Cloud API
  if (!cfg.META_WHATSAPP_TOKEN || !cfg.META_WHATSAPP_PHONE_NUMBER_ID) {
    return { sent: false, provider: 'meta_cloud', error: 'Meta WhatsApp credentials missing' };
  }

  try {
    const cleanPhone = payload.toPhoneE164.replace(/[^\d]/g, '');
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${cfg.META_WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.META_WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'text',
          text: { body: payload.text },
        }),
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { sent: false, provider: 'meta_cloud', error: `HTTP ${res.status}: ${errText}` };
    }
    return { sent: true, provider: 'meta_cloud' };
  } catch (err) {
    return { sent: false, provider: 'meta_cloud', error: String(err) };
  }
}

export function buildWaMeShareUrl(phoneE164: string, message: string): string {
  const digits = phoneE164.replace(/[^\d]/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
