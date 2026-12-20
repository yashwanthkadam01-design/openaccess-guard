# Roadmap

OpenAccess Guard focuses strictly on local-first, deterministic release protection for public websites.

## Completed — Sprint 1 & Sprint 1.1 (`v0.2.1`)
- Shared TypeScript packages (`core`, `parser-static`, `reporters`, `cli`) with browser↔CLI parity
- Manifest v3 cumulative historical anchor and resource ledgers (with v2 auto-migration)
- Physical downloadable resource validation (PDF, docs, spreadsheets, images, archives, exact SHA-256 moves)
- Exact and cross-platform case-insensitive route collision detection
- Manifest configuration inheritance and exit-2 mismatch guardrails
- Validated `retire` and `restore` tombstones with audit history
- Zero-runtime-dependency bundled CLI tarball verified offline
- Local-first browser workbench with zero external font or network requests

## Planned — Sprint 2 (Not Yet Started)
- Static redirect-file parsing (`_redirects`, `vercel.json`, `netlify.toml`) to verify historical routes are actually redirected
- Optional Tier 2 Playwright + `axe-core` analyzer scoped to changed routes only
- Standalone static HTML diff report output and SARIF output for GitHub code scanning
- Configurable project file (`openaccess-guard.config.json`)

## Out of Scope
- Hosted cloud scanning services, user accounts, or telemetry
- AI-generated accessibility remediation or WCAG compliance certification claims
