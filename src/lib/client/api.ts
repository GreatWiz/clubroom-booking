'use client';

import {
  buildStaticBookingIcs,
  getStaticPhotoDataUrl,
  getStaticRulesPdfUrl,
  handleStaticDemoApi,
} from '@/lib/client/static-demo';

export const IS_STATIC_DEMO = process.env.NEXT_PUBLIC_STATIC_DEMO === 'true';
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

export function assetUrl(path: string): string {
  if (!path.startsWith('/')) return path;
  return `${BASE_PATH}${path}`;
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  if (IS_STATIC_DEMO) {
    return handleStaticDemoApi(path, init);
  }
  return fetch(`${BASE_PATH}${path}`, init);
}

export function resolvePhotoSrc(photoId: string, cacheBust?: number): string {
  if (IS_STATIC_DEMO) {
    return getStaticPhotoDataUrl(photoId) || '';
  }
  const qs = cacheBust ? `?v=${cacheBust}` : '';
  return `${BASE_PATH}/api/photos/${photoId}${qs}`;
}

export function resolveRulesPdfUrl(cacheBust?: number): string {
  if (IS_STATIC_DEMO) {
    return getStaticRulesPdfUrl(BASE_PATH);
  }
  const qs = cacheBust ? `?v=${cacheBust}` : '';
  return `${BASE_PATH}/api/rules-pdf${qs}`;
}

export function triggerIcsDownload(bookingId: string, date: string): void {
  if (IS_STATIC_DEMO) {
    const ics = buildStaticBookingIcs(bookingId);
    if (!ics) return;
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clubroom-${date}.ics`;
    a.click();
    URL.revokeObjectURL(url);
    return;
  }
  window.location.href = `${BASE_PATH}/api/bookings/${bookingId}/ics`;
}
