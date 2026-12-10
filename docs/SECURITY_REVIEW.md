# Security & Privacy Review — Club Room Booking

_Reviewed revision: `86561c7` (main). **Remediation status: see [§7](#7-remediation-status).** Scope: `src/app/api/**`, `src/lib/{auth,bookings,storage,notifications,nuki,sheets,client}/**`, `src/lib/config.ts`, `next.config.ts`, `vercel.json`, static Pages build. Method: code review and live probing of a local demo server (`DEMO_MODE=true`, port 3200, stopped afterwards; `.demo-data/` restored from backup). No source, test or config files were changed._

---

## 1. Scope & threat model

This is a small app for a single building. Its "crown jewels" are: **(a) the club-room door PINs** (physical access), **(b) residents' personal data** (names, apartment numbers, emails, phone numbers, inspection photos), **(c) the committee's admin powers** (allowlist, approvals, settings), and **(d) the operator's free-tier budgets** (Resend's 100/day & 3,000/month email limit, Gmail SMTP's ~500/day, Google Sheets' ~60 reads/min per service account, Drive storage, Vercel Hobby bandwidth, Nuki keypad slots, which max out at 100 or 200 codes).

Realistic attackers:

| Attacker | Has | Wants |
| :--- | :--- | :--- |
| **Random internet bot / script kiddie** | The public URL, the public GitHub repo (and its default secrets) | Free admin access, spam relay, knocking the app offline |
| **Annoyed neighbour** (a valid resident) | A normal resident session, booking IDs from the public calendar | To harass another resident (code bombing, lockout), take more than their share of slots, peek at others' data, escalate to admin |
| **Ex-resident / removed committee member** | An old 30-day JWT cookie, door PINs they were emailed earlier | To keep admin powers or door access after being removed |
| **Someone with a resident's phone or email for a few minutes** | The OTP inbox | To take over the account, book the room, get a door PIN |
| **Curious outsider** | Phone numbers or emails of people they know | To find out whether a given person lives in the building |

Compliance-only items (GDPR checklists, privacy policies, generic HTTPS advice) are left out on purpose.

---

## 2. Summary

| ID | Title | Severity | Who is harmed | Effort to exploit |
| :--- | :--- | :--- | :--- | :--- |
| SEC-01 | Publicly known default `AUTH_SECRET` / `CRON_SECRET` are silently accepted in production → anyone can forge an admin session | **Critical** (if env var unset) | All residents (PII, door PINs), committee | Trivial (one script, no account) |
| SEC-02 | Admin role is trusted from the 30-day JWT and never re-checked → a removed or suspended admin keeps full admin rights and can re-promote themselves | **High** | Committee, all residents | Trivial for an ex-admin |
| SEC-03 | OTP "bombing": no per-IP limit, no cooldown, in-memory per-instance limits → harasses residents, burns the email quota, locks residents out of login | **High** | Targeted residents, every resident (quota DoS), operator | Trivial (curl loop) |
| SEC-04 | Stored XSS: resident can upload `image/svg+xml` "photos", which are served inline from the app origin (Drive storage) → admin account takeover | **High** | Committee, all residents' data & PINs | Low (resident account + one link to an admin) |
| SEC-05 | OTP brute force: attempt limits are in-memory & per-instance; challenge tokens are not single-use | Medium | Any resident (account takeover → door PIN) | Medium (noisy, probabilistic) |
| SEC-06 | Resident enumeration: request-otp response shape (and timing) differs for registered vs. unregistered identifiers; phone lookups leak a masked email | Medium | Residents' privacy | Trivial |
| SEC-07 | Fail-open config: `DEMO_MODE` auto-enables when `GOOGLE_SPREADSHEET_ID` is missing; `EMAIL_PROVIDER` defaults to `console` → `demoCode` returned to anyone, OTPs and PINs written to logs | Medium | Committee/residents of a misconfigured deployment | Trivial once misconfigured |
| SEC-08 | Suspending or removing a resident does not revoke their future door PINs; suspended sessions can still read PINs | Medium | Building (physical access) | Trivial for the ex-resident |
| SEC-09 | Nuki authorizations can be orphaned and never revoked (empty `authId`, swallowed reject errors, retry overwrites) → live PINs after cancellation, slot exhaustion | Medium | Building security, operator (lock slots) | Low (happens on its own; can be provoked) |
| SEC-10 | Double booking and quota bypass across serverless instances (in-process mutex + 15 s per-instance cache) | Medium | Residents (two parties holding valid PINs for the same slot) | Low (parallel requests) |
| SEC-11 | Unauthenticated amplification: `GET /api/rules-pdf` fetches up to 5 MB from Drive on every request; cold instances hit Sheets → quota and bandwidth exhaustion | Medium | Everyone (availability), operator (cost) | Trivial (curl loop) |
| SEC-12 | No per-user limits on photo uploads or booking create/cancel churn; retaken photos leave orphan Drive files | Medium | Everyone (Drive full / Sheets quota), operator | Low (resident account) |
| SEC-13 | No security headers (`nosniff`, CSP, `frame-ancestors`): no defence in depth for SEC-04/18; same-site clickjacking | Low | Committee | Medium |
| SEC-14 | Cron endpoint: state-changing GET reachable with a Lax cookie (CSRF), secret compared non-constant-time | Low | Residents (spurious reminders) | Low |
| SEC-15 | Unbounded in-memory tracker maps; attempts are counted before the signature check → memory-exhaustion DoS on long-lived servers | Low | Everyone (availability, self-hosted) | Low |
| SEC-16 | HTML injection in notification emails (admin-controlled fields); CSV/formula injection if sheets are exported | Low | Residents (phishing-looking mail), committee | Requires admin / export |
| SEC-17 | Booking lifecycle gaps: approve skips the overlap re-check; approve/retry work on cancelled bookings | Low | Residents (double booking, unexpected PIN) | Requires admin mistake |
| SEC-18 | Rules PDF upload skips the documented `%PDF-` magic-byte check | Low | Residents viewing the PDF | Requires admin account |

**Totals:** 1 Critical, 3 High, 8 Medium, 6 Low.

---

## 3. Detailed findings

### SEC-01 — Default `AUTH_SECRET` / `CRON_SECRET` silently accepted → forged admin sessions
- **Severity:** Critical (conditional on the operator not overriding the env var, which is a common Vercel mistake, especially since `.env.example` ships the same value)
- **Affected interaction:** every authenticated request; the `/admin` console; OTP challenges; `/api/cron/sync`
- **Evidence:**
  - `src/lib/config.ts:5-9`
    ```ts
    AUTH_SECRET: z.string().min(16).default('dev-only-secret-replace-with-32-plus-char-random-string'),
    CRON_SECRET: z.string().default('dev-cron-secret-replace-in-production'),
    ```
    Both values are public in the repo (and repeated in `.env.example`). Nothing refuses to start in production.
  - `src/lib/auth/session.ts:35-50` accepts any HS256 token signed with that key. Admin routes check only `session.role` and never look up the resident (`src/app/api/admin/overview/route.ts:47`).
  - **Live proof** (demo server started with the default secret). I forged a JWT `{resident_id:"ATTACKER", role:"admin"}` with Node's `crypto` and sent it as `Authorization: Bearer`:
    ```
    GET /api/admin/overview → 200
    residents: admin@oakwood.house +972501111111, dana@oakwood.house +972502222222, omer@oakwood.house +972503333333
    PINs: BK-20270110-461A=522377, BK-20261213-DEMO2=739154, BK-20261210-DEMO1=482917
    GET /api/cron/sync  (Bearer dev-cron-secret-replace-in-production) → 200 {"ok":true,...}
    ```
- **Attack scenario:**
  1. A bot finds the deployment (Vercel URL, a link shared in the building WhatsApp group, or the GitHub README).
  2. It signs `{role:'admin'}` with the published default secret.
  3. It calls `GET /api/admin/overview` and gets every resident's name, apartment, email and phone, plus **every active door PIN**.
  4. It calls `PATCH /api/admin/overview {type:'resident', ...}` to add itself as an active resident or admin, then books the room and gets its own working PIN.
  5. The same secret also lets it mint OTP challenges for any `resident_id` (`createOtpChallenge` uses `AUTH_SECRET`).
- **Impact:** Full compromise: physical access to the club room, a leak of the whole resident directory, and takeover of the committee console.
- **Recommended fix (minimal):**
  - `src/lib/config.ts`: remove both `.default(...)` values. Add a `superRefine`: if `NODE_ENV === 'production'` and `GITHUB_PAGES !== 'true'`, require `AUTH_SECRET.length >= 32`, `CRON_SECRET.length >= 24`, and reject any value that contains `dev-only`, `replace`, or equals the `.env.example` value. Throw at boot so the deploy fails loudly.
  - `.env.example`: change the values to empty placeholders (`AUTH_SECRET=` with the `openssl rand -base64 32` hint).
  - Optional hardening: pin `algorithms: ['HS256']` in `jwtVerify` and add `issuer`/`audience` claims.
- **Suggested test:** `tests/config.test.ts`: with `NODE_ENV=production` and `AUTH_SECRET` unset or equal to the old default, `getConfig()` throws. With a 32+ char random value it passes. Same for `CRON_SECRET`.

---

### SEC-02 — Role trusted from a 30-day JWT; removed or suspended admins keep (and can restore) admin rights
- **Severity:** High
- **Affected interaction:** every admin action (approve/reject, cancel any booking, resident allowlist, settings, texts, rules PDF, photo review, retry key, manual cron), plus resident reads of bookings, photos and ICS
- **Evidence:**
  - `src/lib/auth/session.ts:7` sets `SESSION_MAX_AGE_SECONDS = 30 days`. `:24` embeds `role` in the token. `:43` returns `payload.role` as-is. Logout only clears the cookie (`src/app/api/auth/logout/route.ts:6-14`), so the token stays valid.
  - Admin checks that read only the JWT role: `admin/overview/route.ts:47,95`, `admin/retry-key/[id]/route.ts:11`, `bookings/[id]/route.ts:50`, `photos/[photoId]/route.ts:51`, `checkpoints/route.ts:29`, `texts/route.ts:23,62`, `rules-pdf/route.ts:51,105`, `cron/sync/route.ts:12`. `bookings/[id]/route.ts:56-57` loads the admin row but checks neither `role` nor `status`.
  - Only `/api/auth/me`, `POST /api/bookings`, `POST photos` and `verify-otp` re-check `status === 'active'`.
  - **Live proof:** I logged in as `RES-ADMIN`, then had the committee PATCH that resident to `role:"resident", status:"suspended"`:
    ```
    /api/auth/me with old token          → {"authenticated":false,...}   (UI looks logged out)
    /api/admin/overview with old token   → 200                            (API still admin)
    PATCH resident RES-ADMIN role=admin,status=active with old token → 200
    /api/auth/me                         → authenticated:true, role:"admin"  (self-restored)
    ```
- **Attack scenario:** A committee member is voted out or moves away. The committee sets them to `suspended` in the sheet. The ex-member's phone still holds the cookie (or the `token` returned by `verify-otp`). For 30 days they can read every resident's PII and PINs, cancel neighbours' bookings, and re-promote themselves at any time, which in practice makes the access permanent. A stolen phone or a shared family laptop gives the same result.
- **Impact:** The committee cannot revoke access. That is also the precondition for the "ex-resident" threat.
- **Recommended fix:**
  1. In `src/lib/auth/session.ts`, add `requireResident()` and `requireAdmin()` helpers. Each verifies the JWT, then calls `repo.findResidentById()` (already cached for 15 s) and requires `status === 'active'`; `requireAdmin()` also requires `role === 'admin'` **from the sheet**. Return the fresh `Resident`. Replace every `session.role` check listed above with these helpers, including the GET routes for bookings, ICS, photos and the photo stream, and `GET /api/bookings` (`myBookings` and `isAdmin`).
  2. Add revocation: a `sessions_valid_after` ISO column in `Residents` (or reuse `notes`). Reject tokens whose `iat` is older than it. Set it automatically whenever role or status changes in `PATCH /api/admin/overview`.
  3. Shorten the JWT to 7 days with sliding renewal in `/api/auth/me`.
  4. Prevent self-demotion/promotion loops: in `PATCH /api/admin/overview`, forbid an admin from changing their own `role`/`status`.
- **Suggested test:** Vitest route test: sign a token for an admin, change the repo row to `status:'suspended'` (or `role:'resident'`), and assert that `GET/PATCH /api/admin/overview`, `PATCH /api/bookings/[id]`, `PUT /api/texts` and `GET /api/cron/sync` all return 403. Playwright: admin logs in in context A; context B suspends them; reloading `/admin` in A shows the access-denied state.

---

### SEC-03 — OTP bombing / email-quota exhaustion / targeted login lockout
- **Severity:** High
- **Affected interaction:** login (`POST /api/auth/request-otp`); every email the system sends (OTP, confirmation with PIN, cancellations, admin alerts)
- **Evidence:**
  - `src/lib/auth/otp.ts:17-18,21,33-42`: the only limit is 5 requests per identifier per 15 minutes, stored in a module-level `Map`. That works out to **480 emails/day per victim per instance**. The `Map` is per serverless instance and empties on cold start or redeploy.
  - There is no per-IP limit, no global budget, and no minimum gap between codes (5 can be sent back to back).
  - `src/app/api/auth/request-otp/route.ts:28-33`: the limit is checked **before** the resident lookup and also counts the victim's own attempts, so an attacker can keep a real resident permanently at `429`.
  - `src/lib/notifications/router.ts:39-44`: every code is emailed and, if WhatsApp is enabled, also sent as a paid WhatsApp message.
  - **Live proof:** 6 consecutive requests for `+972503333333` returned `200 ×5`, then `429` (single local instance). Each 200 sends a real email in production.
- **Attack scenarios:**
  1. **Harassment:** the neighbour runs `while true; do curl -d '{"identifier":"victim@gmail.com"}' …/api/auth/request-otp; sleep 180; done`. The victim gets an email every 3 minutes, all day, from the building's sender address.
  2. **Quota DoS:** the attacker cycles through the residents' identifiers (see SEC-06). Resend's free tier stops at **100 emails/day**, and Gmail SMTP may suspend the building account for spam-like volume. After that, **nobody can log in**, and booking confirmations carrying the PIN fail silently, because `sendEmail` returns `{sent:false}` and nobody checks.
  3. **Lockout:** 5 requests every 15 minutes for the victim's email keeps the victim at "Too many code requests" exactly when they try to log in.
- **Impact:** Direct harm to residents (spam, being locked out), a building-wide outage of login and PIN delivery, and potential suspension of the operator's mail account or WhatsApp charges.
- **Recommended fix** (persistent store; in-memory cannot work on Vercel):
  - Add a tiny rate-limit module `src/lib/auth/rate-limit.ts` backed by **Upstash Redis / Vercel KV** (`@upstash/ratelimit`, free tier is plenty). If no external dependency is wanted, use a `RateLimits` tab in Google Sheets, read and written only on `request-otp`/`verify-otp` (low volume). Keep the in-memory map only as a fallback in demo mode.
  - Limits on `request-otp`. Key on `sha256(normalizedIdentifier)` so raw PII is not stored as keys:
    - **per identifier:** max **1 code / 60 s**, **5 / hour**, **10 / day**;
    - **per IP** (`x-forwarded-for` first hop / `x-real-ip` on Vercel): **10 / hour**, **30 / day**;
    - **global circuit breaker:** e.g. **80 OTP emails/day** (below Resend's 100/day free cap), so OTP floods cannot starve booking-confirmation emails. Alert admins once when it trips.
  - Return the **same 200 generic response** when limited (do not reveal the limit per identifier). Only count toward the per-identifier bucket for *existing* residents, and apply the per-IP bucket first, so a stranger cannot lock out a resident cheaply.
  - Optionally add Cloudflare Turnstile after 3 requests from one IP. (Implementing it is fine. Bypassing someone else's is not.)
- **Suggested test:** Unit tests on `rate-limit.ts` with fake time: 2nd request within 60 s is blocked; 6th within an hour is blocked; 11th within a day is blocked; IP bucket blocks the 11th distinct identifier from one IP. Route test: `sendLoginOtpNotification` is called at most once for 5 rapid requests.

---

### SEC-04 — Stored XSS via SVG "photo" upload → admin account takeover
- **Severity:** High (production Drive storage; the local demo storage is not affected)
- **Affected interaction:** Photo Wizard upload (`POST /api/bookings/[id]/photos`); viewing a photo (`GET /api/photos/[photoId]`)
- **Evidence:**
  - `src/app/api/bookings/[id]/photos/route.ts:67`: `if (!file.type.startsWith('image/'))` trusts the client-declared MIME type, so `image/svg+xml` passes. The content is never checked.
  - `src/lib/bookings/service.ts:385-392` passes `mimeType: params.mimeType` to storage. `src/lib/storage/adapter.ts:100-102` uploads to Drive with that MIME type, and `:112-123` reads it back from Drive metadata.
  - `src/app/api/photos/[photoId]/route.ts:37-42` serves it with `Content-Type: file.mimeType`, inline, on the app origin, with no `nosniff`, CSP or `Content-Disposition`.
  - **Live proof:** as resident `dana`, I uploaded `<svg …><script>alert(document.domain)</script></svg>` with `type=image/svg+xml`. Result: `{"ok":true,"photo":{"photo_id":"PHO-B60846E8",…}}`. The demo adapter re-labels it `image/jpeg` (`adapter.ts:39-47`), so the demo is safe. The Drive adapter keeps the declared type.
- **Attack scenario:**
  1. A resident uploads `evil.svg` (type `image/svg+xml`) as a "before" photo of their own booking and receives `photoUrl: /api/photos/PHO-XXXX`.
  2. They message the committee: "Look at the damage I found: https://club.example/api/photos/PHO-XXXX".
  3. The admin opens it. It is a top-level GET, so the SameSite=Lax cookie is sent and the owner/admin check passes. The SVG's script runs on the app origin.
  4. The script calls `fetch('/api/admin/overview')` (all PII and PINs) and `PATCH /api/admin/overview {type:'resident', resident:{…, role:'admin'}}` for the attacker, or reads the Bearer `token` returned by `verify-otp` if the app stores it anywhere.
- **Impact:** A resident becomes a permanent admin (see SEC-02) and exfiltrates every PIN and the full resident directory.
- **Recommended fix:**
  - In the upload route: accept only `image/jpeg`, `image/png`, `image/webp`, and check the magic bytes (`FF D8 FF`, `89 50 4E 47 0D 0A 1A 0A`, `RIFF....WEBP`). Derive the stored MIME type from the magic bytes, not from `file.type`.
  - In `GET /api/photos/[photoId]`: if the stored MIME type is not in that allowlist, respond with `application/octet-stream` and `Content-Disposition: attachment`. Always add `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; img-src 'self'; sandbox`.
  - Same headers for `GET /api/rules-pdf`.
- **Suggested test:** Route test: an upload with `type=image/svg+xml`, or a JPEG MIME with a non-JPEG body, returns 400. A stored row with `mimeType=image/svg+xml` is served as an `attachment` with `nosniff`. Playwright: the upload input rejects an `.svg` file with a friendly error.

---

### SEC-05 — OTP brute-force limits are in-memory and per-instance; challenge is not single-use
- **Severity:** Medium
- **Affected interaction:** `POST /api/auth/verify-otp`
- **Evidence:**
  - `src/lib/auth/otp.ts:19,22,87-91`: max 5 attempts per challenge, counted in a module-level `Map` keyed by signature. The count resets on cold start or redeploy and is not shared across instances.
  - `otp.ts:122`: `attemptTracker.delete(sig)` on success. The token is never marked used, so it stays valid for its full 10-minute TTL (`otp.ts:16`).
  - **Live proof:** the same `challengeToken + code` verified 3 times in a row: `200, 200, 200`. Each call minted a fresh 30-day session.
  - The code space is `randomInt(100000, 1000000)` = 900,000 (`otp.ts:58`).
- **Attack scenario:** The attacker requests a challenge for the victim; the response returns the token to the requester, `request-otp/route.ts:62-64`. They fire 5 guesses, request a new challenge, and repeat. On a single instance, with 5 challenges × 5 guesses per 15 minutes, that is 2,400 guesses/day ≈ **0.27%/day, ~8%/month**. Firing the guesses concurrently across N warm instances multiplies the rate by N, and cold starts reset the counters. Success gives a resident session, which means the attacker can book the room and receive a door PIN. (The victim does receive many emails, so it is noisy.) The lack of single-use also means a token+code captured once (shared screen, proxy logs) can be replayed for 10 minutes.
- **Impact:** Probabilistic account takeover leading to physical access.
- **Recommended fix** (same store as SEC-03):
  - Add a random `jti` to the challenge body (`createOtpChallenge`). Track `otp:attempts:<jti>` with **max 5** and `otp:used:<jti>` (TTL = token expiry). Reject reuse after success.
  - Store `otp:latest:<residentId> = jti`, so a new request invalidates older challenges and only one challenge is live per resident.
  - Per resident: **10 failed verifications per hour → lock verification for 15 minutes** and email the resident "someone is trying to sign in". Per IP: **30 failed verifications per hour**.
  - Optionally shorten the TTL to 5 minutes.
- **Suggested test:** Unit: after a successful verify, the same token returns `invalid/used`. The 6th wrong attempt returns `rate_limited` even after `resetOtpRateLimits()` (proves persistence when using a fake KV). An older challenge is rejected once a newer one is issued.

---

### SEC-06 — Registered-resident enumeration (phone/email) and masked-email leak
- **Severity:** Medium (privacy)
- **Affected interaction:** login form
- **Evidence:**
  - Production, unknown or suspended identifier: `request-otp/route.ts:52-55` returns `{ok:true, message:"If this email…"}` with no `challengeToken`.
  - Production, known identifier: `:62-69` returns `{ok:true, challengeToken, channel, maskedDestination:"d***@oakwood.house"}`.
  - Timing: the known path awaits `sendLoginOtpNotification` (an SMTP/Resend round trip, hundreds of ms); the unknown path returns immediately.
  - Demo: unknown → **404** with a hint listing valid accounts (live: `{"error":"Resident not found in demo directory. Try admin@oakwood.house…"} [HTTP 404]`).
  - `maskedDestination` for a **phone** lookup reveals the first letter and domain of that resident's email.
- **Attack scenario:** An ex-partner or stalker types a known phone number and learns whether the person lives in the building, plus their email initial and provider (useful for phishing). A script can sweep phone numbers too, because there is no per-IP limit (SEC-03). The enumeration also supplies the target list for SEC-03 bombing.
- **Impact:** Residency disclosure; targeting for harassment or phishing.
- **Recommended fix:** In `request-otp/route.ts`, always return the identical shape `{ok:true, challengeToken, channel:'email', maskedDestination:null}`. For unknown identifiers, return a decoy token from `createOtpChallenge('__none__')` that can never verify, because `verify-otp` looks up the resident and fails. Send the email after responding using `after()` from `next/server`, so timing is equal. Drop `maskedDestination`, or echo a mask of the *input* instead of the stored email. Keep the 404 hint only when `DEMO_MODE && NODE_ENV !== 'production'`.
- **Suggested test:** Route test: responses for a known and an unknown identifier have identical keys and status. Mock the email sender with a 500 ms delay and assert the response time is under 100 ms for both.

---

### SEC-07 — Fail-open configuration: auto `DEMO_MODE`, `console` email → `demoCode` returned to anyone; OTPs/PINs in logs
- **Severity:** Medium
- **Affected interaction:** login; all notifications
- **Evidence:**
  - `src/lib/config.ts:10-18`: if `DEMO_MODE` is unset, it becomes `true` whenever `GOOGLE_SPREADSHEET_ID` is empty (typo, missing in the "Production" Vercel environment, etc.).
  - `config.ts:25`: `EMAIL_PROVIDER` defaults to `console`.
  - `request-otp/route.ts:68`: `demoCode` is returned when `DEMO_MODE && EMAIL_PROVIDER === 'console'`. Live: `"demoCode":"694153"`.
  - `/api/auth/me` advertises `demoMode:true` to anonymous callers (live).
  - `email.ts:28-32` prints the full text body, including OTPs and **Nuki PINs** (`router.ts:60`), to stdout, i.e. Vercel logs.
- **Attack scenario:** A deployment missing one env var looks like it works. The committee onboards real residents through `/admin`. Anyone who reads the 404 hint logs in as `admin@oakwood.house`, gets the code from the response, and owns the console and all onboarded PII. Separately, with `DEMO_MODE=false` but `EMAIL_PROVIDER` forgotten, residents never receive codes or PINs, and everyone with Vercel log access sees them.
- **Impact:** A silently insecure or non-functional production deployment. Real Nuki is not called in demo mode (`nuki/client.ts:334-338`), which caps the damage.
- **Recommended fix:** In `config.ts`, when `NODE_ENV === 'production'`, never auto-enable demo mode (require `DEMO_MODE` to be set explicitly). If `DEMO_MODE=true` in production, require `ALLOW_PUBLIC_DEMO=true` for intentional public demos. Refuse `EMAIL_PROVIDER=console` when `DEMO_MODE=false`. In `email.ts`, redact 6-digit sequences in console output unless `DEMO_MODE`. Show a red "DEMO MODE — not for real residents" banner in `/admin` when `demoMode` is true.
- **Suggested test:** `tests/config.test.ts`: `NODE_ENV=production`, no `DEMO_MODE`, no spreadsheet → throws. `DEMO_MODE=false` with `EMAIL_PROVIDER=console` → throws.

---

### SEC-08 — Suspended or removed residents keep working door PINs (and can still read them)
- **Severity:** Medium
- **Affected interaction:** admin suspends or removes a resident; the resident's existing bookings
- **Evidence:**
  - `PATCH /api/admin/overview` (`admin/overview/route.ts:122-140`) only upserts the row. No booking or Nuki side effects.
  - Bookings can sit up to `max_advance_days = 60` ahead (`types.ts:135`), and a keypad PIN is provisioned **at creation time** (`service.ts:82-98`).
  - `GET /api/bookings` (`bookings/route.ts:55-59`) returns `myBookings`, including `nuki_access_code`, for any valid JWT without a status check (see SEC-02).
- **Attack scenario:** A tenant is evicted or a resident is suspended for misconduct. They made two bookings for next month before that. Their PINs, already emailed and visible in the app, keep opening the club room during those windows. The committee believes suspension cut them off.
- **Impact:** Unwanted physical access to a shared space.
- **Recommended fix:** In `admin/overview/route.ts`, when status changes from `active` to anything else, call a new `suspendResidentAccess(residentId)` in `service.ts`. It cancels or flags their future `confirmed`/`pending` bookings, calls `revokeAccess` for each `nuki_auth_id`, writes an audit log entry, and alerts admins. Also apply SEC-02's `requireResident()` to `GET /api/bookings`, so suspended sessions stop receiving PINs. Longer term, issue keypad PINs lazily (see SEC-09) so that fewer live PINs exist at any time.
- **Suggested test:** Service test with the mock Nuki client: create a future booking, then suspend the resident, and assert `revokeAccess` was called and the booking is no longer `confirmed`/`issued`.

---

### SEC-09 — Nuki authorizations can be orphaned or never revoked (live PIN after cancel; slot exhaustion)
- **Severity:** Medium
- **Affected interaction:** booking create, cancel, reject, admin retry, cron cleanup
- **Evidence:**
  - `nuki/client.ts:285-291`: after the PUT, `findCreatedAuth` polls 4× at 1.5 s intervals. If the Nuki backend has not yet listed the auth, `authId` is `''` but the status is still `'issued'` and the PIN is emailed.
  - `service.ts:280` (cancel) and `:565` (cron cleanup) both require `booking.nuki_auth_id`, so that PIN is **never revoked or cleaned up**. The resident even gets an email saying "the temporary code was revoked" (`router.ts:194-199`).
  - Reject: `service.ts:192-197` uses `.catch(() => {})` and then sets `nuki_status: 'revoked'` even if the DELETE failed. Cron only cleans `'issued'`, so the auth leaks.
  - Retry: `service.ts:317-343` provisions a new auth and overwrites `nuki_auth_id` without revoking the old one and without checking booking status. Double-clicking "הנפק קוד מחדש" leaves two valid PINs, one of them untracked.
  - Keypad codes are issued at creation for bookings up to 60 days ahead, so active slots ≈ all future bookings + the last 24 h. Admins have no quota.
- **Attack scenario / failure mode:** A resident books, then cancels, during a slow Nuki API moment. Their PIN remains valid for the original window, and they (or whoever they shared it with) can still enter. Repeated create/cancel churn (no rate limit, SEC-12) or retry clicks leak authorizations until the keypad hits its **100 (Keypad 1) / 200 (Keypad 2)** code limit. At that point new bookings fail with `nuki_status=failed` for everybody.
- **Impact:** A physical-access control failure and a building-wide outage of door codes.
- **Recommended fix:**
  - `nuki/client.ts`: if `findCreatedAuth` returns null, throw (status `failed`), or return the PIN plus a `pending_lookup` marker. Prefix every auth name with a fixed tag (e.g. `CR-Apt4B 12-10 18:00`, still ≤ 20 chars).
  - `service.ts`: in `runScheduledSync`, add a **reconciliation step**: list lock authorizations, and for every `CR-`-tagged auth that does not match an active booking's `nuki_auth_id` (or matches by code), or whose `allowedUntilDate` < now − 1 h, call `revokeAccess`.
  - Cancel: if `nuki_auth_id` is empty but `nuki_access_code` is set, find the auth by code and revoke it.
  - Reject: only mark `revoked` on success; otherwise log `NUKI_REVOKE_FAILED`.
  - Retry: revoke any existing auth first; refuse unless `status === 'confirmed'`.
  - Provision keypad PINs lazily, e.g. in cron ≤ 48 h before start (like `app_invite` already does). That bounds live slots to roughly 2 days of bookings and limits PIN exposure.
- **Suggested test:** Service test with a mock client whose `listAuthorizations` never returns the new auth: assert the booking is `failed` (or reconciled by the next `runScheduledSync`). Reject with a failing `revokeAccess` keeps the status ≠ `revoked`. Calling retry twice leaves exactly one active mock auth.

---

### SEC-10 — Double booking and monthly-quota bypass across serverless instances
- **Severity:** Medium
- **Affected interaction:** `POST /api/bookings`
- **Evidence:**
  - `service.ts:21-37`: `withBookingLock` is an in-process promise chain, so it only serialises requests inside one Node process.
  - `google-repository.ts:30,168-175`: `listBookings()` is cached for **15 s per instance**, and `createBooking` invalidates only the local cache (`:189`).
  - `ARCHITECTURE.md` §2 acknowledges the single-instance assumption, but Vercel runs multiple instances.
- **Attack scenario:**
  1. Quota bypass: a resident with 0 of 2 monthly slots used fires 6 `POST /api/bookings` in parallel for different dates. Requests land on different instances; each reads the same stale list, passes the quota check (`rules.ts:307-325`), and appends. The result is 6 bookings, all with PINs.
  2. Accidental double booking: two neighbours book Friday 20:00 within 15 s on two warm instances. Both get `confirmed` and both get a valid PIN for the same slot.
- **Impact:** Two parties arrive at the same time with working codes; the quota can be ignored at will.
- **Recommended fix:** Inside `createBookingForResident`, read bookings **uncached** (add `listBookings({ fresh: true })`). Then either (a) take a distributed lock (Upstash `SET clubroom:booking-lock <uuid> NX PX 15000`, released in `finally`), or (b) with no new infra, verify after the write: append, re-read fresh, and if an overlapping active booking (or an over-quota condition) exists with an earlier `(created_at, booking_id)`, mark your own row `cancelled`, revoke its PIN, and return 409. Provision the PIN only after the post-write check passes.
- **Suggested test:** Service test with a repository fake that simulates two "instances" (two service calls sharing storage but each with a stale cache snapshot) running concurrently for the same slot: exactly one ends `confirmed`. Same for 3 parallel requests against a quota of 2.

---

### SEC-11 — Unauthenticated Drive/Sheets amplification (availability and cost)
- **Severity:** Medium
- **Affected interaction:** `GET /api/rules-pdf`, `GET /api/bookings`, `GET /api/auth/me`, `GET /api/texts`, `POST /api/auth/request-otp`, all public
- **Evidence:**
  - `rules-pdf/route.ts:18-29`: every anonymous request makes **two Drive API calls** (`files.get` for metadata and for media, `adapter.ts:112-119`) and streams up to 5 MB (`MAX_PDF_BYTES`, `:8`). `Cache-Control: private` means the Vercel CDN can't absorb it.
  - The other public routes read Sheets, cached only 15 s per instance (`google-repository.ts:30`). A flood spreads across fresh instances, and each cold instance re-reads the Settings, Bookings, Checkpoints, Texts and Residents tabs. Sheets allows roughly 60 read requests/min for one service account.
  - There is no per-IP throttling anywhere and no middleware/proxy.
- **Attack scenario:** `xargs -P50 curl -s …/api/rules-pdf` with a 2–5 MB committee PDF: 20,000 requests ≈ 100 GB, which is Vercel Hobby's whole monthly bandwidth. At the same time Drive and Sheets start returning 429, so logins, bookings and the cron job fail for real residents.
- **Impact:** The building's booking system goes down; the operator may be suspended or billed.
- **Recommended fix:** Serve the rules PDF with `Cache-Control: public, max-age=3600, s-maxage=86400` and an `ETag` equal to `rules_pdf_file_id` (it is public content anyway). Keep a per-instance in-memory copy keyed by file ID. Add `src/proxy.ts` (Next 16 middleware) with a per-IP limit for anonymous `/api/*` (e.g. **60 req/min/IP**, **10 req/min/IP** for `/api/rules-pdf` and `/api/auth/*`) backed by the same Upstash store. Raise the Sheets cache TTL for Settings, Checkpoints and Texts to 60 s.
- **Suggested test:** Route test: two sequential `GET /api/rules-pdf` calls trigger `readPhoto` once, and the response has `s-maxage`. Proxy unit test: the 61st request in one minute from one IP returns 429.

---

### SEC-12 — No per-user limits on photo uploads or booking churn (Drive storage, Sheets quota, Nuki)
- **Severity:** Medium
- **Affected interaction:** Photo Wizard, booking create/cancel
- **Evidence:**
  - `bookings/[id]/photos/route.ts:8,70`: up to 4 MB per request, unlimited count, any booking status (including cancelled or years-old bookings).
  - `google-repository.ts:262-287`: a retake replaces the **sheet row** but the old Drive file is never deleted (`storage/adapter.ts` has no delete). Each upload costs 2 Drive `files.list`, 1 create, a full InspectionPhotos tab read, a write, a Bookings tab read and write, and an AuditLog append.
  - Create/cancel (`service.ts:47-175, 265-315`) has no rate limit. Each cycle makes Nuki calls (PUT + 1–4 list polls, DELETE), sends 2 emails, and appends 2 Bookings/AuditLog rows.
  - API docs say "≤ 8 MB" while the code says 4 MB (minor doc drift).
- **Attack scenario:** The annoyed neighbour scripts 4 MB uploads to one checkpoint of an old booking: 3,750 uploads ≈ 15 GB, enough to fill the service account's Drive. After that, every resident's check-in/out photos fail. Alternatively, a create/cancel loop drains the Sheets write quota and the email quota (SEC-03) and leaks Nuki slots (SEC-09).
- **Impact:** Building-wide failures of photos, bookings and emails; operator cost.
- **Recommended fix:** In the photo route, allow uploads only when the booking is `confirmed`/`completed` and `now` is within `[start_iso − 2h, end_iso + 48h]`. Allow at most `(#checkpoints × 2) + 10` uploads per booking and **30 uploads/hour per resident**. When replacing a photo, `drive.files.delete(oldStorageFileId)` (add `deletePhoto` to `PhotoStorageAdapter`). Limit bookings to **5 creates and 5 cancels per resident per day** (persistent store as in SEC-03).
- **Suggested test:** Route tests: an upload to a cancelled booking returns 400; the 31st upload in an hour returns 429; on retake, the storage mock's `deletePhoto` is called with the previous ID. Service test: the 6th create in a day returns 429.

---

### SEC-13 — Missing security headers (clickjacking, MIME sniffing)
- **Severity:** Low
- **Evidence:** `next.config.ts` has no `headers()`, and there is no proxy/middleware. Live: the response for `/` has none of `X-Frame-Options`, `Content-Security-Policy`, `X-Content-Type-Options`, `Strict-Transport-Security` or `Referrer-Policy`.
- **Scenario:** Classic cross-site clickjacking is mostly blunted already: `SameSite=Lax` cookies are not sent inside a cross-site iframe, so a framed `/admin` loads logged-out. The remaining risk is same-site framing (e.g. another app on a sibling subdomain of the building's custom domain) and, more importantly, defence in depth. Without `nosniff` and a CSP, any future upload or serving mistake (SEC-04, SEC-18) becomes script execution on the app origin.
- **Fix:** In `next.config.ts` → `async headers()` for `/:path*`: `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'` (extend gradually), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000`. Skip it when `GITHUB_PAGES=true`.
- **Test:** Playwright `request.get('/')` asserts the headers are present.

### SEC-14 — Cron endpoint: CSRF-able GET with admin cookie; non-constant-time secret compare
- **Severity:** Low
- **Evidence:** `cron/sync/route.ts:6-13,15-25`: `GET` runs `runScheduledSync()` (writes plus emails) when an admin cookie is present. Lax cookies are sent on top-level GET navigations, so an `<a href>` or redirect from another site triggers it. The secret is compared with `===`. If the default `CRON_SECRET` is in use (SEC-01), anyone can trigger it (live: `200`).
- **Impact:** The job is mostly idempotent, so the effect is early reminders or completions, extra quota use, and log noise.
- **Fix:** Admin-triggered sync should be `POST` only, with an `Origin`/`Sec-Fetch-Site: same-origin` check. Keep `GET` for Vercel Cron with the Bearer secret only, compared via `crypto.timingSafeEqual`. Add a 1-minute per-instance debounce.
- **Test:** Route test: `GET` with an admin cookie and no Bearer returns 401; `POST` with `Sec-Fetch-Site: cross-site` returns 403.

### SEC-15 — Unbounded in-memory tracker maps (memory DoS on long-lived servers)
- **Severity:** Low
- **Evidence:** `otp.ts:21-22` maps are never pruned. `verifyOtpChallenge` records an attempt for any `sig` **before** checking the signature (`otp.ts:87-91`), so random `aaaa.bbbb` tokens each add a key (live: accepted, 401). `requestTracker` adds a key for any arbitrary identifier string.
- **Impact:** On the self-hosted/Docker path, millions of junk requests grow the heap until OOM.
- **Fix:** Moves to the persistent store with TTLs (SEC-03/05). Until then, check the signature first and only then count attempts. Prune entries older than the window on each call, or use a capped LRU (e.g. 10k keys).
- **Test:** Unit: 10,000 calls with random signatures leave `attemptTracker.size === 0`.

### SEC-16 — HTML injection in emails (admin-controlled fields) and CSV/formula injection on export
- **Severity:** Low
- **Evidence:** `router.ts:13-14,32,101-102,197-199,216` interpolate `building_name`, `resident.full_name`, `booking.apartment`, `reason` (= `admin_notes`) and admin-alert `details` into HTML without escaping. All of these are admin- or allowlist-controlled. Resident-controlled `event_title` and `resident_note` do **not** reach HTML emails (verified). Sheets writes use `valueInputOption: 'RAW'` everywhere (`google-repository.ts:110,152,160,186,209,…`), so formulas are not executed in the Sheet itself, but a resident's `event_title`/`resident_note` such as `=HYPERLINK("http://evil","click")` becomes live if a committee member exports to CSV and opens it in Excel.
- **Fix:** Add `escapeHtml()` in `router.ts` for every interpolated value. When serialising user strings in `schema.ts`, prefix values starting with `= + - @ \t \r` with `'`.
- **Test:** Unit: `sendBookingCancelledNotification` with `reason='<img src=x onerror=alert(1)>'` produces escaped HTML. `bookingToRow({event_title:'=1+1'})[9] === "'=1+1"`.

### SEC-17 — Booking lifecycle gaps (approve without overlap re-check; approve/retry on any status)
- **Severity:** Low
- **Evidence:** `service.ts:177-263` never re-runs `validateBookingCandidate` and never checks `booking.status`, so an admin can approve a `cancelled` or `rejected` booking (which issues a PIN) or approve two overlapping requests if they were created during a race (SEC-10). `retryNukiKey` (`:317-358`) works on cancelled bookings. `cancelBooking` (`:265-315`) re-cancels already cancelled or completed bookings and re-sends emails.
- **Fix:** Approve only `pending` and re-check overlap against confirmed bookings before provisioning. Retry only `confirmed` bookings with `nuki_status ∈ {failed, scheduled}`. Cancel only `pending`/`confirmed` bookings.
- **Test:** Service tests for each guard.

### SEC-18 — Rules PDF upload lacks the documented magic-byte check
- **Severity:** Low (admin-only)
- **Evidence:** `rules-pdf/route.ts:61-65` accepts if `type === 'application/pdf'` **or** the name ends in `.pdf`, but `API_REFERENCE.md` claims "`%PDF-` header checked". The file is always served as `application/pdf` (`:24`), so there is no XSS, but a stolen admin session (SEC-02/04) can host arbitrary content to residents.
- **Fix:** Require `buffer.subarray(0,5).toString() === '%PDF-'`. Add `nosniff` (SEC-13).
- **Test:** Route test: uploading `a.pdf` containing `<html>` returns 400.

---

## 4. Verified OK (with evidence)

- **IDOR on bookings, photos and ICS is enforced.** `bookings/[id]/route.ts:27`, `ics/route.ts:21`, `bookings/[id]/photos/route.ts:22`, `photos/[photoId]/route.ts:30` and `service.ts:275,375` compare the owner `resident_id` or require admin. Live: resident `dana` → `GET` and `DELETE /api/bookings/BK-…-DEMO2` (another resident's booking) → **403 / 403**.
- **Public calendar is anonymised.** `bookings/route.ts:28-53` hides `event_title`, name, email, phone and PIN from non-owners. The apartment is shown only when `show_apartment_on_calendar` is true (default `false`, `types.ts:139`). `myBookings` is empty for anonymous callers (live: `myBookings: 0`). `settings` exposes only building policy and a private Drive file ID.
- **OTP cryptography.** Codes come from `crypto.randomInt` (`otp.ts:58`), are stored as a salted HMAC (`otp.ts:48-50,59-61`), and the token is HMAC-signed and checked with `timingSafeEqual`, with expiry (`otp.ts:93-113`). The session is issued only if the resident is still `active` (`verify-otp/route.ts:35-38`).
- **Nuki PIN generation** uses `crypto.randomInt`, 6 digits 1–9, never `12…`, and is unique against existing lock codes (`nuki/pin.ts:17-34`; `client.ts:263-267`). The window is `[start − 15 min, end + 15 min]` (`rules.ts` `computeNukiAccessWindow`). PINs appear only in the owner's own views, emails and ICS, and in admin views (`router.ts:59-65`, `ics.ts:26-31`, `admin/page.tsx:515`). They are not in audit logs (`service.ts:145`).
- **Sheets writes use `RAW`**, so no formula execution inside the sheet (`google-repository.ts`, all `values.update/append`).
- **Local storage path traversal** is blocked: `savePhoto` sanitises with `[^a-zA-Z0-9._-]` and `readPhoto` uses `path.basename` (`adapter.ts:29,36`). Booking IDs are server-generated (`service.ts:39-43`).
- **CSRF on state-changing APIs:** the cookie is `HttpOnly; SameSite=Lax; Secure` in production (`session.ts:67-76`). All mutations are POST/PUT/PATCH/DELETE, and no CORS headers are emitted, so cross-site form posts carry no cookie and cross-origin `fetch` cannot read responses. (The cron GET exception is SEC-14.)
- **ICS injection:** `escapeIcsText` escapes `\ ; , \n` (`ics.ts:10-16`), and the filename uses a regex-validated date.
- **Rules PDF is always served as `application/pdf`**, regardless of upload metadata (`rules-pdf/route.ts:24`).
- **Static GitHub Pages demo** contains only fictional residents and PINs (`static-demo.ts:40-120`). A grep of `out/` for private key, `AUTH_SECRET`, `RESEND_API_KEY` and `NUKI_API_TOKEN` found nothing. `.env.local` and `.demo-data/` are git-ignored, and `git ls-files` shows only `.env.example`.
- **Resident-controlled text does not reach HTML emails** (`event_title` and `resident_note` are only rendered by React, which escapes them, or in the ICS, which is escaped).
- **Booking input validation:** zod schema plus `validateBookingCandidate` enforce date/time formats, past/future horizon, duration, guests and `accepted_rules` on the server (`bookings/route.ts:9-17`, `rules.ts:184-329`).

---

## 5. Prioritized fix plan

| Order | Do this | Findings closed | Effort |
| :--- | :--- | :--- | :--- |
| **1 (today)** | In production, refuse to boot with default or short `AUTH_SECRET`/`CRON_SECRET`, auto `DEMO_MODE`, or `console` email. Blank the values in `.env.example`. **Operator action now:** confirm the Vercel env has unique secrets; if not, rotate `AUTH_SECRET` (this logs everyone out, which is intended). | SEC-01, SEC-07 | ~1 h |
| **2** | `requireResident()`/`requireAdmin()` helpers that re-read the Residents row; replace every `session.role` check; add `sessions_valid_after`; block self role changes. | SEC-02 (and part of SEC-08) | ~2–3 h |
| **3** | Photo uploads: MIME allowlist plus magic bytes; serve non-images as attachments; `nosniff` and sandbox CSP on media routes. Add global security headers. | SEC-04, SEC-13, SEC-18 | ~1–2 h |
| **4** | Add Upstash/Vercel KV (or a `RateLimits` sheet tab) and implement: OTP 1/60 s, 5/h, 10/day per identifier; 10/h per IP; global daily cap; single-use `jti`; 5 attempts per challenge; 15-minute lock after 10 failures; identical response shape for unknown identifiers with the email sent via `after()`. | SEC-03, SEC-05, SEC-06, SEC-15 | ~4–6 h |
| **5** | Nuki hygiene: fail on missing `authId`, `CR-` name prefix plus a cron reconciliation sweep, honest reject/retry handling, revoke on suspension, lazy keypad-PIN issuance ≤ 48 h before start. | SEC-08, SEC-09, SEC-17 | ~4 h |
| **6** | Booking concurrency: fresh reads inside the critical section, plus a KV lock or post-write conflict check; provision the PIN only after the check passes. | SEC-10 | ~2–3 h |
| **7** | Cost/abuse guards: cache the rules PDF at the CDN; per-IP proxy limits on anonymous `/api/*`; upload window and count limits plus Drive cleanup on retake; booking churn limits; longer Settings/Texts cache. | SEC-11, SEC-12 | ~3–4 h |
| **8** | Polish: cron POST-only plus constant-time compare; HTML-escape email fields; CSV-safe serialisation; fix doc drift (8 MB vs 4 MB, `%PDF-` claim, single-instance mutex note). | SEC-14, SEC-16 | ~1–2 h |

> After items 1–4, add the suggested Vitest/Playwright cases to CI (`.github/workflows/e2e.yml`) so these regressions cannot return silently.

---

## 6. Abuse limits (as implemented)

All limits live in `LIMITS` in [`src/lib/security/rate-limit.ts`](../src/lib/security/rate-limit.ts). Keys are HMAC-hashed with `AUTH_SECRET`, so the store never holds phone numbers or emails. Production uses Upstash Redis (REST, free tier); dev/tests use an in-memory store (bounded to 10k keys). If Upstash is unreachable, the code falls back to per-instance memory rather than failing logins.

| Action | Limit | Scope |
| :--- | :--- | :--- |
| Request login code | 1 / 60 s, 5 / hour, 10 / day | per email/phone (also unknown ones) |
| Request login code | 10 / day | per resident |
| Request login code | 20 / hour, 50 / day | per IP (raised because a building often shares one Wi-Fi IP) |
| Request login code | `OTP_DAILY_GLOBAL_LIMIT` (default 80) / day | whole deployment; admins alerted once/day; callers still get a generic 200 |
| Verify code | 5 attempts | per code (challenge `jti`) |
| Verify code | 10 failures / hour → 15-minute lock | per resident |
| Verify code | 30 failures / hour | per IP |
| Upload photo | 30 / hour, 120 / day | per resident; non-admins only until 48 h after booking end |
| Create booking | 5 / day | per resident (successful only) |
| Cancel booking | 10 / day | per resident (successful only) |
| `GET /api/rules-pdf` | 30 / minute + `public, max-age=300` CDN cache | per IP |

---

## 7. Remediation status

_Implemented after the review (see `git log` for the "Security hardening" commit). Each fix has unit and/or E2E coverage: `tests/{config,login-flow,security,booking-service}.test.ts`, `e2e/security.spec.ts`._

| Finding | Status | What changed |
| :--- | :--- | :--- |
| SEC-01 | ✅ Fixed | `parseConfig()` throws `ConfigError` at production runtime for missing/short/placeholder `AUTH_SECRET` (≥ 32) / `CRON_SECRET` (≥ 24); dev fallbacks only outside production; `.env.example` secrets blanked. **Operator: rotate `AUTH_SECRET` if the old default was ever deployed.** |
| SEC-02 | ✅ Fixed | `requireResident()` / `requireAdmin()` / `getAuthContext()` re-read the resident row on every request; role and status come from the sheet, not the JWT. Admins can't change their own role/status. JWT pinned to `HS256`. (`sessions_valid_after` not needed: the per-request check already revokes.) |
| SEC-03 | ✅ Fixed | Shared-store limits per identifier, per IP, per resident and global (§6); resend button with 60 s countdown; delivery via `after()`. |
| SEC-04 | ✅ Fixed | Magic-byte detection (JPEG/PNG/WebP only), declared MIME ignored; media served with `nosniff` + sandbox CSP; unknown types forced to download. |
| SEC-05 | ✅ Fixed | Per-challenge attempts, per-resident lockout, per-IP failures in the shared store; single-use `jti`; newer code supersedes older. |
| SEC-06 | ✅ Fixed | Same response shape for unknown identifiers (decoy token), no `maskedDestination`, limits applied before the lookup, delivery off the response path. |
| SEC-07 | ✅ Fixed | Production requires explicit `DEMO_MODE`; a public demo needs `ALLOW_PUBLIC_DEMO=true`; non-demo requires a spreadsheet, a real email provider and a shared rate-limit store; console email redacts codes outside demo. |
| SEC-08 | ✅ Fixed | Deactivating a resident ends their sessions immediately and cancels their upcoming bookings + Nuki keys (`suspendResidentAccess`). |
| SEC-09 | ⚠️ Partial | Reject only marks the key revoked if Nuki succeeded (otherwise `NUKI_REVOKE_FAILED` audit); retry revokes the previous auth first and only for confirmed, not-ended bookings. **Open:** fail on empty `authId`, `CR-` name prefix + cron reconciliation sweep, lazy keypad-PIN issuance ≤ 48 h before start. |
| SEC-10 | ✅ Fixed | Booking critical section = in-process chain + Upstash distributed lock + fresh (uncached) read. |
| SEC-11 | ⚠️ Partial | Rules PDF: in-memory cache by file id, ETag/304, CDN cache, per-IP limit. **Open:** global per-IP proxy limit for all anonymous `/api/*`. |
| SEC-12 | ⚠️ Partial | Upload, create and cancel limits; upload window. **Open:** delete the replaced Drive file when a photo is retaken. |
| SEC-13 | ✅ Fixed | HSTS, `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, CSP (`frame-ancestors`, `object-src`, `base-uri`, `form-action`) on server deployments. |
| SEC-14 | ✅ Fixed | `GET` = Bearer only (constant-time); `POST` = Bearer, or active admin + same-origin. |
| SEC-15 | ✅ Fixed | Old unbounded maps removed; signature verified before any counting; memory store capped. |
| SEC-16 | ⚠️ Partial | All user/admin-supplied values HTML-escaped in emails. **Open:** CSV/formula-safe export (prefixing values would corrupt RAW sheet data, so it belongs in an export step). |
| SEC-17 | ✅ Fixed | Approve/reject only `pending`; approve re-checks overlap with confirmed bookings; cancel only `pending`/`confirmed`. |
| SEC-18 | ✅ Fixed | Rules PDF upload requires the `%PDF-` header. |

**Not done (deliberately):** CAPTCHA/Turnstile on login (limits above are sufficient for one building; revisit if abuse appears); shorter session lifetime (30 days kept for resident convenience; revocation works per request).

**Self-hosting note:** per-IP limits trust `X-Real-IP` / `X-Forwarded-For`. On Vercel these are set by the platform; behind your own proxy, make it overwrite them or IP limits can be spoofed (identifier/resident limits still apply).
