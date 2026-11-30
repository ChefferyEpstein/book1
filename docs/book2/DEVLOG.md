# Book2 development log (Book1.9.8.3)

## 2026-11-30
**Read first.** Repo HEAD a5c44cc; DB at v84; no Edge Functions. Book1 keeps all state in `book.data` (one row),
chips at `data.chips[name]` (default 1,000), auth = name + PIN via `book_check`, every write bumps `book.version`
and every client reloads `book_client_state`. Existing Mong Off engine, league engine and prize table in `/mong-off`.

**Decisions**
- Shots never touch the `book` row (no Book1-wide reloads). Book2 lives in its own `book2_*` tables.
- Authority: Edge Function simulates with the pinned engine; SQL commits with a sequence compare-and-swap,
  per-request idempotency and row locks (order: book → weeks → matches → wallets).
- Determinism: physics v0.3 removes `Math.hypot`/`Math.exp` from the step loop (sqrt only), quantises strike
  velocities to 1e-6 and settled positions to 1e-3. Browsers replay bit-identically; reconciliation snaps to the
  server table anyway.
- Fixture format mirrors the physical league sheet: one rack, winner 8, loser = own balls cleared (ball difference).
- Gameweek logic (draw, standings, ties, playoffs) reuses `league.mjs`; results and all money moves are SQL, which also
  recomputes prizes from its own table and refuses any payout that isn't exactly the escrow.
- Realtime: `realtime.send` broadcast hints `{m, s}` on public topics; clients always fetch authoritative state, so a
  spoofed hint can only cause an extra fetch. Slow polling is a fallback when Realtime is unavailable.
- Admin controls live in Regime → Book2 (iframe of `mong-off/index.html?view=regime`).

**Done and verified**
- v85 migration applied to production; 32 functions, all service-role only; RLS on all 8 tables; flags off.
- `book2` Edge Function deployed (v1, verify_jwt on); deployed source read back and matches the repo.
- Backend integration tests 17/17 on a local Postgres replica with the exact migration (`mong-off/tests/backend.test.mjs`).
- Two-browser UI end-to-end 37/37 (desktop + iPhone 13 emulation) against the real handler (`mong-off/tests/e2e.py`).
- Book1 regression: same 21 tabs and Regime sections, zero page errors vs main (`mong-off/tests/book1_regression.py`).
- Supabase advisors: no Book2 security findings beyond intentional deny-all RLS.
- Measured traffic: ~2.7 KB of API traffic per shot for both players combined, plus one ~80-byte Realtime hint.

**Blocked**
- Live acceptance tests against the deployed function: this build environment cannot reach `*.supabase.co`, and
  enabling the `http` extension plus two temporary test accounts in production was refused by the session's safety
  check. Needs owner approval (or tests run from a browser). Until then casual play and chip transactions stay off
  and the frontend stays on branch `book2-multiplayer`.

## 2026-11-30 13:45 launch
Owner decision: launch as an open beta without the live acceptance harness; players find the bugs.
- `main` fast-forwarded to e9b1d93; GitHub Pages serving Book1.9.8.3 (title and `mong-off/online.mjs` confirmed live).
- `book2_config`: casual_enabled = true, gameweek_enabled = true.
- Not yet exercised against the deployed Edge Function: first real matches, deposits and gameweek are the live test.
  Kill switch: Regime → Book2 (or Level 1 in ROLLBACK.md).

## 2026-11-30 14:10 hotfix: challenges never sent
Reported: challenges did nothing, no confirmation. Logs showed zero challenge requests reached the server.
Cause: Book1 embeds Book2 in an iframe sandboxed without `allow-forms`, so every Book2 form submit (challenge,
deposit, sign-in, Regime tie forms) was silently blocked. Local e2e opened the page directly, so it was missed.
Fix: `allow-forms` on both Book2 iframes, and online.mjs now handles form buttons itself so it works under any sandbox.
Test: `mong-off/tests/iframe_check.py` (old code times out, new code passes under both sandbox settings); e2e 37/37.
