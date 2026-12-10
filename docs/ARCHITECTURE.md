# System Architecture & Runtime Modes

This document describes the architecture, runtime modes, concurrency strategy, and security boundaries of the Club Room Booking System.

---

## High-Level Architecture

```mermaid
flowchart TB
    Browser["Resident / Admin Mobile PWA (Next.js App Router, Hebrew RTL)"]

    subgraph NextServer["Next.js Server / Vercel Functions"]
        API["API Routes (/api/**)"]
        Auth["Auth Layer (HMAC-SHA256 OTP + HS256 JWT Cookie)"]
        BookingSvc["Booking Service + Distributed Lock (src/lib/bookings/service.ts)"]
        Rules["Pure Validation & Time Helpers (src/lib/bookings/rules.ts)"]
        Cron["Scheduled Sync (/api/cron/sync)"]
    end

    subgraph Adapters["Pluggable External Adapters"]
        Repo["DataRepository (GoogleSheetsRepository | DemoRepository)"]
        Storage["PhotoStorageAdapter (PrivateGoogleDrive | LocalDemo)"]
        Nuki["NukiClient (LiveNukiWebApi | MockNukiClient)"]
        Notify["Notification Router (Resend / SMTP / Console + WhatsApp Stub)"]
    end

    Browser -->|apiFetch| API
    API --> Auth
    API --> BookingSvc
    API --> Cron
    BookingSvc --> Rules
    BookingSvc --> Repo
    BookingSvc --> Storage
    BookingSvc --> Nuki
    BookingSvc --> Notify
    Cron --> Repo
    Cron --> Nuki
    Cron --> Notify
```

---

## Three Runtime Modes

The exact same codebase supports three execution modes without branching:

| Mode | Trigger | Data Store | Photo / PDF Storage | Nuki & Email | Use Case |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Production Server** | `DEMO_MODE=false` + `GOOGLE_SPREADSHEET_ID` set | Google Sheets API v4 (7 tabs) | Private Google Drive folder via Service Account | Live Nuki Web API + Resend / SMTP | Real building deployment on Vercel Hobby (\$0/mo) or self-hosted Node.js |
| **2. Local Sandbox / E2E** | `DEMO_MODE=true` (default when `GOOGLE_SPREADSHEET_ID` is empty) | `.demo-data/store.json` (auto-seeded) | `.demo-data/photos/` | `MockNukiClient` + console email log + OTP dev banner | Local development & Playwright E2E testing with zero credentials |
| **3. Static GitHub Pages Preview** | `GITHUB_PAGES=true` (`npm run build:pages`) | Browser `localStorage` (`clubroom_static_demo_he_v4`) | Base64 data URLs in `localStorage` + `public/sample-rules.pdf` | Browser-local simulator (`src/lib/client/static-demo.ts`) | Zero-backend interactive preview at `https://<user>.github.io/<repo>/` |

### How Static GitHub Pages Export Works (`scripts/build-pages.mjs`)
GitHub Pages only serves static HTML/CSS/JS and cannot run `src/app/api/` route handlers or dynamic server routes (`src/app/bookings/[id]/`).
When `npm run build:pages` runs:
1. `scripts/build-pages.mjs` temporarily moves `src/app/api` and `src/app/bookings/[id]` into a temp directory.
2. Runs `GITHUB_PAGES=true next build` (`output: "export"`, `basePath`, `trailingSlash: true`, `images: { unoptimized: true }`), outputting to `out/`.
3. Restores `src/app/api` and `src/app/bookings/[id]` in a `finally` block (so the workspace is never left dirty even if a build fails).
4. In the browser, [`src/lib/client/api.ts`](../src/lib/client/api.ts) detects `NEXT_PUBLIC_STATIC_DEMO === 'true'` and transparently intercepts every `apiFetch('/api/...')` call via [`handleStaticDemoApi()`](../src/lib/client/static-demo.ts).
5. Client routes use query-param URLs (`/wizard?booking=<id>&stage=before`) so they work identically on both static export and server deployments (while `/bookings/[id]/wizard/[stage]` also works on server deployments for email deep links).

---

## Core Architectural Decisions

### 1. Adapter Interfaces (`src/lib/**`)
Every external dependency sits behind an interface with a live and demo/mock implementation selected by [`getConfig()`](../src/lib/config.ts):
- **Persistence:** `DataRepository` (`src/lib/sheets/types.ts`) → `GoogleSheetsRepository` vs `DemoRepository` (`src/lib/sheets/repository.ts`, with `setRepositoryForTests()` for unit testing).
- **Binary Storage (Photos + Rules PDF):** `PhotoStorageAdapter` (`src/lib/storage/adapter.ts`) → `PrivateGoogleDrivePhotoStorage` vs `LocalDemoPhotoStorage`.
- **Smart Lock:** `NukiClientInterface` (`src/lib/nuki/client.ts`) → `LiveNukiWebApiClient` vs `MockNukiClient`.
- **Email & WhatsApp:** `src/lib/notifications/email.ts` (`console` / `resend` / `smtp`) and `src/lib/notifications/whatsapp.ts` (`disabled` / `meta_cloud` / `webhook`).

### 2. Concurrency & Double-Booking Prevention
- Google Sheets does not offer row-level SQL transactions.
- [`createBookingForResident()`](../src/lib/bookings/service.ts) wraps the `read existing bookings -> validate overlap/quota -> write row` sequence in `withBookingLock`: an in-process chain **plus** `withDistributedLock('booking')` from [`rate-limit.ts`](../src/lib/security/rate-limit.ts) (Upstash `SET NX` with TTL, compare-and-delete release), so parallel serverless instances can't double-book.
- Inside the lock the bookings list is read with `listBookings({ fresh: true })` (bypasses the repository cache).
- Approving a pending booking re-checks overlap against confirmed bookings (`findOverlappingBooking` in `rules.ts`); approve/reject only act on `pending`, cancel only on `pending`/`confirmed`.

### 3. Security Model
- **Fail-closed configuration:** [`parseConfig()`](../src/lib/config.ts) throws `ConfigError` at production runtime if `AUTH_SECRET`/`CRON_SECRET` are missing, weak or placeholders, `DEMO_MODE` is not explicit, or no shared rate-limit store is configured. Dev-only fallback secrets exist only outside production.
- **Passwordless Authentication:** No passwords stored anywhere. [`src/lib/auth/otp.ts`](../src/lib/auth/otp.ts) generates a 6-digit OTP and returns a stateless, HMAC-SHA256 signed challenge token (`jti`, `exp`, `residentId`, `otpHash`, `salt`) using `AUTH_SECRET`. The signature is checked before anything else; codes are compared with `crypto.timingSafeEqual`.
- **Login abuse controls:** [`src/lib/auth/login-flow.ts`](../src/lib/auth/login-flow.ts) orchestrates request/verify with limits stored in the shared [`RateLimitStore`](../src/lib/security/rate-limit.ts) (Upstash REST in production, memory in dev/tests; keys are HMAC-hashed so no phone numbers/emails are stored):
  - Request: per-IP (20/h, 50/day) → per-identifier (1/60s, 5/h, 10/day — applied to unknown identifiers too) → per-resident daily → global daily cap (`OTP_DAILY_GLOBAL_LIMIT`, admin alert once/day). Unknown identifiers receive an identical-looking decoy token, so the endpoint can't be used to discover registered numbers.
  - Verify: 5 attempts per code, 10 failures/hour per resident → 15-minute lock, 30 failures/hour per IP; codes are single-use and a newer code supersedes older ones.
  - Delivery runs in `after()` so response timing doesn't reveal whether the identifier exists.
- **Session Cookies:** [`src/lib/auth/session.ts`](../src/lib/auth/session.ts) issues a 30-day `HS256` JWT (verification pinned to `HS256`) stored in an `HttpOnly`, `SameSite=Lax` cookie (`clubroom_session`, `Secure` in production). Also accepts `Authorization: Bearer <token>` for API clients.
- **Per-request authorization:** [`src/lib/auth/guards.ts`](../src/lib/auth/guards.ts) (`getAuthContext` / `requireResident` / `requireAdmin`) re-reads the resident from the sheet on every request. The JWT only identifies the user; status and role come from the sheet, so deactivating a resident or demoting an admin takes effect immediately. Admins can't change their own role/status; deactivation also cancels upcoming bookings and revokes Nuki keys (`suspendResidentAccess`).
- **Uploads & media:** [`src/lib/security/file-types.ts`](../src/lib/security/file-types.ts) detects JPEG/PNG/WebP by magic bytes (client-declared MIME is ignored) and PDFs by `%PDF-`; served media gets `nosniff` + sandbox CSP. Photo uploads are limited per resident and only allowed until 48h after the booking ends.
- **Churn limits:** booking creation 5/day and cancellation 10/day per resident (only successful actions count), Rules PDF 30/min per IP (plus 5-minute public cache).
- **HTTP headers:** [`next.config.ts`](../next.config.ts) sets HSTS, `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy` and a restrictive CSP (`frame-ancestors`, `object-src`, `base-uri`, `form-action`) for server deployments.
- **Notification output:** user-supplied values (names, reasons, notes) are HTML-escaped in emails; the console email provider redacts OTP codes unless `DEMO_MODE`.
- **Role-Based Access Control:**
  - Public: `GET /api/bookings` (anonymized calendar events unless `show_apartment_on_calendar=true` or caller is owner/admin), `GET /api/texts`, `GET /api/rules-pdf`.
  - Authenticated Resident: `POST /api/bookings`, `DELETE /api/bookings/[id]` (own bookings only), `GET/POST /api/bookings/[id]/photos` (own bookings), `GET /api/photos/[photoId]` (own booking photos).
  - Committee Admin (`role === 'admin'`): `/api/admin/overview`, `/api/admin/retry-key/[id]`, `PATCH /api/bookings/[id]` (approve/reject), `PUT /api/checkpoints`, `PUT/DELETE /api/texts`, `POST/DELETE /api/rules-pdf`, `PATCH /api/photos/[photoId]`.
- **Cron Protection:** `GET /api/cron/sync` accepts only `Authorization: Bearer <CRON_SECRET>` (constant-time compare). `POST` additionally accepts an active admin session when the request is same-origin (`Sec-Fetch-Site` / `Origin` vs `Host`) — used by the manual "Run Sync" button.
- **Known gaps:** see the remediation status in [`SECURITY_REVIEW.md`](SECURITY_REVIEW.md#7-remediation-status).

### 4. Progressive Web App (PWA) & UI System
- **RTL Hebrew Root:** [`src/app/layout.tsx`](../src/app/layout.tsx) sets `<html lang="he" dir="rtl">`, loads Google Font `Heebo`, mounts `<TextsProvider>`, and wraps all pages in `<AppShell>`.
- **Vanilla CSS Design System:** [`src/app/globals.css`](../src/app/globals.css) defines warm residential design tokens (`--bg: #F7F5F0`, `--primary: #1E4D3B`, `--accent: #C86D3B`) with zero Tailwind/CSS-in-JS runtime overhead.
- **PWA Manifest & SW:** [`public/manifest.webmanifest`](../public/manifest.webmanifest) (standalone display, Hebrew name, icons) and [`public/sw.js`](../public/sw.js) (lightweight network-first pass-through so iOS/Android offer "Add to Home Screen" without serving stale API responses).
