# Data Model, Google Sheets Schema & Binary Storage

The production database is a single **Google Sheet** with **12 tabs** (bootstrapped via `npm run sheet:init`), paired with a **private Google Drive folder** for compressed inspection photos, registration proofs, and the admin-uploaded Rules PDF.

All TypeScript interfaces live in [`src/lib/types.ts`](../src/lib/types.ts), and row serialization lives in [`src/lib/sheets/schema.ts`](../src/lib/sheets/schema.ts).

---

## Google Sheets Tabs (12 Tabs)

### 1. `Residents`
Allowlist of authorized residents and committee admins. Only rows with `status = active` can log in.

| Col | Field | Type / Values | Notes |
| :--- | :--- | :--- | :--- |
| A | `resident_id` | string | Unique ID (e.g., `RES-ADMIN`, `RES-001`) |
| B | `full_name` | string | Display name |
| C | `apartment` | string | Apartment identifier (used for monthly quota & Nuki label, e.g., `4ב`) |
| D | `email` | string | Lowercased email for OTP login & notifications |
| E | `phone_e164` | string | E.164 phone (e.g., `+972502222222`) for login lookup & future WhatsApp |
| F | `role` | `resident` \| `admin` | Admins bypass monthly quota and access `/admin` |
| G | `status` | `active` \| `pending` \| `suspended` | Non-active accounts cannot sign in or book |
| H | `preferred_channel` | `email` \| `whatsapp` \| `both` | Default: `email` |
| I | `notes` | string | Freeform committee notes |

### 2. `Bookings`
One row per booking. Overnight/24-hour bookings store exact UTC instants in `start_iso` / `end_iso`; `end_date` is derived cleanly without requiring an extra column.

| Col | Field | Type / Values | Notes |
| :--- | :--- | :--- | :--- |
| A | `booking_id` | string | Format `BK-YYYYMMDD-XXXX` |
| B | `resident_id` | string | FK → `Residents.resident_id` |
| C | `apartment` | string | Snapshot of resident's apartment |
| D | `resident_name` | string | Snapshot of resident's name |
| E | `date` | `YYYY-MM-DD` | Start date in building timezone |
| F | `start_time` | `HH:mm` | Local start time (`00:00`–`23:59`) |
| G | `end_time` | `HH:mm` | Normalized local end time (`00:00` for midnight) |
| H | `start_iso` | ISO-8601 UTC | Exact start instant (converted via `settings.timezone`) |
| I | `end_iso` | ISO-8601 UTC | Exact end instant (may be on `date + 1` for overnight/24h slots) |
| J | `event_title` | string | Private label (max 80 chars; hidden from other residents on calendar) |
| K | `guests_count` | number | Validated `1..settings.max_guests` |
| L | `status` | `pending` \| `confirmed` \| `cancelled` \| `rejected` \| `completed` | Lifecycle state |
| M | `nuki_auth_id` | string | Nuki Smart Lock authorization ID (for revocation/cleanup) |
| N | `nuki_auth_type` | `keypad_pin` \| `app_invite` \| `none` | Provisioning mode used |
| O | `nuki_access_code` | string | 6-digit PIN or invite status token |
| P | `nuki_status` | `not_required` \| `scheduled` \| `issued` \| `failed` \| `revoked` \| `cleaned_up` | Key provisioning state |
| Q | `before_photos_status` | `not_started` \| `partial` \| `complete` \| `overdue` | Computed from `InspectionPhotos` |
| R | `after_photos_status` | `not_started` \| `partial` \| `complete` \| `overdue` | Computed + flagged `overdue` by cron |
| S | `post_booking_reminder_sent` | boolean | Prevents duplicate check-out reminders |
| T | `overdue_alert_sent` | boolean | Prevents duplicate committee overdue alerts |
| U | `created_at` | ISO-8601 UTC | Creation timestamp |
| V | `updated_at` | ISO-8601 UTC | Last update timestamp |
| W | `admin_notes` | string | Committee approval/rejection notes |

### 3. `Settings`
Key-value table (`key`, `value`) controlling building policy. Defaults live in [`DEFAULT_SETTINGS`](../src/lib/types.ts).

| Key | Default | Description |
| :--- | :--- | :--- |
| `building_name` | `בית האלון` | Shown in header, PWA banner, emails, and `.ics` |
| `timezone` | `Asia/Jerusalem` | IANA timezone for local ↔ UTC conversion |
| `open_hour` | `00:00` | Daily opening time (`00:00` + `24:00` enables 24/7 rolling slots) |
| `close_hour` | `24:00` | Daily closing time (`24:00` supported) |
| `slot_minutes` | `30` | Time picker increment in minutes |
| `min_duration_minutes` | `120` | Minimum booking length (**2 hours**) |
| `max_duration_minutes` | `1440` | Maximum booking length (**24 hours**) |
| `buffer_before_minutes` | `15` | Turnover buffer & early Nuki PIN activation before start |
| `buffer_after_minutes` | `15` | Turnover buffer & grace Nuki PIN window after end |
| `max_active_bookings_per_apt` | `1` | Maximum simultaneous ongoing (`pending`/`confirmed`, `end_iso > now`) bookings per apartment (bypassed by `admin`) |
| `short_notice_window_days` | `2` | Days forward where any resident can book a free room regardless of their active-booking limit (`0` disables) |
| `max_advance_days` | `60` | Maximum advance booking horizon |
| `max_guests` | `30` | Maximum allowed guest count |
| `require_admin_approval` | `false` | If `true`, new bookings start as `pending` until approved |
| `nuki_mode` | `keypad_pin` | `keypad_pin` \| `app_invite` \| `disabled` |
| `show_apartment_on_calendar` | `false` | Privacy toggle for public calendar cards |
| `post_booking_reminder_minutes` | `0` | Offset after `end_iso` to send Check-Out Photo Wizard reminder |
| `photo_overdue_minutes` | `120` | Minutes after `end_iso` before flagging `after_photos_status=overdue` |
| `rules_markdown` | *(5 Hebrew rules)* | Fallback text rules if Rules PDF is disabled |
| `rules_pdf_enabled` | `true` | Shows inline + full-screen Rules PDF in booking modal |
| `rules_pdf_file_id` | `""` | Storage ID of admin-uploaded PDF (empty = serves `public/sample-rules.pdf`) |
| `rules_pdf_filename` | `תקנון-מועדון-הדיירים.pdf` | Display filename shown to residents and admins |

### 4. `PhotoCheckpoints`
Configurable list of spots residents photograph in the guided Photo Wizard. Editable in `/admin` or directly in the sheet.

| Col | Field | Type / Values |
| :--- | :--- | :--- |
| A | `checkpoint_id` | string (e.g., `CHK-KITCHEN`) |
| B | `label` | string (Hebrew spot name) |
| C | `instructions` | string (short resident guidance) |
| D | `example_photo_url` | string (optional reference image URL for Before stage) |
| E | `stage` | `both` \| `before` \| `after` \| `booking` |
| F | `required` | boolean |
| G | `sort_order` | number |
| H | `active` | boolean |

### 5. `InspectionPhotos`
Metadata index linking uploaded binary files to bookings and checkpoints (`photo_id`, `booking_id`, `checkpoint_id`, `checkpoint_label`, `stage`, `storage_file_id`, `uploaded_by`, `uploaded_at`, `resident_note`, `admin_review_status` [`pending` \| `ok` \| `issue_flagged`]).

### 6. `Texts`
Key-value table (`key`, `value`) storing live UI copy overrides layered on top of [`config/texts.he.json`](../config/texts.he.json). Only non-default values need to be stored as overrides.

### 7. `AuditLog`
Append-only audit trail (`timestamp`, `actor_id`, `action`, `booking_id`, `status` [`ok` \| `error` \| `warn`], `details`) recording bookings (including `short_notice=yes|no`), approvals, cancellations (including `hours_before`, `late=yes|no`, `role`), Nuki provisioning/failures, photo uploads, cron reminders, and settings changes.

### 8. `ApartmentStats`
Auto-maintained per-apartment abuse & usage summary refreshed after booking/cancellation/approval events and on every cron sync (lazily created if missing on an existing spreadsheet): `apartment`, `residents`, `active_now`, `bookings_30d`, `cancellations_30d`, `late_cancellations_30d`, `short_notice_30d`, `hours_30d`, `total_bookings`, `total_cancellations`, `total_late_cancellations`, `total_short_notice`, `total_hours`, `overdue_photos`, `flagged_photos`, `abuse_flags`, `updated_at`.

### 9. `Apartments`
Master directory of building units (`apartment_id`, `entrance`, `floor`, `occupancy_status` [`owner_occupied` \| `rented` \| `vacant` \| `unregistered`], `parking_spots`, `allowed_gates` [comma-separated PalGate `gate_id`s], `max_parking_phones`, `max_parking_plates`, `intercom_display_name`, `max_intercom_phones`, `notes`, `updated_at`). Gate definitions live in `Settings.access_gates_json`.

### 10. `AccessCredentials`
Active, queued, and historical credentials per apartment & gate (`credential_id`, `apartment`, `resident_id`, `system` [`intercom` \| `parking`], `gate_id`, `credential_type` [`intercom_phone` \| `intercom_label` \| `gate_phone` \| `license_plate` \| `remote_fob`], `value`, `label`, `parking_spot`, `status` [`pending_approval` \| `approved_to_provision` \| `active` \| `pending_revocation` \| `revoked` \| `rejected`], `external_ref`, `requested_at`, `provisioned_at`, `provisioned_by`, `revoked_at`, `notes`).

### 11. `RegistrationRequests`
Queue for OTP-verified self-registration, owner-initiated tenant onboarding, and intercom/PalGate access change requests (`request_id`, `request_type`, `apartment`, `applicant_name`, `applicant_email`, `applicant_phone`, `claimed_role`, `lease_start`, `lease_end`, `requested_clubroom`, `requested_intercom_json`, `requested_parking_json`, `replaces_credential_ids`, `proof_file_id`, `proof_type`, `owner_approval_status`, `owner_approved_by`, `committee_status`, `reviewed_by`, `review_note`, `created_at`, `updated_at`).

### 12. `ResourceLoans`
Standalone chair lending & Club Room fridge reservations (`A:AA` — 27 columns): `loan_id`, `resource_type` (`chairs` \| `fridge`), `resident_id`, `apartment`, `resident_name`, `quantity`, `kosher_tag` (`""` \| `pareve` \| `dairy` \| `meat` \| `sealed_drinks`), `pickup_date`, `pickup_time`, `return_date`, `return_time`, `start_iso`, `end_iso`, `status` (`pending` \| `confirmed` \| `returned` \| `cancelled` \| `rejected`), `notes`, `admin_notes`, `nuki_pickup_auth_id`, `nuki_pickup_code`, `nuki_pickup_status`, `nuki_return_auth_id`, `nuki_return_code`, `nuki_return_status`, `returned_at`, `returned_by`, `overdue_alert_sent`, `created_at`, `updated_at`. Controlled by `Settings` keys `module_resources_enabled`, `chairs_total_inventory`, `chairs_reserved_for_clubroom`, `chairs_max_per_apartment`, `chairs_max_loan_hours`, `fridge_max_concurrent_slots`, `fridge_max_loan_hours`, `resource_nuki_access_enabled` (default `false`), `resource_nuki_window_minutes`, and `resource_handover_instructions`.

*(Note: `Residents` was extended with backward-compatible trailing columns `J–O`: `occupancy_role`, `clubroom_enabled`, `lease_start_date`, `lease_end_date`, `verified_by`, `updated_at`, and `status` now supports `moved_out`.)*

---

## Private Binary Storage Layout

Implemented in [`src/lib/storage/adapter.ts`](../src/lib/storage/adapter.ts):
- **Production (`PrivateGoogleDrivePhotoStorage`):** Stores files inside `GOOGLE_DRIVE_PHOTOS_FOLDER_ID` using automatic subfolders:
  - Inspection photos: `<Root>/<YYYY-MM>/<bookingId>_Apt<apartment>/<stage>_<checkpointId>_<ts>.jpg`
  - Rules PDF: `<Root>/rules/BUILDING_RULES_AptADMIN/rules_<ts>.pdf`
  - Registration Proofs *(auto-purged on approval/rejection or after `proof_retention_days`)*: `<Root>/RegistryProofs/REGISTRY_PROOF_Apt<apartment>/proof_<ts>.<ext>`
- **Local Demo (`LocalDemoPhotoStorage`):** Stores files under `.demo-data/photos/` (git-ignored).
- **Static GitHub Pages (`static-demo.ts`):** Stores compressed images and uploaded PDFs as data URLs in `localStorage`.
