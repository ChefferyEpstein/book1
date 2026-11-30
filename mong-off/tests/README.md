# Book2 tests
- `node mong-off/test.mjs`: engine smoke tests (no dependencies).
- Backend + E2E need a disposable Postgres on port 54329 (user postgres / pw) and `pg` available to `mong-off/tests/`
  (e.g. `npm i pg` in a scratch dir and symlink its `node_modules` here).
  - `node mong-off/tests/backend.test.mjs`: real v85 migration + real Edge Function handler + engine.
  - `node mong-off/tests/e2e-server.mjs 8788` then `python3 mong-off/tests/e2e.py`: two Playwright browsers play through the UI.
  - `python3 mong-off/tests/book1_regression.py` (with the e2e server running and `__main_index.html` = main's index.html).
