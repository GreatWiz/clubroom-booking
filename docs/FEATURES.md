# Feature Specifications & Design Decisions

This document details every feature in the Club Room Booking System, its UX flow, implementation files, and invariants that future changes must preserve.

---

## 1. Passwordless Resident & Admin Login
- **Files:** [`src/app/login/page.tsx`](../src/app/login/page.tsx), [`src/lib/auth/otp.ts`](../src/lib/auth/otp.ts), [`src/lib/auth/session.ts`](../src/lib/auth/session.ts), [`src/lib/auth/login-flow.ts`](../src/lib/auth/login-flow.ts), [`src/lib/auth/guards.ts`](../src/lib/auth/guards.ts), `/api/auth/*`.
- **Flow:**
  1. Resident enters their registered email or phone number (matched against `Residents` tab; only `status = active` allowed).
  2. Server generates a 6-digit OTP, emails it (or returns `demoCode` in `DEMO_MODE=true`), and returns a stateless HMAC-SHA256 `challengeToken` (10-minute TTL).
  3. Resident enters the 6-digit code → server verifies with constant-time comparison and sets a 30-day `HttpOnly` JWT cookie (`clubroom_session`).
- **Abuse protection (see [`login-flow.ts`](../src/lib/auth/login-flow.ts)):**
  - Unknown emails/phones get the same response as registered ones (decoy token that never verifies), so nobody can probe who lives in the building. The OTP subtitle therefore says "if registered".
  - A resend button with a 60-second countdown; at most 1 code/minute, 5/hour, 10/day per email/phone, and 20/hour per network. A building-wide daily cap alerts admins once if hit.
  - 5 attempts per code, then a new code is needed; 10 wrong codes/hour locks the account for 15 minutes. Codes are single-use and requesting a new code invalidates the previous one.
  - Deactivating a resident in the sheet/console logs them out on their next request (sessions are re-validated against the sheet every request).
- **Design Rationale:** Residents do not need a Google account or password, and committees control access solely by editing the `Residents` tab.

---

## 2. Calendar & 2h–24h Booking Slots (with Overnight Support)
- **Files:** [`src/app/page.tsx`](../src/app/page.tsx), [`src/lib/bookings/rules.ts`](../src/lib/bookings/rules.ts), [`src/lib/bookings/service.ts`](../src/lib/bookings/service.ts), [`src/app/api/bookings/route.ts`](../src/app/api/bookings/route.ts).
- **Slot & Duration Rules:**
  - Default schedule is 24/7 (`open_hour = 00:00`, `close_hour = 24:00`), **minimum slot 2 hours** (`120` min), **maximum slot 24 hours** (`1440` min), stepping by `slot_minutes` (`30` min).
  - Supports **same-day** (`14:00–18:00`), **full calendar day** (`00:00–24:00`), and **rolling overnight 24-hour** bookings (e.g., Friday `18:00` → Saturday `18:00` via `end_date`).
  - If an admin narrows `open_hour`/`close_hour` (e.g. `08:00`–`23:00`), `is24HourSchedule()` returns `false` and bookings are strictly bounded to same-day operating hours.
- **Ordering Modal UX:**
  - Single clear CTA path on the calendar: pick date → inspect that day's schedule → tap **הזמן ל-\<date\>**.
  - Selecting Start Time dynamically populates End Time with every valid option from `min_duration_minutes` to `max_duration_minutes`, clearly marking next-day end times with `למחרת` and duration in hours.
  - One-tap quick duration pills (`2 שעות`, `4 שעות`, `8 שעות`, `24 שעות`) select common lengths instantly.
  - Optional `stage = booking` photo checkpoints render inside the modal if configured by admins.
- **Multi-Day Calendar Visibility:**
  - Bookings that continue past midnight (`bookingContinuesToNextDay()`) render a calendar dot and schedule entry on **both** `date` (`18:00–18:00 (+יום)`) and `date + 1` (`המשך מהיום הקודם · עד 18:00`), so residents browsing the next day immediately see occupancy.
- **Overlap & Fair-Use Rules:**
  - Overlap check compares UTC instants with `buffer_before_minutes` and `buffer_after_minutes` (`15` min each), catching cross-midnight collisions automatically.
  - Wall-clock duration (`dayDiff * 1440 + endMin - startMin`) is used for min/max checks so DST transitions (23h/25h days) do not reject valid 24-hour slots.
  - **1 ongoing order per apartment (`max_active_bookings_per_apt`, default `1`):** Counts `pending` or `confirmed` bookings for the same apartment whose `end_iso > now`. Completed, cancelled, rejected, or finished bookings do not block new orders. Admins (`role = admin`) bypass the limit.
  - **2-day free-room exception (`short_notice_window_days`, default `2`):** If the room is free and the requested start time is within `short_notice_window_days` forward from `now`, any resident may book it even if their apartment already holds an ongoing order. Setting `short_notice_window_days = 0` disables the exception.

---

## 3. Admin-Uploadable Rules PDF Before Booking Agreement
- **Files:** [`src/app/api/rules-pdf/route.ts`](../src/app/api/rules-pdf/route.ts), [`public/sample-rules.pdf`](../public/sample-rules.pdf), [`src/app/page.tsx`](../src/app/page.tsx), [`src/app/admin/page.tsx`](../src/app/admin/page.tsx).
- **Flow:**
  - A starter Hebrew RTL PDF (`public/sample-rules.pdf`) is bundled out of the box so the feature works immediately.
  - Admins upload/replace a custom PDF (max 5 MB, validated by `%PDF-` header / MIME) under **תקנון PDF ונקודות צילום** in `/admin`. Files are stored privately via `PhotoStorageAdapter`.
  - Removing the PDF sets `rules_pdf_enabled = false`, gracefully falling back to plain-text `settings.rules_markdown`.
  - Inside the booking modal, residents see a toggleable inline PDF viewer (`iframe.pdf-frame`) **and** a **"פתיחה במסך מלא"** link (important for multi-page viewing on mobile iOS Safari) directly above the required `#accept-rules` checkbox. The confirm button stays disabled until checked, and the server enforces `accepted_rules === true`.

---

## 4. Automated Step-by-Step Before & After Photo Wizard
- **Files:** [`src/components/PhotoWizardView.tsx`](../src/components/PhotoWizardView.tsx), [`src/app/wizard/page.tsx`](../src/app/wizard/page.tsx), [`src/app/bookings/[id]/wizard/[stage]/page.tsx`](../src/app/bookings/[id]/wizard/[stage]/page.tsx), [`src/lib/client/image-compress.ts`](../src/lib/client/image-compress.ts).
- **Design Goals:**
  - Zero resident exposure to Google Drive — residents use a guided mobile walkthrough (`Step 1 of N`) with a large camera capture target (`capture="environment"`) plus gallery fallback.
  - Images are compressed client-side on a `<canvas>` (max `1600px`, JPEG quality `0.8`, ~150–300 KB) before upload to stay fast on cellular networks and within Drive/serverless payload limits.
  - During the **After (`אחרי`)** stage, each checkpoint automatically displays the resident's matching **Before (`לפני`)** photo above the camera button (*"כך המקום נראה בכניסה — השוו למצב זה"*).
  - Optional resident note field lets residents report pre-existing damage/mess on check-in.
  - `computePhotoCompletionStatus()` automatically updates `before_photos_status` / `after_photos_status` (`not_started` → `partial` → `complete`).
  - On `/bookings`, cards highlight only the next needed stage (`Before` primary until complete, then `After` accent).

---

## 5. Nuki Smart Lock Integration
- **Files:** [`src/lib/nuki/client.ts`](../src/lib/nuki/client.ts), [`src/lib/nuki/pin.ts`](../src/lib/nuki/pin.ts), [`scripts/list-nuki-locks.ts`](../scripts/list-nuki-locks.ts).
- **Supported Modes (`settings.nuki_mode`):**
  1. **`keypad_pin` (Recommended, `type: 13`):**
     - Generates a unique 6-digit PIN obeying Nuki Keypad rules (`generateNukiPin()`): digits `1–9` only (no `0`), never starts with `12`, unique among active lock authorizations.
     - Access window spans `[start_iso - buffer_before_minutes, end_iso + buffer_after_minutes]`.
     - Authorization label is capped at 20 characters (`formatNukiAuthName()`, e.g., `Apt4B 12-10 18:00`).
  2. **`app_invite` (`type: 0`):**
     - Because Nuki app invite links expire 48 hours after creation, bookings further than **36 hours** away are marked `nuki_status = scheduled` and automatically issued by `/api/cron/sync` within 36h of start.
  3. **`disabled`:** Skips Nuki API calls (`nuki_status = not_required`).
- **Lifecycle & Resilience:**
  - Cancellation or admin rejection immediately calls `revokeAccess(nuki_auth_id)`.
  - Failed provisions set `nuki_status = failed`, alert committee admins, and expose a 1-click **"הנפק קוד מחדש"** retry button in `/admin` (`POST /api/admin/retry-key/[id]`).
  - `/api/cron/sync` revokes authorizations >24 hours after `end_iso` (`nuki_status = cleaned_up`) so the lock never hits its 100/200 entry hardware cap.
  - Admin Console displays live lock online status, battery percentage, active code count, and mode.

---

## 6. Post-Booking Reminders, Notifications & Cron Sync
- **Files:** [`src/lib/notifications/router.ts`](../src/lib/notifications/router.ts), [`src/lib/notifications/email.ts`](../src/lib/notifications/email.ts), [`src/lib/notifications/ics.ts`](../src/lib/notifications/ics.ts), [`src/lib/notifications/whatsapp.ts`](../src/lib/notifications/whatsapp.ts), [`src/app/api/cron/sync/route.ts`](../src/app/api/cron/sync/route.ts).
- **Email + Calendar Invite:** Confirmations include the Nuki PIN/instructions, direct Photo Wizard links, and an attached `.ics` calendar file (also downloadable from `/bookings` via `/api/bookings/[id]/ics`).
- **Cron Sync (`runScheduledSync()` in `src/lib/bookings/service.ts`):**
  1. Issues scheduled `app_invite` keys within 36h of `start_iso`.
  2. Sends **Post-Booking Reminder** at `end_iso + post_booking_reminder_minutes` if `after_photos_status !== 'complete'` and `!post_booking_reminder_sent`.
  3. Marks confirmed bookings `completed` once `now > end_iso + buffer_after_minutes`.
  4. Flags `after_photos_status = overdue` and emails committee admins once `now >= end_iso + photo_overdue_minutes`.
  5. Cleans up expired Nuki authorizations >24h past `end_iso`.
  6. Refreshes the persisted `ApartmentStats` summary tab.
- **Pluggable WhatsApp:** `src/lib/notifications/whatsapp.ts` supports `disabled`, `meta_cloud`, or `webhook` (for a future self-hosted WhatsApp bridge).

---

## 7. Externalized Editable Texts
- **Files:** [`config/texts.he.json`](../config/texts.he.json), [`src/lib/i18n/texts.ts`](../src/lib/i18n/texts.ts), [`src/components/TextsContext.tsx`](../src/components/TextsContext.tsx), [`src/app/api/texts/route.ts`](../src/app/api/texts/route.ts).
- **Two-Layer System:**
  1. Static defaults live in `config/texts.he.json` with `{placeholder}` interpolation (`formatText()`).
  2. Live overrides stored in the Google Sheet `Texts` tab (or `localStorage` in static demo) are merged via `mergeTexts(overrides)`.
  - Both client components (`useTexts().t(key, vars)`) and server validation (`validateBookingCandidate(..., texts)`) use the merged dictionary, so edits in `/admin` → **טקסטים** take effect immediately with zero code deploys.

---

## 8. Committee Console (`/admin`)
Organized into 6 tabs in [`src/app/admin/page.tsx`](../src/app/admin/page.tsx):
1. **הזמנות (`overview`):** Pending approval queue (Approve/Reject), failed Nuki retry queue, full booking list with jump-to-photos button.
2. **סטטיסטיקה ובקרה (`stats`):** Usage & abuse monitoring dashboard ([`src/lib/stats/usage-stats.ts`](../src/lib/stats/usage-stats.ts)) with 30d / 90d / All-Time switcher, building KPI cards, per-apartment table (active now, bookings, short-notice bookings, cancellations, late cancellations < 24h, hours booked, overdue/flagged photos), automatic abuse flags (`frequent_cancellations`, `late_cancellations`, `short_notice_heavy`, `high_usage`, `photo_issues`), formula-safe CSV export, and recent Audit Log stream. Also persisted to the `ApartmentStats` Google Sheet tab after bookings, cancellations, and cron runs.
3. **צילומים (`inspections`):** Side-by-side Before vs. After photo comparison per checkpoint with `תקין` / `דווח בעיה` review verdicts.
4. **תקנון PDF ונקודות צילום (`rules_photos`):** Upload/replace/preview/remove Rules PDF + add/edit/toggle/remove configurable photo checkpoints.
5. **טקסטים (`texts`):** Searchable live editor for every key in `config/texts.he.json` with one-click reset to defaults.
6. **הגדרות ודיירים (`settings`):** Building name, Nuki mode, min/max duration (hours), max active bookings per apartment, short-notice free-room window (days), reminder timing, approval & privacy toggles, and resident allowlist directory.
