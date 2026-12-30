# Club Room Booking System — Quick Setup Guide

> For complete architecture, feature specs, API contracts, and full deployment options (including Vercel Cron, GitHub Pages, and Self-Hosting), see the full documentation index in [`docs/README.md`](./README.md) and [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md).

## 1. Run Locally in 30 Seconds (Zero Credentials)

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000` and sign in with any pre-seeded demo account (`dana@oakwood.house` or `admin@oakwood.house`).

## 2. Bootstrap Google Sheets (12 Tabs)

After creating a Google Cloud Service Account and sharing your Google Sheet + private Drive folder with it as **Editor** (see [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md#step-1-google-cloud-google-sheets--private-drive-folder)):

```bash
npm run setup
# Or, if .env.local already contains GOOGLE_* credentials:
npm run sheet:init
```

This creates and seeds all **12 tabs**: `Residents`, `Apartments`, `AccessCredentials`, `RegistrationRequests`, `Bookings`, `ResourceLoans`, `Settings`, `PhotoCheckpoints`, `InspectionPhotos`, `Texts`, `AuditLog`, and `ApartmentStats`.

## 3. Connect Nuki Smart Lock (Optional)

```bash
npm run nuki:list
```

Copy `smartlockId` into `NUKI_SMARTLOCK_ID` and select `keypad_pin`, `app_invite`, or `disabled` in `/admin`.

## 4. Deploy & Yearly Maintenance

- **Interactive Preview (Static):** Automatically deploys to GitHub Pages on push to `main` via `.github/workflows/pages.yml`.
- **Production (\$0/month):** Import the repository in Vercel, connect free Upstash Redis, add the environment variables from `.env.local` with `DEMO_MODE=false`, and verify `/api/cron/sync` (see [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md#path-c-production-on-vercel-hobby-0month)).
- **Yearly Sheet Rollover:** Run `npm run sheet:archive` (dry-run by default; pass `--apply` after reviewing) to create a verified redacted backup and prune closed historical rows without changing `GOOGLE_SPREADSHEET_ID`.
