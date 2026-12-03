import type { Metadata, Viewport } from 'next';
import { Heebo, DM_Mono } from 'next/font/google';
import './globals.css';
import { AppShell } from '@/components/AppShell';
import { TextsProvider } from '@/components/TextsContext';

const heebo = Heebo({
  subsets: ['hebrew', 'latin'],
  variable: '--font-heebo',
  weight: ['400', '500', '600', '700'],
});

const dmMono = DM_Mono({
  subsets: ['latin'],
  variable: '--font-dm-mono',
  weight: ['400', '500'],
});

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const metadata: Metadata = {
  title: 'מועדון הדיירים — הזמנת חדר',
  description:
    'הזמנת מועדון הדיירים לשימוש פרטי, קבלת מפתח זמני למנעול Nuki ואשף צילומי כניסה ויציאה.',
  manifest: `${basePath}/manifest.webmanifest`,
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'מועדון דיירים',
  },
  icons: {
    icon: `${basePath}/icons/icon-192.png`,
    apple: `${basePath}/icons/apple-touch-icon.png`,
  },
};

export const viewport: Viewport = {
  themeColor: '#1E4D3B',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="he" dir="rtl" className={`${heebo.variable} ${dmMono.variable}`}>
      <body>
        <TextsProvider>
          <AppShell>{children}</AppShell>
        </TextsProvider>
      </body>
    </html>
  );
}
