# Building Portal & Club Room Booking System

A mobile-first Hebrew RTL PWA for multi-apartment residential buildings — combining a **Modular Building Hub (`/`)**, an **Apartment Owner & Resident Registry (`/register`, `/apartment`)** with **multi-gate PalGate parking & lobby door intercom management**, and the **Club Room Booking System (`/clubroom`)** with **Nuki Smart Lock** temporary access and an **automated Before & After Photo Wizard**, backed by **Google Sheets** + private **Google Drive** storage (\$0/month on Vercel Hobby).

## Key Features
- **Modular Building Hub (`/`):** Extensible landing page driven by [`src/lib/portal/modules.ts`](./src/lib/portal/modules.ts) with live status badges, pinned committee notices, and feature-flagged future module slots.
- **Apartment, Owner & Resident Registry (`/register`, `/apartment`):** Separates property owners (`owner_resident` / `non_resident_owner`) from current tenants (`tenant`) and household members, with OTP-verified 3-step self-registration, advisory owner verification for incoming tenants, **strict committee-only (`ועד הבית`) approval** for all registrations/access changes/move-outs (while Club Room bookings stay auto-approved with committee photo notifications), redacted proof auto-purge, and atomic move-out offboarding.
- **Multi-Gate PalGate & Door Intercom Management:** Maps each apartment to its assigned PalGate parking gate(s) (`allowed_gates`) and lobby door intercom, enforces per-apartment quotas with paired phone replacement, and provides a per-gate Admin Provisioning Queue with PalGate CSV export and **Drift Audit** (detecting ghost numbers).
- **Chair Lending & Fridge Use (`/resources`):** Standalone requests for residents hosting at home — exact sweep-line chair inventory tracking (automatically reserving `chairs_reserved_for_clubroom` during active Club Room events), fridge slot scheduling with kosher tags & mandatory sealing/labeling confirmation, live bidirectional overlap visibility with Club Room bookings, committee overdue return tracking, and optional short temporary Nuki door PINs (configurable in Settings; default OFF).
- **Google Sheets Backend:** Committee-editable 12-tab spreadsheet (`Residents`, `Apartments`, `AccessCredentials`, `RegistrationRequests`, `Bookings`, `ResourceLoans`, `Settings`, `PhotoCheckpoints`, `InspectionPhotos`, `Texts`, `AuditLog`, `ApartmentStats`) bootstrapped via `npm run setup` (interactive) or `npm run sheet:init`, with safe yearly rollover via `npm run sheet:archive`.
- **Externalized Editable Texts:** Every UI label, button, error message, and status lives in [`config/texts.he.json`](./config/texts.he.json) and can also be overridden live from the Google Sheet `Texts` tab or the Committee Console without touching code.
- **Rules PDF Before Booking:** Admins upload a Rules PDF (bundled starter included at `public/sample-rules.pdf`), displayed inline and full-screen to residents right before they agree to book.
- **Passwordless Email / Phone Login:** 6-digit HMAC-signed OTP verification with 30-day sessions.
- **Nuki Smart Lock Integration:** Supports both **Keypad PIN (`type: 13`)** and **App Invite (`type: 0`, auto-scheduled 24h before start)**, instant cancellation revocation, lock health monitoring, and daily expired-key cleanup.
- **Guided Before & After Photo Wizard:** Step-by-step mobile camera walkthrough (`Step 1 of N`) with client-side image compression and automatic Before-photo reference during Check-Out. Residents never see or interact with Google Drive — photos are streamed securely inside the app via `/api/photos/[photoId]`.
- **Post-Booking Reminders & Accountability:** Automated check-out reminder at booking end with a 1-tap Photo Wizard link, plus committee alerts if After photos become overdue.
- **Pluggable Notifications:** Email ready out of the box (Resend or Gmail SMTP); `src/lib/notifications/whatsapp.ts` is pre-wired for future Meta Cloud API or self-hosted phone-bridge webhook delivery.

## Quick Start (Sandbox / Demo Mode)

```bash
cp .env.example .env.local
npm install
npm run dev
```

Visit `http://localhost:3000` and sign in with a pre-seeded demo account (`dana@oakwood.house` for resident, `admin@oakwood.house` for committee admin).

## Live Interactive Preview (GitHub Pages)

An interactive browser-local preview (calendar, ordering modal, chair lending & fridge reservations, simulated Nuki Keypad PINs, guided Before/After Photo Wizard, and Committee Console) is deployed automatically via GitHub Actions to:

**https://greatwiz.github.io/clubroom-booking/**

> **Note:** GitHub Pages hosts static files only, so data in the GitHub Pages preview is stored locally in your browser's `localStorage`. For production use across all building residents (real Google Sheets, private Google Drive storage, Nuki Web API, and automated Email/Cron reminders), deploy this exact repository to **Vercel Hobby (\$0/month)**.

## Scripts

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start local development server (`DEMO_MODE=true` by default) |
| `npm test` | Run Vitest unit & service integration tests |
| `npm run test:e2e` | Run Playwright full-stack browser E2E tests |
| `npm run typecheck` | Run TypeScript compiler check |
| `npm run lint` | Run ESLint checks |
| `npm run build` | Build production Next.js server bundle (Vercel / Self-hosted) |
| `npm run build:pages` | Build static GitHub Pages interactive preview bundle into `out/` |
| `npm run setup` | Interactive guided setup wizard (validates Sheet/Drive, generates secrets, writes `.env.local` `0600`, initializes all 12 tabs & committee admin) |
| `npm run sheet:init` | Bootstrap all 12 tabs, headers, default settings, checkpoints & texts on your Google Sheet |
| `npm run sheet:archive` | Yearly Sheet archive & prune (`--dry-run` default; verified redacted backup before pruning closed historical rows) |
| `npm run nuki:list` | List Smart Locks on your Nuki Web account to find `NUKI_SMARTLOCK_ID` |

## Documentation

Full architecture, feature specifications, data schema, API contracts, deployment guides, and testing docs live in [`docs/`](./docs/README.md):

- [`docs/README.md`](./docs/README.md) — Documentation index & agent onboarding checklist
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — System architecture, runtime modes & security
- [`docs/FEATURES.md`](./docs/FEATURES.md) — Detailed feature specs (2h–24h overnight slots, Rules PDF, Photo Wizard, Nuki, Externalized Texts)
- [`docs/DATA_MODEL.md`](./docs/DATA_MODEL.md) — Google Sheets 12-tab schema & private Drive storage
- [`docs/API_REFERENCE.md`](./docs/API_REFERENCE.md) — HTTP API reference & static demo parity
- [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) — Complete deployment instructions (Local, GitHub Pages, Vercel \$0/mo, Self-Hosted)
- [`docs/TESTING.md`](./docs/TESTING.md) — Unit, integration & Playwright E2E testing guide
