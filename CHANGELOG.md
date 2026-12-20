# Changelog

All notable changes to OpenAccess Guard will be documented in this file.

## [0.2.1] — 2026-12-20

Sprint 1.1: Engineering stabilization, correctness, installation, and distribution hardening.

### Fixed
- **Reproducible npm install:** Removed stale `bun.lock`, upgraded `esbuild` from `^0.25.0` to `^0.28.2` to satisfy `vite@8.4.4`, removed unused template dependencies, and committed a clean `package-lock.json` that installs cleanly with `npm ci --ignore-scripts`.
- **Historical anchor preservation (Manifest v3):** Split `currentAnchors` from cumulative `historicalAnchors` so anchors like `#apply` remain protected across V1 → V2 → V3 renames (`#apply` → `#application` → `#registration`) without duplicating findings. Added read-time migration from Manifest v2.
- **Physical downloadable resource validation:** Added a bounded physical resource inventory (`manifest.resources`) detecting broken references (`resource-link-broken`), deleted files (`resource-removed`), removed references with preserved files (`resource-reference-removed`), empty 0-byte files (`resource-empty`), and exact SHA-256 moves.
- **Configuration consistency:** `compare` and `snapshot --merge` inherit `site.basePath` and `site.trailingSlash` from saved manifests; explicit conflicts exit with code `2` (`CONFIG_MISMATCH`) unless `--allow-config-mismatch` is passed.
- **Route collision detection:** Detects exact and cross-platform case-insensitive collisions (`preservation/route-collision`, severity `high`) instead of silently overwriting routes.
- **Retirement & restore validation:** Validates target existence (with closest-match hint), rejects empty reasons and duplicate retirements, validates `--replaced-by` is active, flags active links to retired `gone` targets, records `history[]`, and adds `openaccess-guard restore`.
- **Standalone CLI distribution:** Bundled `parse5`, `entities`, and `zod` into `packages/cli/dist/cli.js` (`dependencies: {}`) with generated `THIRD_PARTY_NOTICES.md` and replaced the symlinked pack test with an isolated `npm pack` + empty-cache `--offline` `npm install` verification suite.
- **Workbench accessibility, layout & privacy:** Removed external Google Fonts links, placed the fixture toolbar inside `<main>` to fix landmark-region violations, fixed `320px` horizontal overflow, added `aria-live="polite"` scan announcements, added Escape-key dialog close, and split production bundles with `React.lazy` + `manualChunks`.
- **Public repository & CI hygiene:** Removed internal planning attachments from `public/assets/aistudio/`, added OSS governance docs and issue/PR templates, and aligned `.github/workflows/test.yml` to Node `[22, 24]` with all six gates.

## [0.2.0] — 2026-12-20

Sprint 1: TypeScript modular engine (`core`, `parser-static`, `reporters`, `cli`), Manifest v2, `parse5` HTML5 parsing, SimHash fuzzy route matching, Tier 1 static accessibility fingerprinting, and local browser workbench.

## [0.1.0-alpha.1] — Initial Prototype

Initial proof-of-concept JavaScript CLI (`src/cli.js`, `src/inventory.js`, `src/compare.js`) with basic HTML route and anchor checks and runnable `examples/`.
