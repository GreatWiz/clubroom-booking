---
name: review-council
description: >-
  Convenes a 5-role project-specific Review Council in parallel to audit code changes,
  uncommitted diffs, or pull requests before committing or deploying in clubroom-booking
  (Next.js 16 Hebrew RTL condo portal with Google Sheets/Drive, Nuki, PalGate, and
  Door Intercom). Use when asked to review changes, run a pre-commit/PR audit, or
  verify readiness before release.
---

# Review Council

Convene this council **after implementation and before committing, opening a PR, or deploying** to independently audit the diff across product governance, architecture, physical access hardware, security/privacy, and QA/reliability.

## Council Roster

Full reviewer prompts and audit checklists live in [references/roles.md](./references/roles.md):

1. **Va'ad Bayit & Resident Product Lead** (`review-product-lead`) — Governance alignment, Hebrew RTL copy & UX polish, committee workflow ergonomics.
2. **System & Zero-Cost Data Architect** (`review-system-architect`) — Next.js 16 correctness, Google Sheets schema/quota discipline, concurrency/locks, and `static-demo.ts` parity.
3. **Physical Access & Hardware Specialist** (`review-hardware-specialist`) — Nuki PINs, multi-gate PalGate fan-out/quotas/CSV/Drift, lobby intercom separation, offboarding cascades.
4. **Security, Privacy & Abuse Auditor** (`review-security-auditor`) — Committee-only guards (API + service layer), OTP/session revocation, XSS/CSV/HTML escaping, proof auto-purge & PII safety.
5. **QA & Reliability Verifier** (`review-qa-verifier`) — Unit & E2E test coverage, edge cases, cron idempotency, `build:pages` static export safety, and repo hygiene.

## Procedure

1. **Scope the Diff:**
   - Run `git status --short` and `git diff --stat` (or `git diff origin/main...HEAD --stat` for a PR branch) to gather the exact list of modified and untracked files.
2. **Read Role Checklists:** Load [references/roles.md](./references/roles.md).
3. **Define & Invoke Reviewers in Parallel:**
   - Call `define_subagent` for each reviewer role (`enable_write_tools: false` so reviewers stay strictly read-only and never alter the working tree during inspection).
   - Call `invoke_subagent` in a single parallel batch with `Model: "inherit"`, giving every reviewer the exact file list / diff scope so they read the real files directly.
   - Require every reviewer to return:
     - **Verdict:** `APPROVE` | `APPROVE WITH NOTES` | `CHANGES REQUESTED`
     - **Findings** sorted by severity (`P0` Blocker, `P1` Should Fix, `P2` Nit/Polish), each citing exact `file:line` and concrete reproduction/fix.
     - **Verified Checks** (what they explicitly confirmed passes).
4. **Synthesize the Council Report:**
   - Deduplicate overlapping findings across reviewers and resolve any conflicting opinions.
   - Compute overall council status:
     - Any `P0` blocker → **CHANGES REQUESTED**
     - No `P0`, one or more `P1` → **APPROVE WITH NOTES (recommended fixes listed)**
     - Only `P2` or clean → **APPROVE**
   - Present a concise summary table (Role | Verdict | P0 / P1 / P2 counts | Headline) followed by prioritized actionable findings with clickable `file://` links.
   - Ask the user whether to fix the `P0`/`P1` items immediately (or fix `P0`s directly if already requested).
