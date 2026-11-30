# Book2 (Book1.9.8.3) rollback route

Book2 is additive: v85 only creates `book2_*` objects and changes `book_version()` to 85. Nothing existing was altered.

## Level 1: switch off (instant, no data loss)
Regime → Book2 → turn **Online casual matches** and **Gameweek chip transactions** off, or run
`update public.book2_config set casual_enabled=false, gameweek_enabled=false where id=1;`
Challenges, deposits, entries and new gameweeks are refused immediately. Existing balances stay intact.

## Level 2: frontend revert
`git revert <merge commit>` on `main` (or redeploy the previous `index.html` and `mong-off/`). Book1 keeps working
against v85 because the app only requires `book_version() >= APP_SQL_VERSION`.

## Level 3: full backend removal (destructive)
1. Cancel any open gameweek from Regime (refunds every entry to its origin).
2. Decide what to do with savings: there is deliberately no withdrawal path. If removing Book2, credit each
   `book2_wallets.reserve` back to `book.data->chips` in one admin transaction first, and record it in the ledger.
3. Run `supabase/rollback/book2_v85_rollback.sql`.
4. Delete the `book2` Edge Function from the Supabase dashboard.
