import crypto from 'crypto';
import { getConfig } from '@/lib/config';

/**
 * Small key/value + counter store used for abuse protection:
 * OTP cooldowns, brute-force counters, single-use challenge markers and the booking lock.
 *
 * - Production (Vercel, many instances): Upstash Redis over its REST API (free tier) so that
 *   limits are shared between serverless instances and survive cold starts.
 * - Development / single-server: in-memory implementation with TTLs and a hard size cap.
 *
 * Security review: SEC-03, SEC-05, SEC-10, SEC-12, SEC-15.
 */
export interface RateLimitStore {
  readonly kind: 'memory' | 'upstash';
  /** Increments a fixed-window counter. Returns the count after increment and ms until the window resets. */
  hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
  /** Returns the current counter value without incrementing (0 when absent). */
  peek(key: string): Promise<{ count: number; resetMs: number }>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlMs: number): Promise<void>;
  /** Sets the key only when absent. Returns true when this call created it. */
  setIfAbsent(key: string, value: string, ttlMs: number): Promise<boolean>;
  del(key: string): Promise<void>;
  /** Deletes the key only when it still holds `value` (safe lock release). */
  delIfEquals(key: string, value: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

const MEMORY_MAX_KEYS = 10_000;

export class MemoryRateLimitStore implements RateLimitStore {
  readonly kind = 'memory' as const;
  private entries = new Map<string, MemoryEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.entries.size;
  }

  private live(key: string): MemoryEntry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  private write(key: string, value: string, ttlMs: number): void {
    if (!this.entries.has(key) && this.entries.size >= MEMORY_MAX_KEYS) this.prune();
    this.entries.set(key, { value, expiresAt: this.now() + Math.max(1, ttlMs) });
  }

  private prune(): void {
    const now = this.now();
    for (const [k, e] of this.entries) {
      if (e.expiresAt <= now) this.entries.delete(k);
    }
    // Still full: drop the oldest-inserted entries (Map preserves insertion order).
    const overflow = this.entries.size - Math.floor(MEMORY_MAX_KEYS * 0.9);
    if (overflow > 0) {
      let removed = 0;
      for (const k of this.entries.keys()) {
        this.entries.delete(k);
        if (++removed >= overflow) break;
      }
    }
  }

  async hit(key: string, windowMs: number) {
    const entry = this.live(key);
    if (!entry) {
      this.write(key, '1', windowMs);
      return { count: 1, resetMs: windowMs };
    }
    const count = Number(entry.value) + 1;
    entry.value = String(count);
    return { count, resetMs: entry.expiresAt - this.now() };
  }

  async peek(key: string) {
    const entry = this.live(key);
    if (!entry) return { count: 0, resetMs: 0 };
    return { count: Number(entry.value) || 0, resetMs: entry.expiresAt - this.now() };
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlMs: number) {
    this.write(key, value, ttlMs);
  }

  async setIfAbsent(key: string, value: string, ttlMs: number) {
    if (this.live(key)) return false;
    this.write(key, value, ttlMs);
    return true;
  }

  async del(key: string) {
    this.entries.delete(key);
  }

  async delIfEquals(key: string, value: string) {
    if (this.live(key)?.value === value) this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

// ---------------------------------------------------------------------------
// Upstash Redis (REST) store — no SDK dependency, works on Vercel serverless & edge.
// ---------------------------------------------------------------------------

type UpstashResult = { result?: unknown; error?: string };

const RELEASE_IF_EQUALS_LUA =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";

export class UpstashRateLimitStore implements RateLimitStore {
  readonly kind = 'upstash' as const;

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly prefix = 'clubroom:'
  ) {}

  private k(key: string): string {
    return `${this.prefix}${key}`;
  }

  private async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    const res = await fetch(`${this.url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands.map((c) => c.map(String))),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
    const data = (await res.json()) as UpstashResult[];
    return data.map((d) => {
      if (d.error) throw new Error(`Upstash error: ${d.error}`);
      return d.result;
    });
  }

  async hit(key: string, windowMs: number) {
    const k = this.k(key);
    const [, count, pttl] = await this.pipeline([
      ['SET', k, 0, 'PX', windowMs, 'NX'],
      ['INCR', k],
      ['PTTL', k],
    ]);
    const ttl = Number(pttl);
    return { count: Number(count), resetMs: ttl > 0 ? ttl : windowMs };
  }

  async peek(key: string) {
    const k = this.k(key);
    const [value, pttl] = await this.pipeline([
      ['GET', k],
      ['PTTL', k],
    ]);
    const ttl = Number(pttl);
    return { count: Number(value ?? 0) || 0, resetMs: ttl > 0 ? ttl : 0 };
  }

  async get(key: string) {
    const [value] = await this.pipeline([['GET', this.k(key)]]);
    return value === null || value === undefined ? null : String(value);
  }

  async set(key: string, value: string, ttlMs: number) {
    await this.pipeline([['SET', this.k(key), value, 'PX', Math.max(1, ttlMs)]]);
  }

  async setIfAbsent(key: string, value: string, ttlMs: number) {
    const [res] = await this.pipeline([['SET', this.k(key), value, 'PX', Math.max(1, ttlMs), 'NX']]);
    return res === 'OK';
  }

  async del(key: string) {
    await this.pipeline([['DEL', this.k(key)]]);
  }

  async delIfEquals(key: string, value: string) {
    await this.pipeline([['EVAL', RELEASE_IF_EQUALS_LUA, 1, this.k(key), value]]);
  }
}

/**
 * Wraps the remote store; on a network/provider failure falls back to the local memory store
 * so that a Redis outage degrades to per-instance limits instead of breaking login entirely.
 */
class ResilientStore implements RateLimitStore {
  readonly kind: 'upstash';
  constructor(
    private readonly primary: UpstashRateLimitStore,
    private readonly fallback: MemoryRateLimitStore
  ) {
    this.kind = primary.kind;
  }

  private async run<T>(op: (s: RateLimitStore) => Promise<T>): Promise<T> {
    try {
      return await op(this.primary);
    } catch (err) {
      console.error('[rate-limit] Upstash unavailable, using in-memory fallback:', String(err));
      return op(this.fallback);
    }
  }

  hit(key: string, windowMs: number) { return this.run((s) => s.hit(key, windowMs)); }
  peek(key: string) { return this.run((s) => s.peek(key)); }
  get(key: string) { return this.run((s) => s.get(key)); }
  set(key: string, value: string, ttlMs: number) { return this.run((s) => s.set(key, value, ttlMs)); }
  setIfAbsent(key: string, value: string, ttlMs: number) {
    return this.run((s) => s.setIfAbsent(key, value, ttlMs));
  }
  del(key: string) { return this.run((s) => s.del(key)); }
  delIfEquals(key: string, value: string) { return this.run((s) => s.delIfEquals(key, value)); }
}

let storeSingleton: RateLimitStore | null = null;

export function getRateLimitStore(): RateLimitStore {
  if (storeSingleton) return storeSingleton;
  const cfg = getConfig();
  const memory = new MemoryRateLimitStore();
  if (cfg.RATE_LIMIT_STORE !== 'memory' && cfg.UPSTASH_URL && cfg.UPSTASH_TOKEN) {
    storeSingleton = new ResilientStore(new UpstashRateLimitStore(cfg.UPSTASH_URL, cfg.UPSTASH_TOKEN), memory);
  } else {
    storeSingleton = memory;
  }
  return storeSingleton;
}

export function setRateLimitStoreForTests(store: RateLimitStore | null): void {
  storeSingleton = store;
}

// ---------------------------------------------------------------------------
// Limits & helpers
// ---------------------------------------------------------------------------

export interface LimitRule {
  limit: number;
  windowMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Central place for every abuse limit (documented in docs/SECURITY_REVIEW.md §6). */
export const LIMITS = {
  /** Login codes per typed email/phone (registered or not — identical behaviour prevents enumeration). */
  otpIdentifierCooldown: { limit: 1, windowMs: MINUTE },
  otpIdentifierHour: { limit: 5, windowMs: HOUR },
  otpIdentifierDay: { limit: 10, windowMs: DAY },
  /** Login codes per resident (email + phone combined). */
  otpResidentDay: { limit: 10, windowMs: DAY },
  /**
   * Login-code requests per client IP. Slightly higher than per-identifier limits because many
   * residents may share the building's Wi-Fi (one public IP).
   */
  otpIpHour: { limit: 20, windowMs: HOUR },
  otpIpDay: { limit: 50, windowMs: DAY },
  /** Guesses per challenge (one emailed code). */
  verifyPerChallenge: 5,
  /** Wrong codes per resident per hour before verification is locked. */
  verifyFailResidentHour: { limit: 10, windowMs: HOUR },
  verifyLockMs: 15 * MINUTE,
  /** Wrong / forged verifications per IP per hour. */
  verifyFailIpHour: { limit: 30, windowMs: HOUR },
  /** Photo uploads per resident. */
  photoUploadHour: { limit: 30, windowMs: HOUR },
  photoUploadDay: { limit: 120, windowMs: DAY },
  /** Booking churn per resident. */
  bookingCreateDay: { limit: 5, windowMs: DAY },
  bookingCancelDay: { limit: 10, windowMs: DAY },
  /** Resource loan (chairs / fridge) churn per apartment. */
  loanCreateAptDay: { limit: 4, windowMs: DAY },
  loanMutateAptDay: { limit: 8, windowMs: DAY },
  /** Anonymous rules-PDF downloads per IP. */
  rulesPdfIpMinute: { limit: 30, windowMs: MINUTE },
  /** PalGate Linked-Device admin preview & sync throttling (protects upstream session). */
  palgatePreviewMinute: { limit: 6, windowMs: MINUTE },
  palgateSyncHour: { limit: 10, windowMs: HOUR },
} as const satisfies Record<string, LimitRule | number>;

export interface LimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

export function rateLimitsDisabled(): boolean {
  return getConfig().RATE_LIMITS_DISABLED;
}

/** Counts one event against `rule`; `allowed` is false once the count exceeds the limit. */
export async function consume(
  key: string,
  rule: LimitRule,
  store: RateLimitStore = getRateLimitStore()
): Promise<LimitResult> {
  if (rateLimitsDisabled()) return { allowed: true, count: 0, retryAfterSeconds: 0 };
  const { count, resetMs } = await store.hit(key, rule.windowMs);
  return {
    allowed: count <= rule.limit,
    count,
    retryAfterSeconds: Math.max(1, Math.ceil(resetMs / 1000)),
  };
}

/**
 * Checks a limit WITHOUT counting (pair with `consume` after the action succeeded), so failed
 * attempts such as a booking conflict don't burn the user's daily allowance.
 */
export async function checkLimit(
  key: string,
  rule: LimitRule,
  store: RateLimitStore = getRateLimitStore()
): Promise<LimitResult> {
  if (rateLimitsDisabled()) return { allowed: true, count: 0, retryAfterSeconds: 0 };
  const { count, resetMs } = await store.peek(key);
  return {
    allowed: count < rule.limit,
    count,
    retryAfterSeconds: Math.max(1, Math.ceil(resetMs / 1000)),
  };
}

/** Hashes PII (emails, phones, IPs) before using it in store keys. */
export function hashKey(value: string): string {
  const secret = getConfig().AUTH_SECRET;
  return crypto.createHmac('sha256', secret).update(value).digest('hex').slice(0, 32);
}

/** Best-effort client IP (Vercel sets x-real-ip / x-forwarded-for). */
export function getClientIp(headers: Headers): string {
  const real = headers.get('x-real-ip');
  if (real) return real.trim();
  const fwd = headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return 'unknown';
}

/**
 * Cross-instance mutex built on `setIfAbsent`. Used to serialise the booking
 * read → validate → write sequence (SEC-10).
 */
export async function withDistributedLock<T>(
  name: string,
  fn: () => Promise<T>,
  opts: { ttlMs?: number; waitMs?: number; store?: RateLimitStore } = {}
): Promise<T> {
  const store = opts.store ?? getRateLimitStore();
  const ttlMs = opts.ttlMs ?? 20_000;
  const deadline = Date.now() + (opts.waitMs ?? 15_000);
  const token = crypto.randomBytes(12).toString('hex');
  const key = `lock:${name}`;

  while (!(await store.setIfAbsent(key, token, ttlMs))) {
    if (Date.now() > deadline) {
      throw new Error('LOCK_TIMEOUT');
    }
    await new Promise((r) => setTimeout(r, 75 + Math.random() * 75));
  }
  try {
    return await fn();
  } finally {
    await store.delIfEquals(key, token).catch(() => {});
  }
}
