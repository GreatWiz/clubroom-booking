# Deployment & Operations Guide

This guide covers every deployment path for the Club Room Booking System:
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
| `AUTH_SECRET` | Yes | ≥ 32-char random secret (`openssl rand -base64 32`) signing OTP tokens and JWT session cookies |
| `CRON_SECRET` | Yes | Random secret (`openssl rand -hex 24`) protecting `/api/cron/sync` |
| `DEMO_MODE` | Yes | `false` in production; `true` for local sandbox |
| `GOOGLE_SERVICE_ACCOUNT_EMAIL` | Yes | Service Account email with **Editor** access to the Sheet & private Drive folder |
| `GOOGLE_PRIVATE_KEY` | Yes | Service Account private key (keep `\n` escaped in env vars) |
| `GOOGLE_SPREADSHEET_ID` | Yes | Spreadsheet ID from `https://docs.google.com/spreadsheets/d/<ID>/edit` |
| `GOOGLE_DRIVE_PHOTOS_FOLDER_ID` | Yes | Private Drive folder ID for inspection photos & uploaded Rules PDF |
| `NUKI_API_TOKEN` | Optional | Bearer token from [web.nuki.io](https://web.nuki.io) → Menu → API (omit to run Nuki in dry-run/disabled mode) |
| `NUKI_SMARTLOCK_ID` | Optional | Numeric lock ID found via `npm run nuki:list` |
| `EMAIL_PROVIDER` | Yes | `resend` (recommended), `smtp` (Gmail App Password / any SMTP), or `console` (dev) |
| `EMAIL_FROM` | Yes | Sender header, e.g. `"מועדון הדיירים <noreply@yourdomain.com>"` |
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
6. Put the Google credentials in your local `.env.local` temporarily and bootstrap all **7 tabs** (`Residents`, `Bookings`, `Settings`, `PhotoCheckpoints`, `InspectionPhotos`, `Texts`, `AuditLog`):
   ```bash
   npm run sheet:init
   ```
7. Open the `Residents` tab in your Google Sheet and replace the placeholder row with your real committee admin(s) and residents (`status = active`).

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
   - `disabled` — disables smart lock API calls.

### Step 3: Email Delivery Setup
- **Resend (Recommended, 3,000 emails/mo free):** Verify a sender domain at [resend.com](https://resend.com), then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM`.
- **Gmail SMTP (\$0):** Enable 2FA on a building Gmail account, create a 16-char **App Password**, and set `EMAIL_PROVIDER=smtp`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`.

### Step 4: Deploy to Vercel
1. Import the GitHub repository in [Vercel](https://vercel.com/new) (Framework Preset: **Next.js** — auto-detected).
2. Add all production environment variables from the table above (with `DEMO_MODE=false` and `NEXT_PUBLIC_APP_URL=https://<your-domain>`).
   - **Tip for `GOOGLE_PRIVATE_KEY`:** Paste the entire key including `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----`. The loader automatically converts literal `\n` sequences to newlines.
3. Click **Deploy**.

### Step 5: Automated Cron (`/api/cron/sync`)
[`vercel.json`](../vercel.json) defines a cron schedule (`*/15 * * * *`) calling `/api/cron/sync`.
- **Vercel Pro:** Runs automatically every 15 minutes with `Authorization: Bearer $CRON_SECRET`.
- **Vercel Hobby (\$0/month):** Vercel Hobby limits built-in crons to once per day. If Vercel rejects the 15-minute schedule on Hobby:
  1. Change `vercel.json` schedule to `"0 6 * * *"` (daily cleanup), **or** remove `crons` from `vercel.json`, **and**
  2. Set up a free external cron job (e.g., [cron-job.org](https://cron-job.org) or a GitHub Actions scheduled workflow) hitting:
     ```bash
     curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://<your-domain>/api/cron/sync
     ```
     every **15 minutes** for timely post-booking check-out reminders and 24h Nuki app invites.

### Step 6: Post-Deploy Verification Checklist
1. Open `https://<your-domain>/login` and sign in as your committee admin email — verify the 6-digit OTP email arrives.
2. Open `/admin`:
   - Confirm the Nuki lock health bar shows online status & battery (if enabled).
   - Open **תקנון PDF ונקודות צילום** and upload your building's real Rules PDF.
   - Review/customize photo checkpoints and any Hebrew wording under **טקסטים**.
   - Click **הרץ סנכרון ותזכורות** to verify `/api/cron/sync` returns HTTP `200`.
3. Create a test booking from `/`, confirm the Rules PDF displays, check the confirmation email + `.ics` attachment + Nuki PIN, test uploading a Before photo, and cancel the test booking to verify instant Nuki revocation.
4. Install as a PWA on mobile:
   - **iOS Safari:** Share → **Add to Home Screen**.
   - **Android Chrome:** Menu → **Install App**.

---

## Path D: Self-Hosted Node.js / VPS / Docker

```bash
git clone https://github.com/GreatWiz/clubroom-booking.git
cd clubroom-booking
npm ci
# Configure .env.local with DEMO_MODE=false and all production keys
npm run build
PORT=3000 npm run start
```

Put Nginx or Caddy in front with HTTPS (required for `Secure` session cookies and PWA installation), and add a system `crontab` entry running every 15 minutes:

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
| Residents see old Rules PDF after upload | Upload sets a fresh `rules_pdf_file_id` and `/api/rules-pdf` sends `Cache-Control: no-store`; refresh the page. |
