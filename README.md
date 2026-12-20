# OpenAccess Guard

Keep public knowledge reachable through every release.

OpenAccess Guard is a local-first, MIT-licensed developer tool that compares a proposed static website or documentation build against its historical baseline before deployment. It catches removed pages, broken `#heading` fragment anchors, missing downloadable assets, and newly introduced accessibility regressions—without requiring accounts, telemetry, or AI services.

## Sprint 1 Status (`v0.2.0`)

- **Strict TypeScript workspace:** `packages/core`, `packages/parser-static`, `packages/reporters`, `packages/cli`
- **Standards-compliant HTML5 parsing:** Powered by `parse5` (ignores `<script>`, `<style>`, `<noscript>`, `<template>`, and HTML comments; preserves case-sensitive IDs; flags duplicate IDs; respects decorative `alt=""` except inside otherwise-unnamed links/buttons)
- **Canonical URL normalizer & symlink-safe walker:** Handles POSIX/Windows paths, `index.html` collapsing, `trailingSlash` modes (`preserve`, `always`, `never`, `ignore`), `basePath`, and `fs.realpath` traversal defense
- **Historical Manifest v2 (`.openaccess-guard/manifest.json`):** Zod-validated, deterministically sorted for clean Git diffs, SHA-256 fast-path cache reuse, `firstSeen`/`lastSeen` tracking across releases, and explicit `retire` tombstones
- **Zero-AI fuzzy replacement matcher:** Tokenized path Jaccard (`0.35`) + title/H1 Dice (`0.30`) + 64-bit SimHash Hamming (`0.35`) with copy-ready `_redirects` snippets
- **Interactive Release Diff Workbench:** Runs the exact same pure TypeScript parser, manifest merger, matcher, and diff engine in-browser on port 3000

## Quick Start

```bash
npm run build:packages
npm run typecheck
npm test
npm run test:pack
```

### CLI Examples

```bash
# Snapshot a baseline build into a versioned manifest
node packages/cli/dist/cli.js snapshot examples/before --out .openaccess-guard/manifest.json

# Compare baseline manifest against the broken example (exits 1)
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/broken

# Compare baseline manifest against the repaired example (exits 0)
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/repair

# Machine-readable JSON output
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/broken --format json

# Retire an intentionally removed route
node packages/cli/dist/cli.js retire /fees --manifest .openaccess-guard/manifest.json --reason "Consolidated into pricing"
```

## Exit Codes

- `0` — Passed (zero blocking regressions)
- `1` — Blocking regressions detected
- `2` — Operational or input error (missing path, empty build, symlink escape, invalid manifest/args)

## Accessibility Disclaimer

Automated checks detect only a subset of WCAG success criteria and cannot certify accessibility compliance. Manual assistive-technology testing and content review remain essential.

## License

MIT
