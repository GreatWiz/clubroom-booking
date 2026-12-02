# Club Room Booking System — Setup & Deployment Guide

This guide walks you through running the app locally, testing the static GitHub Pages interactive preview, setting up the Google Sheet + private photo storage folder, connecting Nuki Smart Lock, and deploying for **\$0/month** on Vercel.

> **GitHub Pages vs. Vercel:** GitHub Pages hosts static HTML/CSS/JS only (no server-side API routes or secrets), so the GitHub Pages deployment (`npm run build:pages`) runs an interactive browser-local preview using `localStorage`. When you are ready to connect real Google Sheets, private Google Drive storage, Nuki Smart Lock, and automated Email reminders across all building residents, deploy this same repo to **Vercel Hobby (\$0/month)** (Section 5).

---

## 1. Try It Instantly Locally (Demo Mode — Zero Credentials Required)

```bash
cp .env.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000`. With `DEMO_MODE=true`:
- Pre-seeded demo accounts are ready:
  - **Admin:** `admin@oakwood.house` or `+972501111111` (Apt `1A`)
  - **Resident:** `dana@oakwood.house` or `+972502222222` (Apt `4B`)
  - **Resident:** `omer@oakwood.house` or `+972503333333` (Apt `7C`)
- OTP login codes are logged cleanly in your terminal **and** shown in a dev-mode helper banner so you can test end-to-end in seconds.
- Bookings, Nuki temporary keys, Before/After wizard photos, and Audit logs persist locally under `.demo-data/` until you switch `DEMO_MODE=false`.

---

## 2. Set Up Google Sheets & Private Photo Storage (\$0/month)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a project (e.g., `clubroom-booking`).
2. Enable two APIs:
   - **Google Sheets API**
   - **Google Drive API**
3. Go to **IAM & Admin → Service Accounts → Create Service Account** (e.g., `clubroom-bot`).
4. Open the created Service Account → **Keys → Add Key → Create new key (JSON)**.
   - Copy `client_email` into `GOOGLE_SERVICE_ACCOUNT_EMAIL`.
   - Copy `private_key` into `GOOGLE_PRIVATE_KEY` (keep `\n` intact inside quotes).
5. Create a blank **Google Sheet** in your building's Google Drive and copy its ID from the URL into `GOOGLE_SPREADSHEET_ID`.
   - Click **Share** on the Sheet and invite `GOOGLE_SERVICE_ACCOUNT_EMAIL` as **Editor**.
6. Create a private **Google Drive Folder** (e.g., `Club Room Inspection Photos`), copy its folder ID from the URL into `GOOGLE_DRIVE_PHOTOS_FOLDER_ID`, and share it with `GOOGLE_SERVICE_ACCOUNT_EMAIL` as **Editor**.
   - **Important:** Keep this folder private! Residents never open Drive — the app streams photos securely inside the Photo Wizard and Admin Review screens.
7. Run the one-command bootstrap script to create all 6 tabs, headers, default building rules, and starter photo checkpoints:
   ```bash
   npm run sheet:init
   ```
8. Open the `Residents` tab in your Google Sheet and add your building's residents (with at least one row having `role = admin`).

---

## 3. Connect Nuki Smart Lock (Optional — Supports Both Keypad PIN & App Invite)

1. Make sure your Nuki Smart Lock is online (via built-in Wi-Fi on Pro/Ultra/Go or a Nuki Bridge) and activated for **Nuki Web** in the Nuki mobile app.
2. Sign in to [web.nuki.io](https://web.nuki.io) → **Menu → API → Generate API Token**.
3. Grant the permissions:
   - View Smart Locks
   - Manage Smart Lock Authorizations
   - View Account Users *(only needed if using `app_invite` mode)*
4. Paste the token into `NUKI_API_TOKEN`.
5. Run the helper script to list your locks and find your numeric Smart Lock ID:
   ```bash
   npm run nuki:list
   ```
6. Paste the `smartlockId` into `NUKI_SMARTLOCK_ID`.
7. In your Google Sheet's `Settings` tab, set `nuki_mode` to:
   - `keypad_pin` — generates a unique 6-digit Keypad PIN per booking (requires a paired Nuki Keypad; no app needed for residents).
   - `app_invite` — generates a time-limited Nuki App invite (automatically scheduled 24h before the booking so the 48h invite link never expires early).
   - `disabled` — disables smart lock calls while keeping full booking + photo wizard features.

---

## 4. Configure Email Delivery (\$0/month)

- **Option A — Resend (Recommended, 3,000 emails/mo free):**
  Set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY=re_...`, and `EMAIL_FROM="Club Room <noreply@yourdomain.com>"`.
- **Option B — Gmail SMTP (Free with any Gmail account):**
  Create a Google **App Password** on your building's Gmail account, then set `EMAIL_PROVIDER=smtp`, `SMTP_USER=yourbuilding@gmail.com`, and `SMTP_PASS=<16-char app password>`.

### Adding WhatsApp Later (Pluggable Adapter)
`src/lib/notifications/whatsapp.ts` already implements the `WhatsAppAdapter` interface supporting:
- `WHATSAPP_PROVIDER=meta_cloud` (official Meta WhatsApp Business Cloud API), or
- `WHATSAPP_PROVIDER=webhook` (forward JSON payloads `{ to, text, type }` to your own self-hosted WhatsApp bot / old-phone bridge).

---

## 5. Deploy to Vercel (\$0/month)

1. Push the repository to GitHub and import it in [Vercel](https://vercel.com).
2. Add the environment variables from `.env.local` (with `DEMO_MODE=false` and your production `NEXT_PUBLIC_APP_URL`).
3. `vercel.json` configures the automated cron job (`/api/cron/sync`) to:
   - Issue scheduled Nuki App Invites 24 hours before booking start
   - Send Check-In Photo Wizard links at booking start
   - Send **Post-Booking Reminders** right as a booking ends (with a 1-tap Check-Out Photo Wizard link)
   - Send overdue After-Photo nudges & alert admins if still incomplete
   - Clean up expired Nuki authorizations daily so the Smart Lock never hits its 100/200 entry cap
4. Residents can open the deployed URL on iPhone (Safari → Share → **Add to Home Screen**) or Android (Chrome → **Install App**) to use it as a full-screen PWA.
