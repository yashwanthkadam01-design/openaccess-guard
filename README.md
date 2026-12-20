# OpenAccess Guard

Keep public knowledge reachable through every release.

OpenAccess Guard is a local, deterministic differential checker for static websites. It compares a baseline (a previous build directory or a saved historical `manifest.json`) against a candidate build directory to catch removed pages, broken historical `#anchor` links, deleted downloadable resources, route collisions, and newly introduced accessibility regressions—before deployment.

---

## Quick Start

### Requirements

- **Monorepo / development / tests:** Node.js `^22.12.0 || >=24.0.0` (required by `vitest@5.1.2`) and `npm`
- **Tested Node versions:** Node.js 22 and Node.js 24 (the bundled CLI targets `node20` syntax with zero runtime npm dependencies, though Node 20 is not tested in CI)

### Install & Verify from Source

```bash
npm ci --ignore-scripts
npm run typecheck
npm run build:packages
npm test
npm run test:pack
npm run build
```

> Do not use `--force` or `--legacy-peer-deps`. Dependencies resolve cleanly with standard `npm ci --ignore-scripts`.

---

## CLI Usage

Run directly against the local built bundle (no npm publish or global install required):

```bash
# Quick demo against bundled fixtures
node packages/cli/dist/cli.js compare examples/before examples/broken
node packages/cli/dist/cli.js compare examples/before examples/repair

# 1. Save a Manifest v3 snapshot from a built site (extensionless paths also work)
node packages/cli/dist/cli.js snapshot examples/before --out .openaccess-guard/manifest.json

# 2. Merge a later release while preserving historical anchors and resources
node packages/cli/dist/cli.js snapshot ./dist --merge .openaccess-guard/manifest.json --out .openaccess-guard/manifest.json

# 3. Compare a saved manifest (or folder) against a candidate build
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/broken
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/repair

# 4. Stricter gating: fail CI on missing/renamed #anchor links as well as critical/high findings
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json ./dist --fail-on critical,high,medium

# 5. Machine-readable JSON output (always written to a distinct --out path, never over the baseline)
node packages/cli/dist/cli.js compare examples/before examples/broken --format json --out report.json

# 6. Explicitly retire or restore a route, anchor, or resource
node packages/cli/dist/cli.js retire /fees --manifest .openaccess-guard/manifest.json --reason "Archived fee schedule" --by maintainer
node packages/cli/dist/cli.js retire /old/ --manifest .openaccess-guard/manifest.json --reason "Replaced" --replaced-by /new/
node packages/cli/dist/cli.js restore /fees --manifest .openaccess-guard/manifest.json --reason "Re-published" --by maintainer
```

### Configuration Inheritance & Safety

- **Config inheritance:** When comparing a saved manifest against a candidate build directory, `compare` inherits `site.basePath` and `site.trailingSlash` from the saved manifest unless explicit flags are supplied. Explicit conflicts exit `2` (`CONFIG_MISMATCH`) unless `--allow-config-mismatch` (or `--allow-config-mismatch=true`) is passed.
- **Strict flag validation:** Unknown flags, invalid boolean values (like `--strict=yes`), blank/whitespace-only flag values, misplaced flags across commands, and extra positional arguments exit `2`.
- **Safe report writes:** `compare --out` refuses to overwrite the baseline or candidate (checking normalized paths, symlinks, and hard links via `dev` + `ino`), rejects non-regular targets (directories, FIFOs, sockets, device nodes), and writes atomically through a synced temporary sibling file.

### Baseline Governance

- **Never promote a failing baseline:** Only run `snapshot --merge` from a verified, released build after `compare` passes—never overwrite your committed baseline from a failing candidate PR.
- **Regenerate on tool upgrades:** Fast-path SHA-256 HTML cache reuse is automatically skipped whenever `toolVersion`, `basePath`, `trailingSlash`, or `trackDownloads` differs from the previous manifest. When upgrading OpenAccess Guard to a new release, regenerate your baseline snapshot from a known published build.

### Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Passed — no blocking regressions (non-blocking warnings may still be reported) |
| `1` | Blocking regressions detected (matches `--fail-on`, default `critical,high`; pass `--fail-on critical,high,medium` to gate on anchor removals and duplicate IDs) |
| `2` | Operational, input, path-safety, or configuration error |

---

## Feature Status Matrix

| Capability | Status | Notes |
|------------|--------|-------|
| Static HTML5 parsing (`parse5`) | Implemented | Ignores `<script>`, `<style>`, `<noscript>`, `<template>`, and comments |
| Manifest v3 historical anchor ledger | Implemented | Preserves removed `#anchor` targets across V1 → V2 → V3 releases; auto-migrates v2 manifests on read |
| Physical resource inventory & validation | Implemented | Checks PDFs, docs, spreadsheets, archives, images; detects broken links, deletions, empty 0-byte files, and exact SHA-256 moves |
| Route collision detection | Implemented | Flags exact and cross-platform case-insensitive collisions (`preservation/route-collision`) |
| Config inheritance & mismatch guard | Implemented | Inherits `basePath`/`trailingSlash` from saved manifests; rejects explicit mismatches with exit `2` |
| Validated `retire` & `restore` commands | Implemented | Rejects empty reasons, unknown targets (with hints), duplicate retirements, and dead `--replaced-by` links |
| Standalone bundled CLI (`packages/cli`) | Implemented | Zero runtime npm dependencies (`parse5`, `entities`, `zod` bundled with `THIRD_PARTY_NOTICES.md`) |
| Browser workbench (local-only) | Implemented | Shares `@openaccess-guard/core`, `@openaccess-guard/parser-static`, and `@openaccess-guard/reporters` directly |
| Redirect-file parsing (`_redirects`, `vercel.json`) | Planned (Sprint 2) | Not yet implemented |
| Optional Tier 2 Playwright + `axe-core` scan | Planned (Sprint 2) | Not yet implemented |
| Hosted web scanner / cloud accounts | Out of scope | Local-first by design |

---

## Accessibility Notice

Automated static HTML checks detect only a narrow subset of technical regressions (such as missing `alt` attributes on images and duplicate element IDs). **They do not certify WCAG compliance.** Always verify alt-text meaning, keyboard navigation, focus management, reading order, and screen-reader usability manually before publishing.

---

## Contributing & Governance

- [CONTRIBUTING.md](CONTRIBUTING.md)
- [SECURITY.md](SECURITY.md)
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- [CHANGELOG.md](CHANGELOG.md)
- [ROADMAP.md](ROADMAP.md)

## License

MIT — see [LICENSE](LICENSE).
