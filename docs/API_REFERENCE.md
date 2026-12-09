# HTTP API Reference

All backend routes live under `src/app/api/**`. Every client component calls them via [`apiFetch()`](../src/lib/client/api.ts), which routes to real HTTP in server mode or to [`handleStaticDemoApi()`](../src/lib/client/static-demo.ts) in static GitHub Pages builds.

> **Important for Agents:** Whenever you add or modify an API route called by the frontend, update [`src/lib/client/static-demo.ts`](../src/lib/client/static-demo.ts) to keep the GitHub Pages interactive preview in sync.

---

## Authentication Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/auth/me` | Public | — | `{ authenticated, demoMode, buildingName, resident? }` |
| `POST /api/auth/request-otp` | Public | `{ identifier: string }` (email or E.164 phone) | `200 { ok, challengeToken, channel, maskedDestination, demoCode? }` (returns generic success without token if unknown in prod; `404` in demo) |
| `POST /api/auth/verify-otp` | Public | `{ challengeToken: string, code: string }` (6 digits) | `200 { ok, resident, token }` + sets `HttpOnly` `clubroom_session` cookie |
| `POST /api/auth/logout` | Public | — | `200 { ok: true }` + clears `clubroom_session` cookie |

---

## Bookings & Calendar Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/bookings` | Public (enriched if signed in) | — | `{ settings, calendar: PublicCalendarEvent[], myBookings: Booking[], checkpoints: PhotoCheckpoint[] }` |
| `POST /api/bookings` | Resident | `{ date, end_date?, start_time, end_time, event_title?, guests_count, accepted_rules }` | `201 { ok: true, booking }` or `400`/`409 { error }` (localized Hebrew message) |
| `PATCH /api/bookings/[id]` | Admin | `{ action: 'approve' \| 'reject', admin_notes? }` | `200 { ok: true, booking }` (approving provisions Nuki key; rejecting revokes if needed) |
| `DELETE /api/bookings/[id]` | Owner or Admin | — | `200 { ok: true, booking }` (cancels booking, revokes Nuki auth, notifies owner) |
| `GET /api/bookings/[id]/ics` | Owner or Admin | — | `200 text/calendar` downloadable `.ics` invite |

---

## Photo Wizard & Binary Media Routes

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/bookings/[id]/photos?stage=before\|after\|booking` | Owner or Admin | Query `stage` | `{ booking, stage, checkpoints, photos }` |
| `POST /api/bookings/[id]/photos` | Owner or Admin | `multipart/form-data`: `file` (image ≤ 8 MB), `checkpoint_id`, `stage`, `resident_note?` | `201 { ok: true, photo, photoUrl, booking }` |
| `GET /api/photos/[photoId]` | Owner or Admin | — | `200 image/jpeg\|png\|webp` streamed privately (`Cache-Control: private, max-age=3600`) |
| `PATCH /api/photos/[photoId]` | Admin | `{ admin_review_status: 'pending' \| 'ok' \| 'issue_flagged' }` | `200 { ok: true, photo }` |

---

## Rules PDF, Checkpoints & Externalized Texts

| Method & Path | Auth | Request | Response |
| :--- | :--- | :--- | :--- |
| `GET /api/rules-pdf` | Public | — | `200 application/pdf` (`Content-Disposition: inline`) — streams admin-uploaded PDF or falls back to `public/sample-rules.pdf`; `404` if disabled |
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
| `GET /api/admin/overview` | Admin | — | `{ demoMode, spreadsheetUrl, settings, residents, bookings, checkpoints, photos, auditLogs, lockHealth }` |
| `PATCH /api/admin/overview` | Admin | `{ type: 'settings', settings }` or `{ type: 'resident', resident }` | `200 { ok: true, settings \| resident }` |
| `POST /api/admin/retry-key/[id]` | Admin | — | `200 { ok: true, booking }` (retries failed Nuki key issuance and emails resident) |
| `GET` / `POST /api/cron/sync` | `Bearer <CRON_SECRET>` or Admin session | — | `200 { ok: true, summary: CronSyncSummary }` |
