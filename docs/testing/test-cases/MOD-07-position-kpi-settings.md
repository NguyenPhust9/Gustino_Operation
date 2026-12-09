# MOD-07 — Editable position KPI settings

Date: 2026-12-09. User request: add KPI settings.

Admin opens **Thi đua nhân viên → Cài đặt KPI**, selects a branch, enters weekday/weekend/monthly revenue targets for PG part-time, PG full-time and shift leader/deputy, then explicitly saves. Existing constants remain defaults for branches without configuration. Reward thresholds, historical stored rows and legacy individual report overrides are unchanged. The form explains that recalculating an older period uses the current policy.

| Check | Evidence | Result |
|---|---|---|
| Default values and other branches preserved; server values restored after reload | `node scripts/test-kpi-settings.mjs` | Passed |
| Positive safe integer validation; failed save preserves last values; stale reads/account changes discarded | Same behavior test | Passed |
| Configured targets feed personal/payroll rewards without changing reward thresholds | Same behavior test | Passed |
| Nine editable inputs; asynchronously loaded branches; dirty draft survives refresh/failure; manager editor hidden | `node scripts/test-kpi-settings-form.mjs` (actual TSX with hook scheduler) | Passed |
| Authenticated Admin-only HTTP save, spoofed headers rejected, staff reads, invalid payloads, branch isolation, disk/restart persistence | `node scripts/test-kpi-settings-lan.mjs` (fresh temporary store) | Passed |
| Migration replay, atomic save, RLS reads, RPC permissions, direct DML denial, inactive/anonymous denial, validation, branch cascade | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-kpi-settings-postgres.ps1` (fresh local PostgreSQL17) | Passed |
| Existing competition/defaults, reward clarity, timesheet KPI and late regression | `test-business-competition-kpi.mjs`, `test-kpi-ranking-reward-clarity.mjs`, `test-my-timesheet-kpi-and-late.mjs` | Passed |
| TypeScript and production build/public-key bundle guard | `npx.cmd tsc -b --pretty false`; `npm.cmd run build` | Passed |
| Legacy reverse-audit source-contract test | `test-kpi-reward-reverse-audit.mjs` | Existing baseline failures, unchanged |
| Browser rendering/mobile/signed-in cloud flow | Browser discovery returned `[]` | Pending |

The reverse-audit test has the same three failures on HEAD with the repository's `core.autocrlf=true` checkout: receipt-loop source delimiter, removed daily heading and legacy payroll builder. An LF-only baseline has two because the source parser itself depends on newlines. No implementation/formula change was made to satisfy those obsolete assertions.

Build evidence: 742 modules; `index-Dal1a718.js`, `AdminPage-B8xzAxpX.js`; `PRODUCTION_SUPABASE_BUNDLE_OK`. Sandbox PostgreSQL restricted-token error87 and esbuild parent-directory access errors were resolved by approved local elevated retries. No database/cloud deployment occurred.

## Release steps

1. Apply only `supabase/migrations/20261209000100_position_kpi_settings.sql` to the intended Supabase project (SQL Editor is sufficient). It is additive and has no default seed or historical update. Do not bulk replay older migrations; this repository has known linked-history mismatch.
2. Deploy this frontend, or restart the LAN server for LAN use.
3. Verify Admin save/reopen and another signed-in device's KPI calculation. Initial reads are required before displaying KPI; active tabs reconcile every 60 seconds and on focus/online, with an in-memory TTL. No browser localStorage configuration fallback is written.

Until the migration exists the app retains original defaults and disables the save action with a setup message. Errors other than a specifically missing table are surfaced, not interpreted as an empty/default configuration. Concurrent Admin edits use last successful save; all three positions are updated together.
