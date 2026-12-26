---
name: planning-council
description: >-
  Convenes a 5-role project-specific Planning Council in parallel before implementing
  new features, building modules, schema changes, or hardware integrations in this
  Hebrew RTL condo portal (Club Room + Nuki, Resident Registry + PalGate + Intercom,
  Google Sheets/Drive). Use when designing a new feature, architectural change, or
  implementation plan prior to writing code.
---

# Planning Council

Convene this council **before writing code** whenever a task introduces a new building module, modifies Google Sheets/Drive schemas, touches authentication/governance, integrates physical access hardware, or alters core resident/committee UX.

## Council Roster

Full role prompts and evaluation rubrics live in [references/roles.md](./references/roles.md):

1. **Va'ad Bayit & Resident Product Lead** (`council-product-lead`) — Committee governance, Israeli condo workflows (owner/tenant/non-resident owner), Hebrew RTL mobile-first UX, and copy clarity.
2. **System & Zero-Cost Data Architect** (`council-system-architect`) — Next.js 16 conventions (`AGENTS.md`), Google Sheets/Drive \$0/mo quota & latency budgets, backward-compatible schemas, distributed locking, and GitHub Pages `static-demo.ts` parity.
3. **Physical Access & Hardware Specialist** (`council-hardware-specialist`) — Nuki Smart Lock, multi-gate PalGate parking, lobby door intercom, quota math, CSV/Drift workflows, and hardware adapter boundaries.
4. **Security, Privacy & Abuse Auditor** (`council-security-auditor`) — Committee-only approval authority, OTP/session revocation, anti-enumeration, file/XSS safety, rate limiting, and Israeli Privacy Law (PII minimization & proof auto-purge).
5. **QA & Reliability Verifier** (`council-qa-verifier`) — Testability strategy (Vitest, Playwright E2E, `build:pages`), failure/retry paths, cron idempotency, and rollout/migration safety.

## Procedure

1. **Frame the Proposal:** Summarize the user request, affected routes/tabs/files, and open design questions in a brief proposal block.
2. **Read Role Rubrics:** Load [references/roles.md](./references/roles.md) to get each role's system prompt and planning checklist.
3. **Define & Invoke Council Members in Parallel:**
   - Call `define_subagent` for each relevant role (read-only tools: `enable_write_tools: false`). For small focused changes you may convene a 3-role subset; for cross-cutting features convene all 5.
   - Call `invoke_subagent` in a single batch with `Model: "inherit"` so all council members inspect the codebase and evaluate the proposal concurrently.
   - Instruct each member to return:
     - **Verdict:** `GO` | `GO WITH CONDITIONS` | `REDESIGN NEEDED`
     - **Must-Have Requirements (P0)** — non-negotiable constraints before coding
     - **Risks & Edge Cases (P1)** — concrete failure modes grounded in actual repo files
     - **Simplifications / Recommendations (P2)** — ways to keep scope lean and \$0/mo-friendly
4. **Synthesize the Plan:**
   - Resolve tensions across roles (e.g., UX convenience vs. committee-only security, or Sheets API calls vs. fresh reads).
   - Present a single unified implementation plan with:
     - Council Verdict table (role, verdict, top condition)
     - Resolved tradeoffs & open questions for the user (if any)
     - Concrete phased implementation & verification plan
5. **Gate Coding on Approval:** Present the synthesized plan to the user (or artifact with `RequestFeedback: true` for large features) before modifying source files.
