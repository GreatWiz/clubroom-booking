# HTTP API Reference

All backend routes live under `src/app/api/**`. Every client component calls them via [`apiFetch()`](../src/lib/client/api.ts), which routes to real HTTP in server mode or to [`handleStaticDemoApi()`](../src/lib/client/static-demo.ts) in static GitHub Pages builds.

> **Important for Agents:** Whenever you add or modify an API route called by the frontend, update [`src/lib/client/static-demo.ts`](../src/lib/client/static-demo.ts) to keep the GitHub Pages interactive preview in sync.

---

## Authentication Routes

> Every authenticated route re-reads the resident row from the sheet on each request (`src/lib/auth/guards.ts`): deactivated residents are treated as signed out and role changes apply immediately. `429` responses include `Retry-After`.

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/auth/me` | Public | — | `{ authenticated, demoMode, buildingName, resident? }` |
| `POST /api/auth/request-otp` | Public (rate-limited) | `{ identifier: string }` (email or E.164 phone) | `200 { ok, challengeToken, channel, resendAfterSeconds, demoCode? }` — identical shape for unknown identifiers (decoy token that never verifies), so registration can't be probed. `429 { error, retryAfterSeconds }` + `Retry-After` on cooldown (1/min, 5/h, 10/day per identifier; 20/h, 50/day per IP). Delivery happens after the response. |
| `POST /api/auth/verify-otp` | Public (rate-limited) | `{ challengeToken: string, code: string }` (6 digits) | `200 { ok, resident, token }` + sets `HttpOnly` `clubroom_session` cookie. `401` invalid/expired/used/superseded code (also for inactive residents); `429` after 5 tries per code or 10 failures/hour per resident (15-min lock). Codes are single-use; a newer code invalidates older ones. |
| `POST /api/auth/logout` | Public | — | `200 { ok: true }` + clears `clubroom_session` cookie |

---

## Bookings & Calendar Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/bookings` | Public (enriched if signed in) | — | `{ settings, calendar: PublicCalendarEvent[], myBookings: Booking[], activeResources: PublicResourceLoanEvent[], myResourceLoans: ResourceLoan[], checkpoints: PhotoCheckpoint[] }` (`Cache-Control: private, no-store`) |
| `POST /api/bookings` | Resident (max 5 created/day) | `{ date, end_date?, start_time, end_time, event_title?, guests_count, accepted_rules }` | `201 { ok: true, booking }` or `400`/`409 { error }` (localized Hebrew message; automatically revokes colliding neighbor resource Nuki PINs) |
| `PATCH /api/bookings/[id]` | Admin | `{ action: 'approve' \| 'reject', admin_notes? }` | `200 { ok: true, booking }` (only `pending` bookings; locked via shared `'booking'` lock; approve re-checks overlap, provisions Nuki key, and revokes colliding neighbor resource PINs) |
| `DELETE /api/bookings/[id]` | Owner or Admin (max 10 cancels/day) | — | `200 { ok: true, booking }` (only `pending`/`confirmed`; cancels booking, revokes Nuki auth, notifies owner) |
| `GET /api/bookings/[id]/ics` | Owner or Admin | — | `200 text/calendar` downloadable `.ics` invite |

---

## Shared Resources (Chair Lending & Fridge Use) Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/resources` | Public (enriched if signed in) | — | `{ settings, availability: { chairsAvailableNow, chairsTotal, fridgeAvailableNow, fridgeTotal }, activeLoans: PublicResourceLoanEvent[], clubroomBusy: PublicCalendarEvent[], myLoans: ResourceLoan[] }` (`Cache-Control: private, no-store`; PINs & `admin_notes` gated/stripped for non-entitled callers) |
| `POST /api/resources` | Resident with `clubroom_enabled` (max 4/apt/day) | `{ resource_type: 'chairs' \| 'fridge', quantity?, kosher_tag?, pickup_date, pickup_time, return_date, return_time, notes?, accepted_fridge_rules?, apartment? }` | `201 { ok: true, loan, warnings, clubroomOverlaps }` or `400`/`403`/`409`/`429 { error, clubroomOverlaps? }` (uses shared `'booking'` lock + sweep-line peak capacity math; optional Nuki PINs default OFF) |
| `PATCH /api/resources/[id]` | Same apartment (`clubroom_enabled`) or Admin (max 8/apt/day) | `{ action: 'cancel', reason? }` or `{ action: 'mark_returned', return_note? }` | `200 { ok: true, loan }` (revokes any active/scheduled Nuki PINs, restores stock, notifies committee; `409` if already closed) |

---

## Photo Wizard & Binary Media Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/bookings/[id]/photos?stage=before\|after\|booking` | Owner or Admin | Query `stage` | `{ booking, stage, checkpoints, photos }` |
| `POST /api/bookings/[id]/photos` | Owner or Admin (30/h, 120/day) | `multipart/form-data`: `file` (JPEG/PNG/WebP verified by magic bytes, ≤ 4 MB), `checkpoint_id`, `stage` (`before`/`after`), `resident_note?` | `201 { ok: true, photo, photoUrl, booking }`; `400` for other file types (SVG/HTML rejected); non-admins only until 48h after booking end |
| `GET /api/photos/[photoId]` | Owner or Admin | — | `200 image/jpeg\|png\|webp` streamed privately (`Cache-Control: private, max-age=3600`, `nosniff`, sandbox CSP; unknown types served as attachment) |
| `PATCH /api/photos/[photoId]` | Admin | `{ admin_review_status: 'pending' \| 'ok' \| 'issue_flagged' }` | `200 { ok: true, photo }` |

---

## Rules PDF, Checkpoints & Externalized Texts

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/rules-pdf` | Public | — | `200 application/pdf` (`Content-Disposition: inline`) — streams admin-uploaded PDF or falls back to `public/sample-rules.pdf`; `404` if disabled. Cached `public, max-age=300` with ETag; 30 req/min per IP |
| `POST /api/rules-pdf` | Admin | `multipart/form-data`: `file` (`application/pdf`, ≤ 5 MB, `%PDF-` header checked) | `200 { ok: true, settings }` |
| `DELETE /api/rules-pdf` | Admin | — | `200 { ok: true, settings }` (sets `rules_pdf_enabled: false`) |
| `GET /api/checkpoints` | Public | — | `{ checkpoints: PhotoCheckpoint[] }` |
| `PUT /api/checkpoints` | Admin | `{ checkpoints: PhotoCheckpoint[] }` | `200 { ok: true, checkpoints }` |
| `GET /api/texts` | Public | — | `{ texts, overrides, defaults }` (`texts` = `mergeTexts(overrides)`) |
| `PUT /api/texts` | Admin | `{ texts: Record<string, string> }` | `200 { ok: true, texts, overrides }` (stores only diff vs defaults) |
| `DELETE /api/texts` | Admin | — | `200 { ok: true, texts: defaults, overrides: {} }` |

---

## Committee Admin & Scheduled Cron Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/admin/overview` | Admin | — | `{ demoMode, spreadsheetUrl, settings, residents, bookings, resourceLoans, resourceCounts: { active, overdue }, checkpoints, photos, auditLogs, lockHealth, stats: { last30d, last90d, allTime }, registryCounts }` |
| `PATCH /api/admin/overview` | Admin | `{ type: 'settings', settings }` or `{ type: 'resident', resident }` | `200 { ok: true, settings \| resident, revokedBookings? }`. `400` if an admin changes their own role/status. Deactivating a resident ends their sessions immediately, cancels upcoming bookings/future loans, revokes all Nuki PINs, and holds already-started unreturned loans for committee recovery. |
| `POST /api/admin/retry-key/[id]` | Admin | — | `200 { ok: true, booking }` (retries failed Nuki key issuance and emails resident) |
| `GET /api/cron/sync` | `Bearer <CRON_SECRET>` only | — | `200` (or `207` on partial sub-sync failure) `{ ok, summary: { ..., resourceNukiIssued, resourceNukiCleanedUp, resourceOverdueAlertsSent } }` |
| `POST /api/cron/sync` | `Bearer <CRON_SECRET>`, or active Admin session + same-origin request | — | `200`/`207 { ok, summary }`; `403` cross-site |
