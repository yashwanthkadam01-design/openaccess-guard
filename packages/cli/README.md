# openaccess-guard

Keep public knowledge reachable through every release.

`openaccess-guard` is a local, deterministic differential checker for static sites. It compares a baseline (previous build folder or saved `manifest.json`) against a candidate build directory to catch removed pages, renamed historical `#anchor` links, deleted downloadable resources, route collisions, and newly introduced accessibility regressions.

## Usage

```bash
# Save a historical manifest (Manifest v3)
openaccess-guard snapshot ./dist --out .openaccess-guard/manifest.json

# Merge a new release while preserving historical anchors and resources
openaccess-guard snapshot ./dist --merge .openaccess-guard/manifest.json --out .openaccess-guard/manifest.json

# Compare baseline against candidate build
openaccess-guard compare .openaccess-guard/manifest.json ./dist

# Compare with JSON report output
openaccess-guard compare ./before ./after --format json --out report.json

# Explicitly retire a route, anchor, or resource
openaccess-guard retire /old-page/ --manifest .openaccess-guard/manifest.json --reason "Archived" --by maintainer

# Restore a retired target back to historical protection
openaccess-guard restore /old-page/ --manifest .openaccess-guard/manifest.json --reason "Re-opened" --by maintainer
```

## Exit codes

- `0` — Passed (no blocking regressions)
- `1` — Blocking regressions detected
- `2` — Operational or configuration error (including manifest config mismatches)

## Requirements

- Node.js `>=20`
- Zero runtime npm dependencies (runtime parser and validator are bundled; see `THIRD_PARTY_NOTICES.md`)

## License

MIT
