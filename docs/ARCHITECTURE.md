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
        BookingSvc["Booking Service + In-Process Mutex (src/lib/bookings/service.ts)"]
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
- [`createBookingForResident()`](../src/lib/bookings/service.ts) wraps the `read existing bookings -> validate overlap/quota -> write row` sequence in an in-process async mutex (`withBookingLock`).
- For a single apartment building (low write volume), this prevents race conditions on a shared instance while keeping hosting \$0/month.

### 3. Security Model
- **Passwordless Authentication:** No passwords stored anywhere. [`src/lib/auth/otp.ts`](../src/lib/auth/otp.ts) generates a 6-digit OTP and returns a stateless, HMAC-SHA256 signed challenge token (`exp`, `residentId`, `otpHash`, `salt`) using `AUTH_SECRET`. Verification uses `crypto.timingSafeEqual`.
- **Session Cookies:** [`src/lib/auth/session.ts`](../src/lib/auth/session.ts) issues a 30-day `HS256` JWT stored in an `HttpOnly`, `SameSite=Lax` cookie (`clubroom_session`, `Secure` in production). Also accepts `Authorization: Bearer <token>` for API clients.
- **Role-Based Access Control:**
  - Public: `GET /api/bookings` (anonymized calendar events unless `show_apartment_on_calendar=true` or caller is owner/admin), `GET /api/texts`, `GET /api/rules-pdf`.
  - Authenticated Resident: `POST /api/bookings`, `DELETE /api/bookings/[id]` (own bookings only), `GET/POST /api/bookings/[id]/photos` (own bookings), `GET /api/photos/[photoId]` (own booking photos).
  - Committee Admin (`role === 'admin'`): `/api/admin/overview`, `/api/admin/retry-key/[id]`, `PATCH /api/bookings/[id]` (approve/reject), `PUT /api/checkpoints`, `PUT/DELETE /api/texts`, `POST/DELETE /api/rules-pdf`, `PATCH /api/photos/[photoId]`.
- **Cron Protection:** `GET/POST /api/cron/sync` accepts either `Authorization: Bearer <CRON_SECRET>` or an authenticated admin session (for the manual "Run Sync" button in the Admin Console).

### 4. Progressive Web App (PWA) & UI System
- **RTL Hebrew Root:** [`src/app/layout.tsx`](../src/app/layout.tsx) sets `<html lang="he" dir="rtl">`, loads Google Font `Heebo`, mounts `<TextsProvider>`, and wraps all pages in `<AppShell>`.
- **Vanilla CSS Design System:** [`src/app/globals.css`](../src/app/globals.css) defines warm residential design tokens (`--bg: #F7F5F0`, `--primary: #1E4D3B`, `--accent: #C86D3B`) with zero Tailwind/CSS-in-JS runtime overhead.
- **PWA Manifest & SW:** [`public/manifest.webmanifest`](../public/manifest.webmanifest) (standalone display, Hebrew name, icons) and [`public/sw.js`](../public/sw.js) (lightweight network-first pass-through so iOS/Android offer "Add to Home Screen" without serving stale API responses).
