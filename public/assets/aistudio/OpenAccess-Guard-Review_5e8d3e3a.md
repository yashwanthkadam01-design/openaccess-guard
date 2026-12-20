# OpenAccess Guard • Release readiness review

20 December 2026 | Independent audit and candidate changes | [Source revision 46358d2](https://github.com/yashwanthkadam01-design/openaccess-guard/commit/46358d2ede71d3bace75a2184bb4d235a9ba135e)

## Decision

**Proceed to a review branch and supervised documentation pilots. Hold public release and mandatory merge checks.** The pushed v0.2.1 resolves the original installation failure. All 29 upstream tests passed on Linux with Node 24. Independent tests found additional issues, including a command that could silently replace the baseline with a report. The enclosed candidate corrects those issues. It retains version 0.2.1 for review only.

The GitHub integration returned HTTP 403 for both tree creation and branch creation. The browser had no authenticated GitHub session. There is no remote candidate branch, pull request, hosted run, merge or npm release from this review. Main was unchanged at the last check.

## Evidence and provenance

I retrieved the source using the GitHub connector at the pinned revision, checked the downloaded content against GitHub blob IDs, and reconstructed the source locally from the two implementation commits. The source in this kit has 77 files including the new regression suite. The local comparison covers 14 changed files with 272 insertions and 54 deletions. Local Git tree identifiers below identify file contents, not remote commits.

| Item | Identifier |
| --- | --- |
| Upstream commit | `46358d2ede71d3bace75a2184bb4d235a9ba135e` |
| Reconstructed baseline tree | `cb5c0e40a951f4346b4bd6bb2bcaf5a56dc79bc8` |
| Candidate tree | `61fa9ece7bdea1f2e00cc7b940285f2b5c4084cb` |
| CLI tarball SHA-256 on both Node versions | `e71516ae576f7fa2b551cf4e0cfad4428ce20f9bec02a5ffa3c3aea1c4dda3c5` |

## What the upstream push delivered

| Previous concern | Evidence at v0.2.1 | Remaining boundary |
| --- | --- | --- |
| Installation and peer dependencies | npm lockfile, esbuild 0.28 series and clean npm install succeeded | Hosted runner results remain unavailable |
| Historic destinations | Schema v3 and v2 migration tests passed. A separate three-release fixture retained two missing headings | Medium findings default to warnings |
| Download removal | Physical inventory and removed, moved, empty and missing-resource tests passed | No network checks or validation of PDF contents |
| Base path and route conflicts | Inheritance and collision tests passed | Extra edge cases required the candidate changes below |
| Retirement | Tests exercise unknown routes, replacements and restoration | Authorization of a retirement is a maintainer decision |
| Consumer installation | Bundled CLI installed offline into an empty-cache project and uninstalled | A fresh source build still needs build dependencies |
| Interface and repository hygiene | Workbench built, docs and templates present, uploaded reference assets absent from the reviewed source | Prior commits can retain previous attachments |

## Corrections made in the candidate

| Priority | Reproduced problem or engineering risk | Implementation and evidence |
| --- | --- | --- |
| Critical | Comparing with the same path for the baseline and report returned 0 and destroyed the baseline | Check file identity before writing. Direct and hard-link collisions now exit 2. The test checks unchanged bytes. |
| High | Direct writes could leave a truncated manifest if interrupted | Validate and write a temporary sibling file, flush it, then rename. Reject nonregular destinations. In-place history updates still work. No concurrent writer locking or power-loss simulation. |
| High | An explicit false mismatch override enabled a conflicting configuration | Parse boolean values, reject malformed options, misplaced flags, extra inputs and blank values. New negative tests expect exit 2. |
| High | A filename containing a literal # was truncated as a URL fragment | Encode physical filename delimiters before URL parsing. Regression tests distinguish literal # and literal percent sequences. |
| High | Files beneath a site mount could be confused with URLs outside that mount | Preserve repeated physical subdirectories. Exclude out-of-mount root-relative references from local validation. Independently review these external-to-build links. |
| Medium | Explicit download links without standard extensions could raise false alarms | Index linked physical resources even when they lack a configured extension. Stream resource hashing to avoid loading entire downloads into memory. |
| Medium | Snapshot accepted an extensionless output that compare refused | Detect a file by type and validate its contents. An extensionless ledger now survives snapshot, merge and comparison. |
| Medium | Workbench and CLI could select different winning pages during a collision | Preserve the first sorted source in both engines. Both still report the conflict. |
| Medium | Cache reuse could span different site settings or older tool versions | Restrict fast-path reuse to compatible tool version, base path, slash mode and default download configuration. Regenerate the baseline from a known published build when upgrading. |
| Medium | The packed CLI test could pass because a different rule still failed | Assert the exact /fees finding disappears and returns. Separate stderr warnings from JSON. Node 22 exposed this issue during retesting. |
| Maintenance | Vite warned about future native config loading. Template text suggested unrelated credentials | Use import.meta.dirname. Clarify no keys are needed. Update installation, demo, history and distribution instructions. |

## Final checks on clean local copies

| Gate | Linux Node 22.24.0 | Linux Node 24.24.0 |
| --- | --- | --- |
| npm ci --ignore-scripts | Passed | Passed |
| TypeScript checks | Passed | Passed |
| CLI bundle | Passed | Passed |
| Unit and integration suite | 40/40 | 40/40 |
| Empty-cache offline tarball install, CLI commands and uninstall | Passed | Passed |
| Vite production build | Passed | Passed |
| Tarball compressed / unpacked | 201.5 / 1170.9 KiB | 201.5 / 1170.9 KiB |
| Installed packages / disk usage | 1 / 1.14 MiB | 1 / 1.14 MiB |
| Single cold start reading | 159 ms | 189 ms |

The two runs exercised the same 40 tests. The suite gained 11 cases. Install used --no-fund and --no-audit for isolation. A separate npm audit returned zero reported vulnerabilities in this dependency snapshot. This is not a security certification. Cold start figures are single measurements.

**Browser checks.** Chromium 158.0.8127.0 loaded the local production build. Diff Report, Knowledge Vault, Live HTML Lab and CLI & JSON were opened in light and dark mode. Document width stayed within the viewport in 72 checks at 320, 360, 375, 390, 414, 768, 1024, 1280 and 1440 pixels. Eight desktop axe scans reported zero violations. No page errors, console errors or external requests were observed during these flows. The external harness blocked nonlocal requests and counted attempts. These checks do not prove every control works or establish WCAG compliance. Manual screen-reader and keyboard review, touch interaction, Safari and Firefox remain open.

## How to use the candidate

The package is a local pilot build. Use a dedicated empty folder next to the extracted package folder. Node 22 or 24 is recommended.

```bash
mkdir guard-pilot
cd guard-pilot
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund ../package/openaccess-guard-0.2.1.tgz
npm exec --offline -- openaccess-guard --version
npm exec --offline -- openaccess-guard compare ../source/examples/before ../source/examples/repair
```

The version should be 0.2.1 and the last command should exit 0. Replace repair with broken to exercise exit 1. Missing input returns 2. Remove the test installation with `npm uninstall openaccess-guard`.

For the source build use the six commands in source/README.md after entering source/. Skip git clone when using the delivered source. For an intentionally stricter documentation policy, add `--fail-on critical,high,medium` to compare. Missing historic anchors are medium severity. Persistent missing findings remain visible but do not block as fresh regressions. Never promote a baseline just to silence a failing check.

## Integration and rollback

The optional prepare-review.sh script runs under Git Bash, macOS or Linux. It clones the public repository in a new directory, insists on the exact audited commit, applies release.patch and runs the gates. Its remote clone step could not be executed here. The patch was tested independently by applying and reversing it against a clean reconstruction. Both resulting tree IDs matched.

If using an authenticated local Git environment, run from the extracted kit folder. Review the staged diff before the commit step.

```bash
bash prepare-review.sh
cd guard-review
git diff --cached
git commit -m "Protect release manifests and validate CLI and resource comparisons"
git push -u origin fix/guard-release-readiness-46358d2
```

Open a pull request against main. Do not publish the package as 0.2.1. Assign a fresh version after acceptance and rebuild from the merged revision. For rollback before commit, run `git apply --reverse --check --index ../release.patch` followed by `git apply --reverse --index ../release.patch` inside guard-review. After merging, revert only the reviewed change using GitHub's Revert action on that pull request. Restore a saved pre-migration manifest if needed. Avoid a hard reset or wholesale clean.

## Production sequence and release criteria

1. **Repository integration.** Allow repository-specific Contents write and Pull requests write for the integration or use an authenticated maintainer checkout. Require the three operating systems by two Node versions to report pass on the same candidate SHA. The current workflow already defines these jobs. Empty run history is inconclusive.
2. **Before a public package.** Verify ownership of the intended npm name, keep publication disabled until authorized, assign a distinct version, check third-party notices and package contents, and publish a checksum with release notes. Test the exact artifact in a clean consumer on each promised platform. Test Node 20 separately or narrow the advertised standalone support to tested versions.
3. **Before blocking documentation deployments.** Pilot in advisory mode on three independent static documentation projects with permission. Maintain a protected baseline from the last deployed release, record false positives by rule, and retain evidence of accepted corrections. Confirm whether old URLs redirect to their intended sections. A route disappearing from a folder is insufficient evidence that a live destination is broken.
4. **Next engineering priority.** Add hosting-specific redirect handling with loop, chain, old-fragment and wrong-target tests. Keep declared rules separate from observed responses. Add an example consumer workflow distinct from Guard's own test workflow. Keep the browser workbench local.
5. **Scale and accessibility.** Benchmark 100, 1,000 and 10,000-page builds including large PDFs. Record peak memory, elapsed time and failure behavior. Run keyboard and screen-reader checks on the workbench, especially retirement confirmation and report navigation. Do not promise performance or compliance before these measurements.
6. **Community evidence.** Track repeat use by independent repositories and links to actual fixes. Document what users restored and how recurrence was prevented. This audit does not establish independent adoption, eligibility or acceptance into a grant program.

## Evidence index

The release kit includes the tested source, a reversible Git patch, the CLI tarball, evidence/gate21-22.log, evidence/gate21-24.log, evidence/browser-results.json, the optional browser harness, a separate edge-case script and its output, the npm audit result, and SHA256SUMS. The raw logs retain local environment warnings for transparency. No credentials, production services or unrelated repositories were required.
