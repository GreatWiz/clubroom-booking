# Club Room Booking System

A mobile-first PWA for multi-apartment building residents to reserve their shared Club Room, backed by **Google Sheets** + private **Google Drive** storage, with **Nuki Smart Lock** temporary access (both **Keypad 6-digit PIN** and **App Invite** modes), **Email** notifications (with `.ics` invites and post-booking reminders), and an **automated step-by-step Before & After Photo Wizard**.

## Key Features
- **Google Sheets Backend:** Committee-editable tabs (`Residents`, `Bookings`, `Settings`, `PhotoCheckpoints`, `InspectionPhotos`, `Texts`, `AuditLog`) bootstrapped in one command via `npm run sheet:init`.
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

An interactive browser-local preview (calendar, ordering modal, simulated Nuki Keypad PINs, guided Before/After Photo Wizard, and Committee Console) is deployed automatically via GitHub Actions to:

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
| `npm run sheet:init` | Bootstrap all 7 tabs, headers, default settings, checkpoints & texts on your Google Sheet |
| `npm run nuki:list` | List Smart Locks on your Nuki Web account to find `NUKI_SMARTLOCK_ID` |

## Documentation

Full architecture, feature specifications, data schema, API contracts, deployment guides, and testing docs live in [`docs/`](./docs/README.md):

- [`docs/README.md`](./docs/README.md) — Documentation index & agent onboarding checklist
- [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — System architecture, runtime modes & security
- [`docs/FEATURES.md`](./docs/FEATURES.md) — Detailed feature specs (2h–24h overnight slots, Rules PDF, Photo Wizard, Nuki, Externalized Texts)
- [`docs/DATA_MODEL.md`](./docs/DATA_MODEL.md) — Google Sheets 7-tab schema & private Drive storage
- [`docs/API_REFERENCE.md`](./docs/API_REFERENCE.md) — HTTP API reference & static demo parity
- [`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) — Complete deployment instructions (Local, GitHub Pages, Vercel \$0/mo, Self-Hosted)
- [`docs/TESTING.md`](./docs/TESTING.md) — Unit, integration & Playwright E2E testing guide
