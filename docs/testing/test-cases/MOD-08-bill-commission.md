# MOD-08 — Branch-qualified commission per bill

User decision 2026-12-09: replace personal daily/weekly bonuses with a single tier payment per whole POS bill, conditional on the branch reaching its daily revenue target. December 2026: lotte-2310 2,000,000; gold-coast and lotte-vt 3,000,000. Interpret bands continuously as [33,000,95,000), [95,000,330,000), [330,000,+inf). All same-day bills qualify when the day reaches target. Zero below 33,000. No quantity multiplier or allocation revenue duplication.

A month without its own target reuses the latest earlier month's target (owner decision 2027-01-01, replaces the earlier no-carry rule). Pre-December history and unconfigured unrelated branches retain their prior policy. Configuring a new branch starts bill mode there from its first configured month; missing subsequent month earns zero. Receipt business date and branch determine policy even after an employee transfers. Admin edits config only; existing receipt and payslip records are not migrated. Published payslip commission is frozen.

## Executed batch 1

`node scripts/test-bill-commissions.mjs` — PASS. Executes real TS helpers and page builders using test dependency injection: six boundary values, branch target minus one/exact, different branches/dates, deleted late bill, duplicate receipt id, linked allocations, monthly payroll, employee transfer, no weekly bonus, pre-December legacy, admin daily/monthly builders, shift payout with full-day qualification, published payslip freeze.

## Remaining verification

- Isolated PostgreSQL migration/RPC: seeding, atomic config validation, active Admin enforcement, own-only result, full-branch gate, permission denial.
- LAN HTTP: session enforcement, persistence/restart, same formula as TS/SQL.
- Service races, UI form, typecheck, production build, relevant regressions.
- Live Supabase migration is not applied. Browser unavailable in this session; no visual or production validation claimed.

## Executed batch 2

PASS: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-bill-commission-postgres.ps1` on fresh temporary PostgreSQL 17 cluster (stopped by finally); SQL and TS agree on six tier boundaries. Own-row RLS fixture proves security-definer calculates full branch total without exposing other seller receipt details. Inactive/anon/nonadmin, direct DML, invalid month/amount/range tests pass; missing January and cancellation disqualify correctly.

PASS: `node scripts/test-bill-commission-lan.mjs` on temporary data dir/port; session-only endpoints and persistence/restart verified. `test-bill-settings.mjs` and `test-bill-settings-form.mjs` verify save/read races, account isolation, errors, dirty drafts, month and branch selectors, and role guard. These component tests execute event handlers with a hook scheduler; they are not browser/visual QA.

PASS: `node node_modules/typescript/bin/tsc -b`. Prior position settings, timesheet historical calculations, ranking copy and daily Excel regression tests pass. Per-bill detail and saved published-payroll consistency added to behavior test. Full build pending.

## Final verification
Final build PASS: 745 modules, `PRODUCTION_SUPABASE_BUNDLE_OK (index-QXfiZgcT.js; revenue-BscOw7w9.js)`. Dev frontend HTTP200 and LAN health true after restart. Local implementation complete; live migration/rollout and visual QA remain external/unverified.

## MOD-08-REG01 — Optional configuration failure isolation

PASS: `node scripts/test-kpi-page-isolation.mjs` executes the actual App route predicate, configuration wrapper/feature guard and MyTimesheet component loading/rendering with mocked services.

- Missing table, initial loading, timeout, and previous-account cache do not hide management/revenue/inventory/attendance/dashboard/timesheet/accounts/requests pages.
- Commission exports are inside the commission-tab guard. Payroll/report remain protected against uncalculated values. Successful retry restores the feature; tab changes do not clear shared configuration.
- Failed commission RPC leaves the attendance calendar and worked hours visible, with unavailable reward shown as an em dash. Slow RPC does not keep attendance loading. Recovery restores actual reward; attendance errors remain independently visible. Historical month still invokes legacy calculation.
- PASS related regressions: bill calculations/page builders, bill settings service/form, timesheet historical calculations/late minutes and ranking reward clarity. Frontend localhost:5173 HTTP200. Build pending at this checkpoint. Browser bootstrap reports iab unavailable; no signed-in visual verification claimed.
- Final full build PASS (745 modules), including TypeScript and production public-key bundle guard; index-8BrrPp31.js/revenue-DOCRtg1C.js. No production mutation.
