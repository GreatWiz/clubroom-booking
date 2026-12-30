# Testing Guide (Unit, Integration & Playwright E2E)

The project maintains two complementary test suites:

| Suite | Tool | Directory | Command | What It Verifies |
| :--- | :--- | :--- | :--- | :--- |
| **Unit & Service Tests** | Vitest | `tests/*.test.ts` | `npm test` | Pure business logic, booking validation (2h–24h, overnight, buffers, quota, DST), Nuki PIN rules, HMAC OTP verification, externalized text merging, and full booking + Nuki + Photo Wizard + Cron service lifecycle (`InMemoryRepo`). |
| **Full-Stack Browser E2E** | Playwright | `e2e/*.spec.ts` | `npm run test:e2e` | Real Chromium/Chrome browser driving the live Next.js app (`DEMO_MODE=true`) end-to-end: RTL layout, OTP login cookies, 2h–24h & overnight booking creation, Rules PDF inline + HTTP verification, conflict rejection, Before/After Photo Wizard uploads + image streaming, and Admin Console (Rules PDF upload/remove, live editable Texts, duration settings). |

---

## Running Unit & Service Tests (Vitest)

```bash
npm test
```

Current Vitest test files (`tests/`):
- `tests/rules.test.ts` — 2h min, 24h max, rolling overnight bookings, cross-midnight overlap + 15m turnover buffer, 1 ongoing order per apartment + 2-day short-notice free-room exception + admin override, timezone UTC conversion, photo completion statuses, time range formatting.
- `tests/usage-stats.test.ts` — Per-apartment usage & abuse monitoring (30d/90d/allTime windows, cancellations, late cancellations < 24h, short-notice hoarding, photo issues, abuse flags, `ApartmentStats` sheet rows, formula-safe CSV export).
- `tests/booking-service.test.ts` — End-to-end service lifecycle: create booking → Nuki PIN issuance → Before wizard uploads → post-booking reminder cron → overdue alert cron → expired Nuki cleanup; plus scheduled `app_invite` flow, cancellation revocation, and persisted `ApartmentStats` updates.
- `tests/nuki-pin.test.ts` — Nuki Keypad PIN constraints (6 digits, 1–9 only, never starts with `12`, deduplication, 20-char auth label cap).
- `tests/otp.test.ts` — Stateless HMAC-SHA256 OTP generation, signature-first decoding, constant-time verification, wrong code rejection, expiration.
- `tests/login-flow.test.ts` — OTP abuse controls: per-identifier cooldown/hour/day (also for unknown identifiers), decoy tokens indistinguishable from real ones, per-IP limits, global daily cap, per-code attempt limit, resident lockout, single-use and superseded codes.
- `tests/config.test.ts` — Fail-closed production config (`parseConfig`): rejects missing/weak/placeholder secrets, implicit `DEMO_MODE`, public demo without `ALLOW_PUBLIC_DEMO`, missing shared rate-limit store, `RATE_LIMITS_DISABLED`; dev fallbacks only outside production.
- `tests/security.test.ts` — `MemoryRateLimitStore` TTL/caps, `consume`/`checkLimit`, distributed lock, image magic-byte detection (SVG/HTML rejected), PDF detection, HTML escaping in notifications.
- `tests/helpers/in-memory-repo.ts` — Shared `InMemoryRepo` (`DataRepository` test double) used by service and login-flow tests.
- `tests/booking-service.test.ts` also contains a **security guards** block: approve/reject only `pending`, approval overlap re-check, cancel state checks, photo upload window, `suspendResidentAccess`.
- `tests/texts.test.ts` — Externalized text defaults, live override merging, placeholder interpolation.
- `tests/registry-palgate.test.ts` — Resident Registry, committee-only approval governance, multi-gate PalGate fan-out, quotas, drift audit, proof purge retry, and Club Room photo-ready alerts.
- `tests/setup-helpers.test.ts` — Setup wizard validation, Service Account JSON parsing, `.env` escaping round-trips, secret hygiene, `findProductionConfigProblems` parity, and Nuki lock discovery.
- `tests/sheet-init.test.ts` — Shared 12-tab Google Sheet bootstrapper idempotency, 15-col `Residents` seeding, placeholder replacement, and admin apartment seeding.
- `tests/sheet-archive.test.ts` — Yearly Sheet archive cutoff math, hardware/privacy/dispute/resource-loan holdbacks, redacted SHA-256 backup verification (including `ResourceLoans` pickup & return PIN redaction), sanitized `--json` output, fault injection, and idempotency.
- `tests/resource-rules.test.ts` — Chair Lending & Fridge Use O(N log N) sweep-line peak capacity math, overdue unreturned chair retention, Club Room chair reservation subtraction, fridge kosher/rules validation, and bidirectional Nuki pickup/return collision rules.
- `tests/resource-service.test.ts` — Shared booking/resource lock serialization under concurrency, Nuki OFF default vs ON JIT pickup/return PIN issuance & revocation, reverse Club Room booking PIN revocation, resident suspension handling, and cron sync.
- `tests/palgate-token.test.ts` — PalGate Linked-Device AES-128-ECB `x-bt-token` derivation against verified golden KAT vectors (`tokenType` 0/1/2), 11/12-digit phone encoding, input validation, phone masking, and secret scrubbing.
- `tests/palgate-sync.test.ts` — Disconnected PalGate sync planner (dual-relay `output1`/`output2` union, `PUT` vs `DELETE` safety, crash-recovery `reconcile_sheet_only`, read-only ghosts, immutable admin self-lockout shield, intercom/plate exclusion), `LivePalGateClient` pagination/SSRF/401/no-`openGate` checks, `DEMO_MODE` network kill-switch, HMAC `planToken` tamper/expiry/replay/TOCTOU `409` enforcement, bulk-delete circuit breaker, batched Sheets checkpointing, and consolidated resident email.

---

## Running Browser E2E Tests (Playwright)

```bash
npm run test:e2e
```

### How E2E Execution Works ([`playwright.config.ts`](../playwright.config.ts))
1. **Deterministic Seed:** [`e2e/global-setup.ts`](../e2e/global-setup.ts) clears `.demo-data/` before the suite starts so every run begins from a clean, reproducible demo state.
2. **Dedicated Server:** Playwright starts a dedicated Next.js server on `http://127.0.0.1:3100` with `DEMO_MODE=true` and `RATE_LIMITS_DISABLED=true` (so repeated logins across specs don't hit OTP cooldowns; rate limits are covered by unit tests). It's isolated from any local `npm run dev` on port `3000`.
3. **Browser Auto-Detection:** `playwright.config.ts` automatically uses a system Chromium/Chrome binary (`/usr/bin/google-chrome` or `/usr/bin/chromium`) if available, or `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`, or Playwright's bundled Chromium (`npx playwright install chromium`).
4. **Sequential Execution:** `workers: 1` avoids cross-test interference on the shared `.demo-data/store.json` file.

### E2E Test Specs (`e2e/`)
- `e2e/resident-booking.spec.ts` — Unauthenticated home check (RTL + `2–24` + active-order rule), OTP login flow (`noa@oakwood.house`), Rules PDF iframe & `GET /api/rules-pdf` verification, checkbox gating, 2h–24h quick-pick duration chips (`24 שעות` overnight), Nuki PIN confirmation, next-day calendar continuation (`המשך מהיום הקודם`), overlap conflict rejection, `/bookings` card inspection, booking cancellation; plus verifying `dana@oakwood.house` (with an ongoing booking) is blocked >2 days out yet allowed to book a free slot within 2 days forward.
- `e2e/photo-wizard.spec.ts` — Full guided Before (`לפני`) photo upload across all required checkpoints (with resident note) → completion screen → After (`אחרי`) wizard verifying Before-photo reference image loads via `/api/photos/[photoId]` (zero Google Drive UI) → completing all After steps → verifying completion badges on `/bookings`.
- `e2e/registry-portal.spec.ts` — Building Hub (`/`), Resident Registry (`/register`, phone-only parking without license plates), My Apartment (`/apartment`), Committee Approvals, and PalGate/Intercom Provisioning Queue.
- `e2e/palgate-sync.spec.ts` — Disconnected Admin PalGate Sync end-to-end across Computer (`1280×800`) and Phone (`390×844`): approving resident request updates Sheets only → Admin Preview shows `הוספה`/`הסרה`/read-only ghosts/protected admin → Confirm & Apply updates simulator + Sheets → Re-preview confirms 0 pending changes and ghost untouched.
- `e2e/resource-lending.spec.ts` — Building Hub Resources card, `/resources` Chair Lending & Fridge Use with kosher tag + rules confirmation, `/bookings` visibility, Admin `ציוד ומקרר` 1-tap return tracking, and optional Nuki temporary PIN toggle in Settings.
- `e2e/security.spec.ts` — Security headers, anonymous admin/cron access denied, OTP response leaks no destination, SVG and spoofed-JPEG uploads rejected, admin cookie can't call cron via GET, admin can't change own role, suspending a resident kills their existing session.
- `e2e/admin-console.spec.ts` — Committee admin login (`admin@oakwood.house`), Nuki lock health bar, uploading a custom Rules PDF & verifying `GET /api/rules-pdf` serves the uploaded bytes, removing & restoring the PDF, live editing a UI string (`home.title`) in the **טקסטים** tab & verifying it updates `/` immediately, resetting texts to default, inspecting the **סטטיסטיקה ובקרה** tab (KPI cards, per-apartment table, 30d/90d/All switcher, Audit Log), and updating/verifying duration & active-order / 2-day window settings.
- `e2e/responsive-ux.spec.ts` — Cross-device acceptance check across **Computer (`1280×800`)**, **Phone (`390×844`)**, and **Narrow Phone (`360×800`)** viewports over all public, resident, and committee routes: zero horizontal overflow, RTL direction, desktop vs. mobile navigation switching, modal viewport bounds, above-the-fold streamlined Resources form, collapsed secondary panels, and single-row horizontally scrollable Admin tabs on phone.

---

## Guidelines for Agents Adding Tests
1. **Pure logic / edge cases** (validation, date/time math, formatters, serializers) → add unit tests in `tests/`.
2. **User-facing flows, modals, forms, uploads, permissions** → add or extend Playwright tests in `e2e/`.
3. **Before finishing any task**, run the full quality gate:
   ```bash
   npm test && npm run typecheck && npm run lint && npm run test:e2e && npm run build:pages
   ```
