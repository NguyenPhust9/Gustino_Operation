# MOD-09 — Invoice discounts (2026-12-22)

User requested invoice discounts by percent or money and approved the unslop polish direction: add the two choices inside the invoice screen.

## Implementation

- Two discount choices, input, validation, clear action, subtotal / discount / total breakdown; invoice history and printing retain gross lines and the discount.
- Percent: 0–100, at most two decimals, rounded to the nearest đồng. Fixed amount: whole đồng up to subtotal. A 100% discount is valid and preserves product quantities.
- Supabase computes prices and discount in `create_discounted_pos_receipt`. New migration is additive; old receipts and the original full-price RPC remain compatible. Missing new RPC rejects discounted checkout without silently saving at full price.
- Product revenue allocates the net receipt amount proportionally; quantities and gross unit prices remain unchanged. Existing commission tiers and stock recipes are unchanged.
- Browser setup/troubleshooting found no attached browser (`[]`). No visual/physical-device pass claimed.

## Verification status

| Case | Result |
|---|---|
| Percent, money, 100%, rounding, invalid input, net line allocation | Passed: `node scripts/test-receipt-discount.mjs` |
| LAN save, authoritative net total, retry, restart, delete/stock restore | Passed: `node scripts/test-receipt-discount-lan.mjs` |
| Cloud persistence, server-priced receipt, historical compatibility, missing-RPC handling | Pending |
| PostgreSQL migration, auth scope, price authority, constraints and stock rollback | Pending; sandbox initdb restricted-token error; isolated test requested outside sandbox |
| TypeScript | Passed: `npx.cmd tsc -b` |
| Existing stock, cashier and sales/report regressions | Passed |
| Existing `test-sales-mobile-three-view.mjs` | Fails on old avatar `displayName[0]` assertion; HEAD also has no `displayName`, unrelated to these edits. Test retained unchanged. |
| Production build / public Supabase configuration guard | Pending |
| Phone/browser rendering and production migration | Pending |

## Deployment

Apply only `supabase/migrations/20261222000100_pos_receipt_discounts.sql` before the frontend release. Do not bulk replay migrations: the repository records a local/remote migration version mismatch. No production invoice or schema mutation was used for testing.

## 2026-12-25 — Phone polish and verification

- Section renamed "Khuyến mãi": Không / Theo % / Số tiền, quick amounts, thousands separators. Money input keeps digits only, so "10.000" is 10,000 đồng.
- Fixed invoice rows on phones: a shared `grid-template-columns: 1fr !important` in `styles.css` widened the index column. Override is scoped in `SalesPage.css`.
- Phone invoice shows only sold / receipt counts; green matches the POS menu.
- Passed: headless Edge at 396px and 340px against an isolated LAN store (percent, amount, over-limit, checkout), discount calculation / LAN / persistence tests, isolated PostgreSQL migration test, cashier and stock regressions, production build and bundle guard.
- `test-sales-mobile-three-view.mjs` still fails on the old `displayName[0]` assertion.
- Pending: production migration, deployment, physical phone check.
