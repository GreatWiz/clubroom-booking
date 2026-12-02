import { z } from 'zod';

const envSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),
  AUTH_SECRET: z
    .string()
    .min(16)
    .default('dev-only-secret-replace-with-32-plus-char-random-string'),
  CRON_SECRET: z.string().default('dev-cron-secret-replace-in-production'),
  DEMO_MODE: z
    .string()
    .optional()
    .transform((v) => {
      if (v === 'false') return false;
      if (v === 'true') return true;
      // Default to demo mode when Google credentials aren't configured yet
      return !process.env.GOOGLE_SPREADSHEET_ID;
    }),
  GOOGLE_SERVICE_ACCOUNT_EMAIL: z.string().optional().default(''),
  GOOGLE_PRIVATE_KEY: z.string().optional().default(''),
  GOOGLE_SPREADSHEET_ID: z.string().optional().default(''),
  GOOGLE_DRIVE_PHOTOS_FOLDER_ID: z.string().optional().default(''),
  NUKI_API_TOKEN: z.string().optional().default(''),
  NUKI_SMARTLOCK_ID: z.string().optional().default(''),
  EMAIL_PROVIDER: z.enum(['console', 'resend', 'smtp']).default('console'),
  EMAIL_FROM: z.string().default('Club Room <clubroom@localhost>'),
  RESEND_API_KEY: z.string().optional().default(''),
  SMTP_HOST: z.string().optional().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().default(465),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  WHATSAPP_PROVIDER: z.enum(['disabled', 'meta_cloud', 'webhook']).default('disabled'),
  WHATSAPP_WEBHOOK_URL: z.string().optional().default(''),
  WHATSAPP_WEBHOOK_TOKEN: z.string().optional().default(''),
  META_WHATSAPP_TOKEN: z.string().optional().default(''),
  META_WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),
});

export type AppConfig = z.infer<typeof envSchema>;

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;
  cachedConfig = envSchema.parse(process.env);
  return cachedConfig;
}

export function resetConfigCache(): void {
  cachedConfig = null;
}
