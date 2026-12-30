# Deployment & Operations Guide

This guide covers every deployment path for the Building Portal & Club Room Booking System:
- **Path A:** Local Development / Sandbox (`DEMO_MODE=true`)
- **Path B:** GitHub Pages Interactive Preview (Static Export, \$0/month)
- **Path C:** Production Deployment on Vercel Hobby (\$0/month) with Google Sheets, Private Google Drive, Nuki Smart Lock, Email & Cron
- **Path D:** Self-Hosted Node.js / VPS / Docker

---

## Prerequisites & Environment Variables

Copy [`.env.example`](../.env.example) to `.env.local` for local runs. In production, configure the variables in your hosting provider's dashboard:

| Variable | Required in Prod? | Description |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_APP_URL` | Yes | Public HTTPS origin (e.g., `https://clubroom.yourbuilding.com`), used for email deep links |
| `AUTH_SECRET` | **Yes (enforced)** | ≥ 32-char random secret (`openssl rand -base64 32`) signing OTP tokens and JWT session cookies. The server **refuses to start** in production if missing, short, or a placeholder. Rotating it logs everyone out. |
| `CRON_SECRET` | **Yes (enforced)** | ≥ 24-char random secret (`openssl rand -hex 24`) protecting `GET /api/cron/sync` (Bearer only) |
| `DEMO_MODE` | **Yes (must be explicit)** | `false` in production; `true` for local sandbox. Production refuses to start if unset. |
| `ALLOW_PUBLIC_DEMO` | Only if `DEMO_MODE=true` in prod | Must be `true` to knowingly run a public demo deployment (demo codes are shown on screen) |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | **Yes (non-demo prod)** | Shared rate-limit / lock store (free Upstash Redis). `KV_REST_API_URL` / `KV_REST_API_TOKEN` (Vercel Marketplace names) are accepted too. |
| `RATE_LIMIT_STORE` | Optional | Set `memory` to knowingly use per-instance in-memory limits (single-server self-hosting only) |
| `OTP_DAILY_GLOBAL_LIMIT` | Optional | Building-wide cap on login codes per day (default `80`); when hit, admins get one alert email |
| `RATE_LIMITS_DISABLED` | Never in prod | Test-only switch (used by Playwright). Production refuses to start with it set. |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Yes | Service Account email with **Editor** access to the Sheet & private Drive folder |
| `GOOGLE_PRIVATE_KEY` | Yes | Service Account private key (keep `\n` escaped in env vars) |
| `GOOGLE_SPREADSHEET_ID` | Yes | Spreadsheet ID from `https://docs.google.com/spreadsheets/d/<ID>/edit` |
| `GOOGLE_DRIVE_PHOTOS_FOLDER_ID` | Yes | Private Drive folder ID for inspection photos, registration proofs & uploaded Rules PDF |
| `NUKI_API_TOKEN` | Optional | Bearer token from [web.nuki.io](https://web.nuki.io) → Menu → API (omit to run Nuki in dry-run/disabled mode) |
| `NUKI_SMARTLOCK_ID` | Optional | Numeric lock ID found via `npm run nuki:list` |
| `PALGATE_PHONE` | Optional | Admin phone digits (`9725...`) from `npm run palgate:link` for disconnected Admin PalGate Sync (phone-only; no paid web portal required) |
| `PALGATE_SESSION_TOKEN` | Optional | 32-char hex Linked-Device session token from `npm run palgate:link` (must be set together with `PALGATE_PHONE`) |
| `PALGATE_TOKEN_TYPE` | Optional | Linked-Device token type (`0`=SMS, `1`=Primary, `2`=Secondary/QR; default `2`) |
| `EMAIL_PROVIDER` | Yes | `resend` (recommended), `smtp` (Gmail App Password / any SMTP), or `console` (dev) |
| `EMAIL_FROM` | Yes | Sender header, e.g. `"פורטל הבניין <vaad@yourbuilding.com>"` |
| `RESEND_API_KEY` | If `resend` | API key from [resend.com](https://resend.com) (3,000 emails/mo free) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | If `smtp` | Gmail SMTP defaults: `smtp.gmail.com`, `465`, `true`, 16-char Google App Password |
| `WHATSAPP_PROVIDER` | Optional | `disabled` (default), `meta_cloud`, or `webhook` |

---

## Path A: Local Development Sandbox (`DEMO_MODE=true`)

Zero external accounts required:

```bash
cp .env.example .env.local
npm install
npm run dev
```

Visit `http://localhost:3000`. Pre-seeded demo accounts:
- **Committee Admin:** `admin@oakwood.house` or `+972501111111` (Apt `1א`)
- **Resident:** `dana@oakwood.house` or `+972502222222` (Apt `4ב`)
- **Resident:** `omer@oakwood.house` or `+972503333333` (Apt `7ג`)

Demo state persists in `.demo-data/` (delete `.demo-data/` anytime to reset).

---

## Path B: GitHub Pages Interactive Preview (\$0/month, Static Only)

GitHub Pages automatically builds and deploys on every push to `main` via [`.github/workflows/pages.yml`](../.github/workflows/pages.yml).

### One-Time Repository Setup
1. Open your GitHub repository → **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. Push to `main` (or manually trigger **Actions → Deploy Interactive Preview to GitHub Pages → Run workflow**).

### Testing the Static Export Locally
```bash
NEXT_PUBLIC_BASE_PATH=/clubroom-booking npm run build:pages
npx serve out
```

> **Important Limitation:** GitHub Pages hosts static files only — there are no server-side API routes or secrets. All data on GitHub Pages lives in each visitor's browser `localStorage` via `src/lib/client/static-demo.ts`. Use **Path C** or **Path D** for real shared multi-resident usage.

---

## Path C: Production on Vercel Hobby (\$0/month)

### Step 1: Google Cloud, Google Sheets & Private Drive Folder
1. Create a project in [Google Cloud Console](https://console.cloud.google.com/) and enable:
   - **Google Sheets API**
   - **Google Drive API**
2. Go to **IAM & Admin → Service Accounts → Create Service Account** (e.g. `clubroom-bot`).
3. Create a JSON key (**Keys → Add Key → Create new key → JSON**). Save `client_email` and `private_key`.
4. Create a blank **Google Sheet** in your building's Google Drive:
   - Copy its ID into `GOOGLE_SPREADSHEET_ID`.
   - Click **Share** → add `GOOGLE_SERVICE_ACCOUNT_EMAIL` as **Editor**.
5. Create a **private** Google Drive folder (e.g., `Club Room Inspection Photos`):
   - Copy its folder ID into `GOOGLE_DRIVE_PHOTOS_FOLDER_ID`.
   - Click **Share** → add `GOOGLE_SERVICE_ACCOUNT_EMAIL` as **Editor**.
   - **Do NOT make this folder public.** Residents never visit Drive.
6. Run the interactive setup wizard (or `npm run sheet:init` if `.env.local` is already configured) to verify Sheet & Drive permissions, generate strong `AUTH_SECRET` / `CRON_SECRET`, write `.env.local` (`chmod 0600`), and bootstrap all **12 tabs** (`Residents`, `Bookings`, `Settings`, `PhotoCheckpoints`, `InspectionPhotos`, `Texts`, `AuditLog`, `ApartmentStats`, `Apartments`, `AccessCredentials`, `RegistrationRequests`, `ResourceLoans`) plus your real committee admin & apartment:
   ```bash
   npm run setup
   # Or, if .env.local already has GOOGLE_* variables:
   npm run sheet:init
   ```
7. If you used `sheet:init` directly, open the `Residents` tab in your Google Sheet and replace the placeholder row (`admin@example.com`) with your real committee admin(s) (`status = active`).

### Step 2: Nuki Smart Lock Setup (Optional)
1. Ensure the Nuki Smart Lock is online (built-in Wi-Fi or Nuki Bridge) and enabled for **Nuki Web** in the Nuki mobile app.
2. Open [web.nuki.io](https://web.nuki.io) → **Menu → API → Generate API Token** with permissions:
   - `View Smart Locks`
   - `Manage Smart Lock Authorizations`
   - `View Account Users` *(required only if using `app_invite` mode)*
3. Add `NUKI_API_TOKEN` to `.env.local` and discover your numeric lock ID:
   ```bash
   npm run nuki:list
   ```
4. Save the numeric `smartlockId` as `NUKI_SMARTLOCK_ID`.
5. Choose `nuki_mode` in the Admin Console (or `Settings` tab):
   - `keypad_pin` — unique 6-digit PIN per booking (requires a paired Nuki Keypad).
   - `app_invite` — time-limited Nuki App invite (auto-scheduled 24–36h before booking start).
   - `disabled` — disables smart lock API calls *(automatically set by `npm run setup` when Nuki is skipped so simulator PINs are never emailed)*.

### Step 2.5: PalGate Disconnected Admin Sync (Optional, App-Only — No Paid Portal Required)
Resident requests and committee approvals **only update Google Sheets** — there is zero live call to PalGate during normal portal use. When a committee admin wants to push approved phone changes to your PalGate parking controllers, they open **Admin → תור PalGate ואינטרקום** and run a 2-phase **Preview → Confirm → Apply** sync.

1. Run the one-time Linked-Device pairing CLI locally:
   ```bash
   npm run palgate:link
   ```
2. On a committee admin's phone, open the **PalGate App → Menu → Linked Devices → Link a Device** and scan the QR code printed in your terminal.
   - Pairing creates a secondary linked device (`PALGATE_TOKEN_TYPE=2`) and **does not log out** the admin's phone app.
   - The CLI writes `PALGATE_PHONE`, `PALGATE_SESSION_TOKEN`, and `PALGATE_TOKEN_TYPE` atomically to gitignored `.env.local` (`chmod 0600`) without printing the raw token to stdout, and lists your discovered controller IDs.
3. Copy `PALGATE_PHONE`, `PALGATE_SESSION_TOKEN`, and `PALGATE_TOKEN_TYPE` into Vercel Environment Variables (and redeploy).
4. In `/admin?tab=provisioning`, click **שיוך בקרים** to map each building parking gate (`GATE-MAIN`, `GATE-L1`, etc.) to its PalGate controller ID and relay (`1` or `2`).
5. **Security & Incident Revocation Runbook:**
   - The portal never implements remote gate-opening (`openGate`) — it only reads devices/users and adds, updates, or deletes approved phone entries.
   - Admin numbers (`PALGATE_PHONE` and any PalGate user with `admin: true`) are hard-shielded from deletion/demotion, and unrecognized controller numbers ("ghosts") are shown read-only unless explicitly queued by an admin.
   - **Emergency revoke (< 10 seconds):** Open the PalGate mobile app → **Linked Devices** → remove the linked device, then clear `PALGATE_SESSION_TOKEN` in Vercel. If the session ever expires (`401`/`403`), re-run `npm run palgate:link` and update the env var.

### Step 3: Email Delivery Setup
- **Resend (Recommended, 3,000 emails/mo free):** Verify a sender domain at [resend.com](https://resend.com), then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM`.
- **Gmail SMTP (\$0):** Enable 2FA on a building Gmail account, create a 16-char **App Password**, and set `EMAIL_PROVIDER=smtp`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`.

### Step 4: Deploy to Vercel
1. Import the GitHub repository in [Vercel](https://vercel.com/new) (Framework Preset: **Next.js** — auto-detected).
2. Add a free shared rate-limit store: Vercel project → **Storage → Marketplace → Upstash (Redis)** → Free plan → connect to the project. This injects `KV_REST_API_URL` / `KV_REST_API_TOKEN` automatically (or create a DB at [upstash.com](https://upstash.com) and set `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`). Without it, OTP/SMS anti-spam limits would be per-serverless-instance and trivially bypassed, so production refuses to start.
3. Add all production environment variables from the table above (with `DEMO_MODE=false` and `NEXT_PUBLIC_APP_URL=https://<your-domain>`). Generate fresh secrets — **if an earlier deployment ran with the old default `AUTH_SECRET`, rotate it now** (anyone could have forged sessions).
   - **Tip for `GOOGLE_PRIVATE_KEY`:** Paste the entire key including `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----`. The loader automatically converts literal `\n` sequences to newlines.
4. Click **Deploy**. If a required secret is missing or weak, the function logs list every problem (`ConfigError`) — fix and redeploy.

### Step 5: Automated Cron (`/api/cron/sync`)
- [`vercel.json`](../vercel.json) is pre-configured with a **daily** cron (`0 6 * * *`) so it deploys cleanly on **Vercel Hobby (\$0/month)** without error.
- For **15-minute** check-out reminders and 24h Nuki app invites on Vercel Hobby, the repo already includes [`.github/workflows/cron-sync.yml`](../.github/workflows/cron-sync.yml):
  1. Open your GitHub repo → **Settings → Secrets and variables → Actions → New repository secret** *(or let `npm run setup -- --configure-gh-secrets` push them via `gh` CLI)*.
  2. Add `APP_URL` (your Vercel URL, e.g. `https://clubroom-booking.vercel.app`) and `CRON_SECRET` (the same value set in Vercel).
  3. Until both secrets are added, the workflow safely skips without errors. (Alternatively, use [cron-job.org](https://cron-job.org) with `Authorization: Bearer $CRON_SECRET`, or upgrade to Vercel Pro and change `vercel.json` back to `*/15 * * * *`.)

### Step 6: Post-Deploy Verification Checklist
1. Open `https://<your-domain>/login` and sign in as your committee admin email — verify the 6-digit OTP email arrives and the Building Hub (`/`) loads cleanly.
2. Open `/admin`:
   - Confirm the Nuki lock health bar shows online status & battery (if enabled).
   - Open **דירות ודיירים** and bulk-import all building apartments (before inviting residents to `/register`).
   - Verify/customize your building's real PalGate parking gates and lobby intercom entrances (`access_gates_json`).
   - Open **תקנון PDF ונקודות צילום** and upload your building's real Rules PDF.
   - Review/customize photo checkpoints and any Hebrew wording under **טקסטים**.
   - Click **הרץ סנכרון ותזכורות** to verify `/api/cron/sync` returns HTTP `200`.
3. Verify `/apartment` shows your unit, PalGate gates, and intercom details, and confirm `/register` lists your imported apartments.
4. Create a test Club Room booking from `/clubroom`, confirm the Rules PDF displays, check the confirmation email + `.ics` attachment + Nuki PIN (if enabled), test uploading a Before photo, and cancel the test booking to verify instant Nuki revocation.
5. Install as a PWA on mobile:
   - **iOS Safari:** Share → **Add to Home Screen**.
   - **Android Chrome:** Menu → **Install App**.

---

## Yearly Sheet Maintenance: Archive & Prune (`npm run sheet:archive`)

To keep your live Google Sheet fast and clean across multi-year operation **without changing `GOOGLE_SPREADSHEET_ID` or interrupting active residents/PalGate credentials**, run the yearly archive tool during off-peak hours:

```bash
# 1. Safe dry-run preview (default: previous calendar year, 90-day retention floor)
npm run sheet:archive -- --year 2026 --retain-days 90

# 2. Execute backup + in-place prune (requires explicit --apply + confirmation)
npm run sheet:archive -- --year 2026 --retain-days 90 --apply

# 3. Optional: also save the full sanitized 12-tab snapshot into a blank Google Sheet you created in Drive
npm run sheet:archive -- --year 2026 --apply --archive-spreadsheet-id <BLANK_ARCHIVE_SHEET_ID>

# 4. Optional: also prune revoked/rejected AccessCredentials older than 90 days
npm run sheet:archive -- --year 2026 --apply --prune-credentials
```

**Built-in safety guarantees:**
- **Verified pre-prune backup first:** Writes a privacy-redacted 12-tab JSON snapshot (with `proof_file_id` cleared and `Bookings.nuki_access_code`, `ResourceLoans.nuki_pickup_code`, and `ResourceLoans.nuki_return_code` redacted) to gitignored `.archives/` with `0600` permissions + SHA-256 verification before mutating any row.
- **Zero Drive quota issues on personal Gmail:** Writing `--archive-spreadsheet-id` uses Sheets API v4 into a human-created Sheet (0 Service Account Drive quota).
- **Live master & safety holdbacks:** Never prunes `Residents`, `Apartments`, `Settings`, `PhotoCheckpoints`, `Texts`, active/pending `AccessCredentials`, future/unsettled-Nuki/flagged `Bookings`, unreturned or unsettled-Nuki `ResourceLoans`, pending or unpurged-proof `RegistrationRequests`, or `BOOKING_CANCELLED` / active-lease `AuditLog` entries. Google Drive inspection photos are **not** deleted.
- **Distributed locking:** Acquires Upstash locks (`cron:sync`, `booking`, `registry`) when configured and aborts cleanly if concurrent writes occur mid-backup.

---

## Committee (Va'ad Bayit) Handover Checklist

When building committee members rotate:
1. Keep the **Google Sheet, Private Drive folder, and Google Cloud project** under a shared building Gmail (not a personal member's email).
2. Add the incoming committee member(s) as `role = admin` in `/admin` (or via `npm run setup -- --append-admin`) and verify they can sign in **before** downgrading outgoing members (always keep at least 2 active admins).
3. Transfer access to the shared building Gmail (rotate its password + recovery phone), Vercel team/project, GitHub repository, Upstash dashboard, and Nuki Web; unlink the outgoing member's PalGate Linked Device and re-pair the incoming committee admin's PalGate app via `npm run palgate:link`.
4. Never commit `.env.local`, Service Account JSON keys, or `.archives/` backups to Git.

---

## Path D: Self-Hosted Node.js / VPS / Docker

```bash
git clone https://github.com/GreatWiz/clubroom-booking.git
cd clubroom-booking
npm ci
# Configure .env.local with DEMO_MODE=false and all production keys (or run `npm run setup -- --self-hosted-memory`)
# Single server: RATE_LIMIT_STORE=memory is acceptable; multiple instances need UPSTASH_*
npm run build
PORT=3000 npm run start
```

Put Nginx or Caddy in front with HTTPS (required for `Secure` session cookies and PWA installation). The proxy **must overwrite** `X-Real-IP` / `X-Forwarded-For` with the real client address (e.g. Nginx `proxy_set_header X-Real-IP $remote_addr;`), otherwise per-IP rate limits can be spoofed. Then add a system `crontab` entry running every 15 minutes:

```cron
*/15 * * * * curl -fsS -H "Authorization: Bearer YOUR_CRON_SECRET" https://clubroom.yourbuilding.com/api/cron/sync >/dev/null 2>&1
```

---

## Troubleshooting

| Symptom | Likely Cause & Fix |
| :--- | :--- |
| `403` / permission error talking to Google Sheets or Drive | Ensure **both** the Google Sheet and the private Drive folder are shared with `GOOGLE_SERVICE_ACCOUNT_EMAIL` as **Editor**. |
| `error:1E08010C:DECODER routines::unsupported` on Google auth | `GOOGLE_PRIVATE_KEY` lost its `\n` separators or quotes. Re-paste raw key with `\n` intact. |
| Session doesn't stick after login on self-hosted HTTP | `buildSessionCookie()` sets `secure: true` when `NODE_ENV=production`. Always serve production over HTTPS (or `http://localhost`). |
| Nuki key shows `נכשל` (`failed`) | Check lock Wi-Fi/Bridge connectivity and `NUKI_API_TOKEN` scopes (`Manage Smart Lock Authorizations`). Retry from `/admin`. |
| Residents see old Rules PDF after upload | `/api/rules-pdf` is cached for up to 5 minutes (`max-age=300`, ETag per file id) to absorb abuse; a new upload changes the file id, so it appears within 5 minutes or on hard refresh. |
| Server fails to start with `ConfigError` | Production requires strong `AUTH_SECRET`/`CRON_SECRET`, explicit `DEMO_MODE`, and a shared rate-limit store. The error lists each missing item. |
| Residents report "too many codes" / 429 | Login codes are limited to 1/min, 5/hour, 10/day per email/phone and 20/hour per network. Wait for the countdown, or check `OTP_DAILY_GLOBAL_LIMIT` if admins got a cap alert. |
