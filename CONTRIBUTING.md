# Contributing to OpenAccess Guard

Thank you for helping keep public knowledge reachable through every release.

## Development Setup

Requirements: Node.js `^22.12.0 || >=24.0.0` and `npm`.

```bash
npm ci --ignore-scripts
npm run typecheck
npm run build:packages
npm test
npm run test:pack
npm run build
```

We standardize strictly on `npm` with a committed `package-lock.json`. Do not commit `bun.lock`, `yarn.lock`, or `pnpm-lock.yaml`, and do not use `--force` or `--legacy-peer-deps`.

## Repository Layout

- `packages/core` — Manifest v3 schema, URL normalization, fuzzy matching, diff engine, safe filesystem walker
- `packages/parser-static` — HTML5 parser (`parse5`), 64-bit SimHash, Tier 1 accessibility fingerprinting
- `packages/reporters` — Deterministic terminal and JSON formatters
- `packages/cli` — Standalone bundled CLI executable (`openaccess-guard`, zero runtime npm dependencies)
- `src/` — Local-first browser workbench powered directly by the shared packages above
- `tests/` — Unit, integration, CLI exit-code, and browser↔CLI parity tests
- `examples/` — Minimal runnable HTML fixtures (`before`, `broken`, `repair`)

## Pull Request Checklist

1. Keep changes focused and small; explain *why* in your PR description.
2. Add regression tests in `tests/guard.test.ts` for every bug fix or behavior change.
3. Do not introduce mock passes, silent `catch {}` blocks, or `// TODO` stubs.
4. Keep CLI and browser engine parity intact when modifying `packages/core` or `packages/parser-static`.
5. Confirm all six checks pass locally before requesting review:
   `npm ci --ignore-scripts`, `npm run typecheck`, `npm run build:packages`, `npm test`, `npm run test:pack`, `npm run build`.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
