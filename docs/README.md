# Club Room Booking System — Documentation Index

Welcome! This `docs/` directory is the canonical reference for developers and AI coding agents working on the **Club Room Booking System** (Hebrew RTL mobile-first PWA for multi-apartment building club room reservations).

## Documentation Map

| Document | Audience & Scope |
| :--- | :--- |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | System overview, Next.js App Router layout, the 3 runtime modes (`Local Demo`, `Static GitHub Pages`, `Production Vercel`), security model, and PWA setup. |
| [FEATURES.md](./FEATURES.md) | Detailed design specs and invariants for every feature: Passwordless OTP, Calendar & 2h–24h overnight slots, Rules PDF, Before/After Photo Wizard, Nuki Smart Lock, Notifications & Cron, Externalized Texts, and Committee Console. |
| [DATA_MODEL.md](./DATA_MODEL.md) | All 12 Google Sheets tabs (`Residents`, `Apartments`, `AccessCredentials`, `RegistrationRequests`, `Bookings`, `ResourceLoans`, `Settings`, `PhotoCheckpoints`, `InspectionPhotos`, `Texts`, `AuditLog`, `ApartmentStats`), TypeScript interfaces, default settings, and private Drive folder layout. |
| [API_REFERENCE.md](./API_REFERENCE.md) | Complete HTTP contract for all API routes under `src/app/api/**` (including Chair Lending & Fridge Use `/api/resources*` and Registry/PalGate routes) and static GitHub Pages demo parity requirements. |
| [DEPLOYMENT.md](./DEPLOYMENT.md) | Step-by-step deployment instructions for Local Demo, GitHub Pages, Vercel Hobby (\$0/month), Google Cloud/Sheets/Drive, Nuki Smart Lock, Email, Cron, and Self-Hosted/Docker. |
| [TESTING.md](./TESTING.md) | Unit & service tests (Vitest) and full-stack browser E2E tests (Playwright), including isolation rules and CI execution. |
| [SECURITY_REVIEW.md](./SECURITY_REVIEW.md) | Security & privacy review: concrete user-impacting findings (OTP spam, enumeration, brute force, DoS, authz, Nuki PINs) with evidence, fixes, a prioritized plan, implemented abuse limits (§6) and remediation status (§7). |
| [SETUP_GUIDE.md](./SETUP_GUIDE.md) | Concise quick-start checklist (links into [DEPLOYMENT.md](./DEPLOYMENT.md) for full details). |

---

## Agent Quick-Start Checklist

Before modifying code in this repository, review these core invariants:

1. **Dual-Runtime Parity (`src/app/api/**` ↔ `src/lib/client/static-demo.ts`):**
   - The app runs both as a full Next.js server (`DEMO_MODE=true` or `false`) **and** as a static GitHub Pages bundle (`npm run build:pages`, which strips `src/app/api/` and routes client `apiFetch()` calls to `src/lib/client/static-demo.ts`).
   - Any new client-called API endpoint or validation rule **must** work in both places (reuse pure shared modules like `src/lib/bookings/rules.ts` instead of duplicating logic).
2. **Externalized Hebrew RTL UI Copy (`config/texts.he.json`):**
   - Never hardcode resident-facing strings inside components when they belong in [`config/texts.he.json`](../config/texts.he.json).
   - Access copy via `const { t } = useTexts();` (`src/components/TextsContext.tsx`) so committee admins can override texts live in the Google Sheet `Texts` tab without redeploying.
3. **Zero User-Facing Google Drive Exposure:**
   - Residents never open Google Drive links or sign in to Google. All inspection photos and the Rules PDF are uploaded through Next.js API routes and streamed back via authenticated endpoints (`/api/photos/[photoId]`, `/api/rules-pdf`).
4. **Booking Slot Rules (`src/lib/bookings/rules.ts`):**
   - Defaults are `00:00`–`24:00` availability, **2-hour minimum** (`120` min), **24-hour maximum** (`1440` min), with rolling overnight support (`end_date`) and 15-minute turnover buffers before/after.
   - Duration math uses wall-clock minutes so Daylight Saving Time transitions never reject valid 24-hour slots.
5. **Verification Commands (run before pushing):**
   ```bash
   npm test          # Vitest unit & service integration tests
   npm run typecheck # TypeScript strict check (tsc --noEmit)
   npm run lint      # ESLint (Next.js + React 19 rules)
   npm run test:e2e  # Playwright full-stack browser E2E tests
   npm run build:pages # Verify static GitHub Pages export succeeds cleanly
   ```

---

## Repository Layout

```text
clubroom-booking/
├── config/
│   └── texts.he.json           # Default Hebrew UI copy & validation errors (editable)
├── docs/                       # Architecture, features, data model, API, deploy, testing docs
├── e2e/                        # Playwright full-stack browser E2E tests
├── public/
│   ├── icons/                  # PWA app icons (192, 512, apple-touch-icon)
│   ├── manifest.webmanifest    # Installable PWA manifest (Hebrew RTL)
│   ├── sample-rules.pdf        # Bundled starter Hebrew Rules PDF
│   └── sw.js                   # Minimal network-first Service Worker
├── scripts/
│   ├── build-pages.mjs         # Static GitHub Pages export wrapper
│   ├── init-google-sheet.ts    # One-command Google Sheet 7-tab bootstrapper
│   └── list-nuki-locks.ts      # CLI helper to discover NUKI_SMARTLOCK_ID
├── src/
│   ├── app/                    # Next.js App Router pages & /api/** route handlers
│   ├── components/             # AppShell, TextsContext, PhotoWizardView
│   └── lib/
│       ├── auth/               # HMAC OTP + HS256 JWT sessions
│       ├── bookings/           # Pure validation rules + booking lifecycle service
│       ├── client/             # apiFetch router, image compression, static-demo backend
│       ├── i18n/               # Text registry & Hebrew enum labels
│       ├── notifications/      # Email (Resend/SMTP/console), ICS builder, WhatsApp adapter
│       ├── nuki/               # Nuki Web API v1 client, PIN generator, mock simulator
│       ├── sheets/             # DataRepository interface, Google Sheets & Demo adapters
│       └── storage/            # PhotoStorageAdapter (Private Drive & Local Demo)
└── tests/                      # Vitest unit & service integration tests
```
