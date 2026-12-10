import { describe, it, expect } from 'vitest';
import { MemoryRateLimitStore, consume, withDistributedLock } from '@/lib/security/rate-limit';
import { detectImageMime, isAllowedImageMime, isPdfBuffer } from '@/lib/security/file-types';
import { escapeHtml } from '@/lib/notifications/router';

describe('Rate-limit store', () => {
  it('counts within a fixed window and resets afterwards', async () => {
    let now = 1_000_000;
    const store = new MemoryRateLimitStore(() => now);
    const rule = { limit: 2, windowMs: 60_000 };
    expect((await consume('k', rule, store)).allowed).toBe(true);
    expect((await consume('k', rule, store)).allowed).toBe(true);
    const third = await consume('k', rule, store);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBe(60);
    now += 60_001;
    expect((await consume('k', rule, store)).allowed).toBe(true);
  });

  it('setIfAbsent is exclusive until expiry', async () => {
    let now = 0;
    const store = new MemoryRateLimitStore(() => now);
    expect(await store.setIfAbsent('x', 'a', 1000)).toBe(true);
    expect(await store.setIfAbsent('x', 'b', 1000)).toBe(false);
    now += 1001;
    expect(await store.setIfAbsent('x', 'b', 1000)).toBe(true);
  });

  it('stays bounded under a flood of unique keys', async () => {
    const store = new MemoryRateLimitStore();
    for (let i = 0; i < 12_000; i++) await store.hit(`flood:${i}`, 60_000);
    expect(store.size).toBeLessThanOrEqual(10_000);
  });

  it('distributed lock serialises critical sections', async () => {
    const store = new MemoryRateLimitStore();
    let inside = 0;
    let maxInside = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        withDistributedLock(
          'test',
          async () => {
            inside++;
            maxInside = Math.max(maxInside, inside);
            await new Promise((r) => setTimeout(r, 10));
            inside--;
          },
          { store }
        )
      )
    );
    expect(maxInside).toBe(1);
  });
});

describe('Upload content sniffing (SEC-04/SEC-18)', () => {
  it('detects real JPEG/PNG/WebP and rejects SVG/HTML regardless of declared type', () => {
    expect(detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(detectImageMime(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(detectImageMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeNull();
    expect(detectImageMime(Buffer.from('<html><script>x</script></html>'))).toBeNull();
    expect(isAllowedImageMime('image/svg+xml')).toBe(false);
  });

  it('requires the %PDF- magic header for rules PDFs', () => {
    expect(isPdfBuffer(Buffer.from('%PDF-1.4\n...'))).toBe(true);
    expect(isPdfBuffer(Buffer.from('<html>not a pdf</html>'))).toBe(false);
  });
});

describe('Email HTML escaping (SEC-16)', () => {
  it('neutralises markup in names, notes and settings', () => {
    expect(escapeHtml('<img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)&gt;');
    expect(escapeHtml(`"דנה" & 'שות'`)).toBe('&quot;דנה&quot; &amp; &#39;שות&#39;');
  });
});
