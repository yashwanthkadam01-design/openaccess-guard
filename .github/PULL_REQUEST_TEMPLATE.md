## Summary

Explain *what* changed and *why*.

## Verification

Confirm which local gates you ran:

- [ ] `npm ci --ignore-scripts`
- [ ] `npm run typecheck`
- [ ] `npm run build:packages`
- [ ] `npm test`
- [ ] `npm run test:pack`
- [ ] `npm run build`

## Regression Tests

List any new or updated tests in `tests/guard.test.ts`:

-

## Scope Check

- [ ] Keeps CLI and browser engine parity intact
- [ ] No `--force`, `--legacy-peer-deps`, mock passes, silent `catch {}`, or unrelated changes
