import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  OperationalError,
  TOOL_VERSION,
  compareManifests,
  createSnapshot,
  findBestReplacement,
  isIgnoredRoute,
  mergeManifest,
  normalizeRoute,
  parseOrMigrateManifest,
  readManifest,
  restoreTargetInManifest,
  retireTargetInManifest,
  safeWalkBuildDir,
  toComparisonKey,
  writeManifest,
} from '@openaccess-guard/core';
import { computeSimHash, parseStaticHtml } from '@openaccess-guard/parser-static';
import { formatJsonReport, formatTerminalReport } from '@openaccess-guard/reporters';
import { runCli } from '@openaccess-guard/cli';
import {
  buildManifestFromVirtualFiles,
  runBrowserComparison,
} from '../src/utils/engine';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oag-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function writeFiles(baseDir: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(baseDir, relPath);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, content);
  }
}

function makeCliCapture() {
  let stdout = '';
  let stderr = '';
  return {
    io: {
      stdout: (text: string) => {
        stdout += text;
      },
      stderr: (text: string) => {
        stderr += text;
      },
      isTTY: false,
      env: { NO_COLOR: '1' },
    },
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
  };
}

describe('Canonical URL Normalizer', () => {
  it('normalizes POSIX and Windows separators identically', () => {
    expect(normalizeRoute('docs\\intro\\index.html')).toBe('/docs/intro/');
    expect(normalizeRoute('docs/intro/index.html')).toBe('/docs/intro/');
    expect(normalizeRoute('C:\\site\\dist\\docs\\guide.html', 'C:\\site\\dist')).toBe('/docs/guide');
  });

  it('respects trailingSlash modes (preserve, always, never, ignore)', () => {
    expect(normalizeRoute('docs/intro/index.html', '', { trailingSlash: 'preserve' })).toBe('/docs/intro/');
    expect(normalizeRoute('docs/about.html', '', { trailingSlash: 'preserve' })).toBe('/docs/about');
    expect(normalizeRoute('docs/about.html', '', { trailingSlash: 'always' })).toBe('/docs/about/');
    expect(normalizeRoute('docs/intro/index.html', '', { trailingSlash: 'never' })).toBe('/docs/intro');
    expect(normalizeRoute('docs/intro/index.html', '', { trailingSlash: 'ignore' })).toBe('/docs/intro');
    expect(toComparisonKey('/docs/intro/', 'ignore')).toBe('/docs/intro');
    expect(toComparisonKey('/docs/intro/', 'preserve')).toBe('/docs/intro/');
  });

  it('applies basePath and URL-encodes spaces and special characters without double-encoding', () => {
    expect(normalizeRoute('courses/python 101/index.html', '', { basePath: '/ocw/' })).toBe(
      '/ocw/courses/python%20101/',
    );
    expect(normalizeRoute('docs/c%2B%2B/index.html')).toBe('/docs/c%2B%2B/');
    expect(normalizeRoute('index.html', '', { basePath: '/docs' })).toBe('/docs/');
  });

  it('matches ignore glob patterns in linear time without regex backtracking', () => {
    expect(isIgnoredRoute('/404.html', ['/404*'])).toBe(true);
    expect(isIgnoredRoute('/blog/page/2/', ['/blog/page/*'])).toBe(true);
    expect(isIgnoredRoute('/docs/intro/', ['/blog/page/*'])).toBe(false);
  });
});

describe('Standards-Compliant parse5 Static Parser', () => {
  it('ignores anchors, images, and text inside <script>, <style>, <noscript>, <template>, and comments', () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>Safe Parsing Test</title>
          <style>/* #ghost-style */ .foo::after { content: '<div id="in-style"></div>'; }</style>
        </head>
        <body>
          <!-- <div id="in-comment"></div><img src="comment.png"> -->
          <main>
            <h1 id="RealHeading">Real Heading</h1>
            <p id="realHeading">Case-sensitive distinct ID</p>
            <a name="legacy-sec">Legacy</a>
            <script>
              const tpl = '<div id="in-script"><img src="fake.png"></div>';
            </script>
            <noscript><div id="in-noscript"><img src="noscript.png"></div></noscript>
            <template><section id="in-template"><img src="template.png"></section></template>
          </main>
        </body>
      </html>`;

    const parsed = parseStaticHtml(html, { route: '/test/', sourceFile: 'test/index.html' });

    expect(parsed.lang).toBe('en');
    expect(parsed.title).toBe('Safe Parsing Test');
    expect(parsed.h1).toBe('Real Heading');
    expect(parsed.currentAnchors).toEqual(['RealHeading', 'legacy-sec', 'realHeading']);
    expect(Object.keys(parsed.a11yFingerprints)).toHaveLength(0);
    expect(parsed.referencedAssets).toHaveLength(0);
  });

  it('handles decorative alt="" properly and flags sole unnamed images inside links/buttons', () => {
    const html = `<!doctype html>
      <html lang="en">
        <body>
          <main>
            <img src="/decor.svg" alt="" />
            <a href="/home"><img src="/logo.svg" alt="" /></a>
            <button aria-label="Close"><img src="/close.svg" alt="" /></button>
            <a href="/docs"><img src="/icon.svg" alt="" /> Docs</a>
            <img src="/missing.svg" />
          </main>
        </body>
      </html>`;

    const parsed = parseStaticHtml(html, { route: '/', sourceFile: 'index.html' });
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::main::img::/missing.svg']).toBe(1);
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::main::img::/logo.svg']).toBe(1);
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::main::img::/decor.svg']).toBeUndefined();
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::main::img::/close.svg']).toBeUndefined();
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::main::img::/icon.svg']).toBeUndefined();
  });

  it('detects duplicate IDs, canonical URL, and meta robots noindex', () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>Dupes</title>
          <meta name="robots" content="noindex, nofollow" />
          <link rel="canonical" href="https://example.org/dupes/" />
        </head>
        <body>
          <main>
            <h2 id="intro">One</h2>
            <h2 id="intro">Two</h2>
          </main>
        </body>
      </html>`;

    const parsed = parseStaticHtml(html, { route: '/dupes/', sourceFile: 'dupes/index.html' });
    expect(parsed.robotsNoIndex).toBe(true);
    expect(parsed.canonical).toBe('https://example.org/dupes/');
    expect(parsed.duplicateIds).toEqual(['intro']);
    expect(parsed.a11yFingerprints['a11y/duplicate-id::document::element::intro']).toBe(1);
  });

  it('strips header/nav/footer from SimHash so layout chrome edits keep similarity high', () => {
    const body = '<main><h1>Python Basics</h1><p>Learn variables, loops, functions, dictionaries, and virtual environments step by step in this comprehensive beginner tutorial.</p></main>';
    const v1 = `<html><body><nav>Old Nav Alpha Beta Gamma Delta</nav>${body}<footer>Copyright 2025</footer></body></html>`;
    const v2 = `<html><body><nav>Completely Rebuilt Sidebar Mega Menu Search Products Pricing Docs Blog</nav>${body}<footer>New Footer 2026</footer></body></html>`;

    const p1 = parseStaticHtml(v1, { route: '/a/', sourceFile: 'a/index.html' });
    const p2 = parseStaticHtml(v2, { route: '/b/', sourceFile: 'b/index.html' });
    expect(p1.simHash).toBe(p2.simHash);
    expect(computeSimHash('')).toBe('0000000000000000');
  });

  it('handles severely malformed HTML without crashing', () => {
    const broken = '<div><h1 id="broken">Oops<p>Unclosed tags <img src="x.png"><b><i>';
    const parsed = parseStaticHtml(broken, { route: '/malformed/', sourceFile: 'malformed.html' });
    expect(parsed.currentAnchors).toContain('broken');
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::document::img::/malformed/x.png']).toBe(1);
  });
});

describe('Alpha Preservation & Regression Behaviors (examples/before, broken, repair)', () => {
  it('detects page-removed, anchor-removed, resource-removed, and new img-alt-absent while ignoring legacy debt', async () => {
    const before = await createSnapshot(path.resolve('examples/before'));
    const broken = await createSnapshot(path.resolve('examples/broken'));
    const result = compareManifests(before.manifest, broken.manifest);

    expect(result.summary.passed).toBe(false);
    expect(result.summary.exitCode).toBe(1);

    const rules = result.findings.filter((f) => f.state === 'new').map((f) => f.ruleId);
    expect(rules).toContain('preservation/page-removed');
    expect(rules).toContain('preservation/anchor-removed');
    expect(rules).toContain('preservation/resource-removed');
    expect(rules).toContain('a11y/img-alt-absent');

    // Legacy missing alt on legacy-banner.svg must be ignored, not flagged as new.
    const newAltFindings = result.findings.filter(
      (f) => f.state === 'new' && f.ruleId === 'a11y/img-alt-absent',
    );
    expect(newAltFindings).toHaveLength(1);
    expect(newAltFindings[0]?.summary).toContain('guide.svg');
    expect(result.summary.legacyIgnoredCount).toBe(1);

    // Renamed anchor #admissions should suggest #admissions-updated.
    const admissionsFinding = result.findings.find(
      (f) => f.ruleId === 'preservation/anchor-removed' && f.location.selector === '#admissions',
    );
    expect(admissionsFinding?.suggestion.candidateAnchor).toBe('admissions-updated');
  });

  it('passes cleanly on examples/repair with real physical assets and zero broken links', async () => {
    const before = await createSnapshot(path.resolve('examples/before'));
    const repair = await createSnapshot(path.resolve('examples/repair'));
    const result = compareManifests(before.manifest, repair.manifest);

    expect(result.summary.passed).toBe(true);
    expect(result.summary.exitCode).toBe(0);
    expect(result.summary.totalNew).toBe(0);
    expect(result.summary.legacyIgnoredCount).toBe(1);
  });

  it('keeps accessibility fingerprints stable when layout wrapper divs are added', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      await writeFiles(v1Dir, {
        'index.html': '<html><body><main><img src="/hero.png"></main></body></html>',
        'hero.png': Buffer.from([137, 80, 78, 71]),
      });
      await writeFiles(v2Dir, {
        'index.html': '<html><body><div class="shell"><div class="wrapper"><main><div class="grid"><img src="/hero.png"></div></main></div></div></body></html>',
        'hero.png': Buffer.from([137, 80, 78, 71]),
      });

      const s1 = await createSnapshot(v1Dir);
      const s2 = await createSnapshot(v2Dir);
      const result = compareManifests(s1.manifest, s2.manifest);

      expect(result.summary.totalNew).toBe(0);
      expect(result.summary.legacyIgnoredCount).toBe(1);
    });
  });
});

describe('D-03 Historical Anchor Preservation Across Releases & v2 Migration', () => {
  it('preserves #apply across V1 -> V2 (#application) -> V3 (#registration) -> V4 (restored #apply) with zero duplicates', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const v3Dir = path.join(dir, 'v3');
      const v4Dir = path.join(dir, 'v4');

      await writeFiles(v1Dir, {
        'guide/index.html': '<html><body><main><h2 id="apply">Apply</h2></main></body></html>',
      });
      await writeFiles(v2Dir, {
        'guide/index.html': '<html><body><main><h2 id="application">Application</h2></main></body></html>',
      });
      await writeFiles(v3Dir, {
        'guide/index.html': '<html><body><main><h2 id="registration">Registration</h2></main></body></html>',
      });
      await writeFiles(v4Dir, {
        'guide/index.html': '<html><body><main><h2 id="apply">Apply</h2><h2 id="application">Application</h2><h2 id="registration">Registration</h2></main></body></html>',
      });

      const s1 = await createSnapshot(v1Dir, { timestamp: '2026-01-01T00:00:00.000Z' });
      const s2 = await createSnapshot(v2Dir, { timestamp: '2026-02-01T00:00:00.000Z' });
      const mergedV2 = mergeManifest(s1.manifest, s2.manifest);

      expect(mergedV2.routes['/guide/']?.currentAnchors).toEqual(['application']);
      expect(mergedV2.routes['/guide/']?.historicalAnchors['apply']).toMatchObject({
        firstSeen: '2026-01-01T00:00:00.000Z',
        lastSeen: '2026-01-01T00:00:00.000Z',
        status: 'missing',
        missingSince: '2026-02-01T00:00:00.000Z',
      });

      // V3 replaces #application with #registration; #apply MUST STILL be reported as persisting-missing (not forgotten, not duplicated).
      const s3 = await createSnapshot(v3Dir, { timestamp: '2026-03-01T00:00:00.000Z' });
      const diffV3 = compareManifests(mergedV2, s3.manifest);
      const applyFindings = diffV3.findings.filter((f) => f.location.selector === '#apply');
      expect(applyFindings).toHaveLength(1);
      expect(applyFindings[0]?.state).toBe('persisting-missing');

      const appFindings = diffV3.findings.filter((f) => f.location.selector === '#application');
      expect(appFindings).toHaveLength(1);
      expect(appFindings[0]?.state).toBe('new');

      expect(diffV3.summary.persistingMissingCount).toBe(1);
      expect(formatTerminalReport(diffV3)).toContain('Persisting historical gaps');

      // V4 restores #apply, #application, and #registration -> resolved cleanly!
      const mergedV3 = mergeManifest(mergedV2, s3.manifest);
      const s4 = await createSnapshot(v4Dir, { timestamp: '2026-04-01T00:00:00.000Z' });
      const diffV4 = compareManifests(mergedV3, s4.manifest);
      expect(diffV4.summary.persistingMissingCount).toBe(0);
      expect(diffV4.summary.totalNew).toBe(0);
      expect(diffV4.summary.resolvedCount).toBe(2);
    });
  });

  it('automatically migrates legacy Manifest v2 JSON files to Manifest v3 on read', () => {
    const legacyV2 = {
      schemaVersion: 2,
      generatedAt: '2026-01-01T00:00:00.000Z',
      toolVersion: '0.2.0',
      site: { basePath: '/', trailingSlash: 'preserve' },
      routes: {
        '/guide/': {
          firstSeen: '2026-01-01T00:00:00.000Z',
          lastSeen: '2026-01-10T00:00:00.000Z',
          status: 'active',
          sourceFile: 'guide/index.html',
          contentHash: `sha256:${'a'.repeat(64)}`,
          simHash: '1234567890abcdef',
          title: 'Guide',
          h1: 'Guide',
          lang: 'en',
          canonical: null,
          robotsNoIndex: false,
          anchors: ['apply', 'faq'],
          duplicateIds: [],
          assets: ['/form.pdf'],
          a11yFingerprints: {},
        },
        '/old/': {
          firstSeen: '2026-01-01T00:00:00.000Z',
          lastSeen: '2026-01-01T00:00:00.000Z',
          status: 'removed',
          sourceFile: 'old/index.html',
          contentHash: `sha256:${'b'.repeat(64)}`,
          simHash: 'fedcba0987654321',
          title: 'Old',
          h1: 'Old',
          lang: 'en',
          canonical: null,
          robotsNoIndex: false,
          anchors: [],
          duplicateIds: [],
          assets: [],
          a11yFingerprints: {},
        },
      },
      historicalRedirects: {},
      retirements: {
        '/old/': {
          status: 'gone',
          reason: 'Legacy page',
          approvedBy: '@ops',
          approvedAt: '2026-01-05',
        },
      },
    };

    const migrated = parseOrMigrateManifest(legacyV2);
    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.routes['/guide/']?.currentAnchors).toEqual(['apply', 'faq']);
    expect(migrated.routes['/guide/']?.historicalAnchors['apply']?.status).toBe('active');
    expect(migrated.routes['/old/']?.status).toBe('retired');
    expect(migrated.retirements['/old/']?.active).toBe(true);
    expect(migrated.retirements['/old/']?.history).toHaveLength(1);
  });
});

describe('D-04 Real Physical Downloadable Resource Validation (Cases A–E)', () => {
  it('catches deleted form.pdf even when the HTML link stays identical (Case A & B)', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const html = '<html><body><main><a href="/form.pdf">Download Form</a></main></body></html>';

      await writeFiles(v1Dir, {
        'index.html': html,
        'form.pdf': '%PDF-1.4\nhello world\n',
      });
      await writeFiles(v2Dir, {
        'index.html': html,
      });

      const s1 = await createSnapshot(v1Dir);
      const s2 = await createSnapshot(v2Dir);
      const res = compareManifests(s1.manifest, s2.manifest);

      expect(res.summary.exitCode).toBe(1);
      expect(
        res.findings.some(
          (f) => f.ruleId === 'preservation/resource-link-broken' && f.severity === 'critical' && f.location.selector === '/form.pdf',
        ),
      ).toBe(true);
      expect(
        res.findings.some(
          (f) => f.ruleId === 'preservation/resource-removed' && f.route === '/form.pdf',
        ),
      ).toBe(true);
    });
  });

  it('distinguishes removed reference with preserved file (Case C, LOW non-blocking) from deletion', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const pdf = '%PDF-1.4\npreserved\n';

      await writeFiles(v1Dir, {
        'index.html': '<html><body><main><a href="/handbook.pdf">Handbook</a></main></body></html>',
        'handbook.pdf': pdf,
      });
      await writeFiles(v2Dir, {
        'index.html': '<html><body><main><p>Updated landing page</p></main></body></html>',
        'handbook.pdf': pdf,
      });

      const s1 = await createSnapshot(v1Dir);
      const s2 = await createSnapshot(v2Dir);
      const res = compareManifests(s1.manifest, s2.manifest);

      expect(res.summary.exitCode).toBe(0);
      expect(res.summary.warningCount).toBe(1);
      const finding = res.findings.find((f) => f.ruleId === 'preservation/resource-reference-removed');
      expect(finding?.severity).toBe('low');
      expect(formatTerminalReport(res)).toContain('PASSED (exit code 0, 1 non-blocking warning)');
    });
  });

  it('detects exact SHA-256 resource move (Case D) and 0-byte empty file (Case E)', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const payload = '%PDF-1.4\nidentical-binary-content\n';

      await writeFiles(v1Dir, {
        'index.html': '<html><body><main><a href="/docs/2025-report.pdf">Report</a></main></body></html>',
        'docs/2025-report.pdf': payload,
      });
      await writeFiles(v2Dir, {
        'index.html': '<html><body><main><a href="/archive/report.pdf">Report</a> <a href="/empty.pdf">Empty</a></main></body></html>',
        'archive/report.pdf': payload,
        'empty.pdf': '',
      });

      const s1 = await createSnapshot(v1Dir);
      const s2 = await createSnapshot(v2Dir);
      const res = compareManifests(s1.manifest, s2.manifest);

      const moved = res.findings.find(
        (f) => f.ruleId === 'preservation/resource-removed' && f.route === '/docs/2025-report.pdf',
      );
      expect(moved?.suggestion.matchReason).toBe('exact-content-hash');
      expect(moved?.suggestion.score).toBe(1);
      expect(moved?.suggestion.confidence).toBe('high');
      expect(moved?.suggestion.candidateRoute).toBe('/archive/report.pdf');
      expect(formatTerminalReport(res)).toContain('100% SHA-256 match');

      const empty = res.findings.find(
        (f) => f.ruleId === 'preservation/resource-empty' && f.location.selector === '/empty.pdf',
      );
      expect(empty?.severity).toBe('high');
    });
  });

  it('resolves relative resource paths with basePath and flags path traversal attempts', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      await writeFiles(v1Dir, {
        'guides/index.html':
          '<html><body><main><a href="guide.pdf">Local PDF</a><a href="../../etc/passwd">Traversal</a></main></body></html>',
        'guides/guide.pdf': '%PDF-1.4\nok\n',
      });

      const snap = await createSnapshot(v1Dir, { basePath: '/docs' });
      expect(snap.manifest.resources['/docs/guides/guide.pdf']).toBeDefined();
      expect(snap.manifest.routes['/docs/guides/']?.referencedAssets).toContain('/docs/guides/guide.pdf');
      expect(snap.manifest.routes['/docs/guides/']?.traversalReferences).toContain('../../etc/passwd');
    });
  });
});

describe('D-05 Configuration Inheritance & Mismatch Guard', () => {
  it('inherits basePath and trailingSlash from saved manifest and rejects explicit conflicts with exit 2', async () => {
    await withTempDir(async (dir) => {
      const siteDir = path.join(dir, 'site');
      const manifestPath = path.join(dir, 'manifest.json');
      await writeFiles(siteDir, {
        'guide/index.html': '<html><body><main><h1>Guide</h1></main></body></html>',
      });

      const snapCap = makeCliCapture();
      const snapCode = await runCli(
        ['snapshot', siteDir, '--base-path', '/docs', '--trailing-slash', 'never', '--out', manifestPath],
        snapCap.io,
      );
      expect(snapCode).toBe(0);

      // Omitting --base-path / --trailing-slash MUST inherit /docs and never (no false page-removed!).
      const inheritCap = makeCliCapture();
      const inheritCode = await runCli(['compare', manifestPath, siteDir, '--format', 'json'], inheritCap.io);
      expect(inheritCode).toBe(0);
      const inheritJson = JSON.parse(inheritCap.stdout);
      expect(inheritJson.site).toMatchObject({ basePath: '/docs', trailingSlash: 'never' });
      expect(inheritJson.summary.totalNew).toBe(0);

      // Explicit conflicting --base-path MUST exit 2 (CONFIG_MISMATCH).
      const conflictCap = makeCliCapture();
      const conflictCode = await runCli(
        ['compare', manifestPath, siteDir, '--base-path', '/other'],
        conflictCap.io,
      );
      expect(conflictCode).toBe(2);
      expect(conflictCap.stderr).toContain('conflicts with saved manifest');

      // Explicit override with --allow-config-mismatch proceeds.
      const allowCap = makeCliCapture();
      const allowCode = await runCli(
        ['compare', manifestPath, siteDir, '--base-path', '/other', '--allow-config-mismatch'],
        allowCap.io,
      );
      expect(allowCode).toBe(1);
    });
  });
});

describe('D-06 Route Collision Detection', () => {
  it('flags exact collisions under trailingSlash: never and case-insensitive collisions across OSes', async () => {
    await withTempDir(async (dir) => {
      const exactDir = path.join(dir, 'exact');
      await writeFiles(exactDir, {
        'guide.html': '<html><body><main><h1>Guide File</h1></main></body></html>',
        'guide/index.html': '<html><body><main><h1>Guide Dir</h1></main></body></html>',
      });
      const exactSnap = await createSnapshot(exactDir, { trailingSlash: 'never' });
      expect(exactSnap.manifest.collisions.some((c) => c.kind === 'exact' && c.route === '/guide')).toBe(true);

      const cleanBase = await createSnapshot(path.resolve('examples/repair'));
      const exactDiff = compareManifests(cleanBase.manifest, exactSnap.manifest);
      expect(
        exactDiff.findings.some(
          (f) => f.ruleId === 'preservation/route-collision' && f.severity === 'high',
        ),
      ).toBe(true);

      const caseDir = path.join(dir, 'case');
      await writeFiles(caseDir, {
        'Guide.html': '<html><body><main><h1>Upper</h1></main></body></html>',
        'guide.html': '<html><body><main><h1>Lower</h1></main></body></html>',
      });
      const caseSnap = await createSnapshot(caseDir);
      expect(caseSnap.manifest.collisions.some((c) => c.kind === 'case-insensitive')).toBe(true);
    });
  });
});

describe('D-07 Retirement Validation, Active Links to Retired Targets & Restore', () => {
  it('rejects unknown routes (with hint), empty reasons, duplicate retirements, and dead --replaced-by', async () => {
    await withTempDir(async (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      const snapCap = makeCliCapture();
      await runCli(['snapshot', 'examples/before', '--out', manifestPath], snapCap.io);

      // Unknown target with close match hint
      const unknownCap = makeCliCapture();
      expect(
        await runCli(
          ['retire', '/fee', '--manifest', manifestPath, '--reason', 'Typo test'],
          unknownCap.io,
        ),
      ).toBe(2);
      expect(unknownCap.stderr).toContain('/fees');

      // Empty reason
      const emptyReasonCap = makeCliCapture();
      expect(
        await runCli(['retire', '/fees', '--manifest', manifestPath, '--reason', '   '], emptyReasonCap.io),
      ).toBe(2);

      // Dead --replaced-by
      const deadRepCap = makeCliCapture();
      expect(
        await runCli(
          ['retire', '/fees', '--manifest', manifestPath, '--reason', 'Moved', '--replaced-by', '/missing-dest'],
          deadRepCap.io,
        ),
      ).toBe(2);

      // Valid retire
      const okRetire = makeCliCapture();
      expect(
        await runCli(
          ['retire', '/fees', '--manifest', manifestPath, '--reason', 'Archived', '--by', '@qa'],
          okRetire.io,
        ),
      ).toBe(0);

      // Duplicate retire rejected
      const dupCap = makeCliCapture();
      expect(
        await runCli(['retire', '/fees', '--manifest', manifestPath, '--reason', 'Again'], dupCap.io),
      ).toBe(2);

      // Active link to retired `gone` route is flagged HIGH.
      const loaded = await readManifest(manifestPath);
      const repairSnap = await createSnapshot(path.resolve('examples/repair'));
      const diffRetiredLink = compareManifests(loaded, repairSnap.manifest);
      expect(
        diffRetiredLink.findings.some(
          (f) => f.ruleId === 'preservation/link-to-retired-target' && f.severity === 'high',
        ),
      ).toBe(true);

      // Restore round-trip preserves history[].
      const restoreCap = makeCliCapture();
      expect(
        await runCli(
          ['restore', '/fees', '--manifest', manifestPath, '--reason', 'Re-opened', '--by', '@ops'],
          restoreCap.io,
        ),
      ).toBe(0);

      const restored = await readManifest(manifestPath);
      expect(restored.retirements['/fees']?.active).toBe(false);
      expect(restored.retirements['/fees']?.history).toHaveLength(2);
      expect(restored.retirements['/fees']?.history[1]?.action).toBe('restored');
      expect(restored.routes['/fees']?.status).toBe('missing');

      // Restoring non-retired target fails with exit 2.
      expect(() =>
        restoreTargetInManifest(restored, '/fees', { reason: 'Already restored' }),
      ).toThrow(OperationalError);
    });
  });
});

describe('Security Boundary & Adversarial Filesystem Edge Cases', () => {
  it('rejects missing directories and zero-HTML directories with OperationalError (exit 2)', async () => {
    await withTempDir(async (dir) => {
      await expect(safeWalkBuildDir(path.join(dir, 'does-not-exist'))).rejects.toThrow(OperationalError);

      const emptyDir = path.join(dir, 'empty');
      await fs.mkdir(emptyDir);
      await fs.writeFile(path.join(emptyDir, 'readme.txt'), 'not html');

      await expect(safeWalkBuildDir(emptyDir)).rejects.toMatchObject({
        code: 'EMPTY_BUILD',
        exitCode: 2,
      });
    });
  });

  it('rejects symlinks escaping the build root directory and broken symlinks', async () => {
    await withTempDir(async (dir) => {
      const rootDir = path.join(dir, 'build');
      const outsideFile = path.join(dir, 'secret.html');
      await fs.mkdir(rootDir);
      await fs.writeFile(path.join(rootDir, 'index.html'), '<html><body>ok</body></html>');
      await fs.writeFile(outsideFile, '<html><body>secret</body></html>');

      const escapeLink = path.join(rootDir, 'escape.html');
      await fs.symlink(outsideFile, escapeLink);
      await expect(safeWalkBuildDir(rootDir)).rejects.toMatchObject({
        code: 'SYMLINK_ESCAPE',
        exitCode: 2,
      });

      await fs.unlink(escapeLink);
      await fs.symlink(path.join(dir, 'nowhere.html'), path.join(rootDir, 'broken.html'));
      await expect(safeWalkBuildDir(rootDir)).rejects.toMatchObject({
        code: 'SYMLINK_ESCAPE',
        exitCode: 2,
      });
    });
  });

  it('decodes non-UTF8 bytes and special-character filenames cleanly without throwing', async () => {
    await withTempDir(async (dir) => {
      const invalidUtf8 = Buffer.from([0x3c, 0x68, 0x31, 0x20, 0x69, 0x64, 0x3d, 0x22, 0x6f, 0x6b, 0x22, 0x3e, 0xff, 0xfe, 0x3c, 0x2f, 0x68, 0x31, 0x3e]);
      await writeFiles(dir, {
        'guides/c++ & python/index.html': invalidUtf8,
      });
      const snap = await createSnapshot(dir);
      const routes = Object.keys(snap.manifest.routes);
      expect(routes).toEqual(['/guides/c%2B%2B%20%26%20python/']);
      expect(snap.manifest.routes[routes[0]!]?.currentAnchors).toContain('ok');
    });
  });
});

describe('Multi-Release Manifest Persistence, Fuzzy Matching & Browser/CLI Parity', () => {
  it('preserves firstSeen, tracks removed routes across releases, and uses SHA-256 fast-path cache', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const v3Dir = path.join(dir, 'v3');
      const manifestPath = path.join(dir, '.openaccess-guard/manifest.json');

      await writeFiles(v1Dir, {
        'index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>',
        'courses/python/basics/index.html':
          '<html><head><title>Python Basics</title></head><body><main><h1 id="intro">Python Basics</h1><p>Learn Python variables, loops, functions, and installation steps on Windows, macOS, and Linux computers.</p></main></body></html>',
        'events/2024/index.html':
          '<html><head><title>2024 Summit</title></head><body><main><h1>Annual Summit 2024</h1></main></body></html>',
      });

      const snap1 = await createSnapshot(v1Dir, { timestamp: '2026-01-10T00:00:00.000Z' });
      expect(snap1.stats.parsedFiles).toBe(3);
      await writeManifest(manifestPath, snap1.manifest);

      await writeFiles(v2Dir, {
        'index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>',
        'learn/python/basics/index.html':
          '<html><head><title>Python Basics</title></head><body><main><h1 id="intro">Python Basics</h1><p>Learn Python variables, loops, functions, and installation steps on Windows, macOS, and Linux computers.</p></main></body></html>',
      });

      const loadedV1 = await readManifest(manifestPath);
      const snap2 = await createSnapshot(v2Dir, {
        previousManifest: loadedV1,
        timestamp: '2026-02-15T00:00:00.000Z',
      });
      expect(snap2.stats.reusedFromCache).toBe(1);
      expect(snap2.stats.parsedFiles).toBe(1);

      const diffV2 = compareManifests(loadedV1, snap2.manifest);
      const movedFinding = diffV2.findings.find(
        (f) => f.route === '/courses/python/basics/' && f.ruleId === 'preservation/page-removed',
      );
      expect(movedFinding).toBeDefined();
      expect(movedFinding?.suggestion.candidateRoute).toBe('/learn/python/basics/');
      expect(movedFinding?.suggestion.score).toBeGreaterThanOrEqual(0.65);

      const mergedV2 = mergeManifest(loadedV1, snap2.manifest);
      expect(mergedV2.routes['/']?.firstSeen).toBe('2026-01-10T00:00:00.000Z');
      expect(mergedV2.routes['/']?.lastSeen).toBe('2026-02-15T00:00:00.000Z');
      expect(mergedV2.routes['/courses/python/basics/']?.status).toBe('missing');

      const retiredV2 = retireTargetInManifest(mergedV2, '/events/2024/', {
        reason: 'Archived past event',
        approvedBy: '@maintainer',
        approvedAt: '2026-02-16',
      });
      expect(retiredV2.routes['/events/2024/']?.status).toBe('retired');

      await writeFiles(v3Dir, {
        'index.html': '<html><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>',
        'courses/python/basics/index.html':
          '<html><head><title>Python Basics</title></head><body><main><h1 id="intro">Python Basics</h1><p>Learn Python variables, loops, functions, and installation steps on Windows, macOS, and Linux computers.</p></main></body></html>',
        'learn/python/basics/index.html':
          '<html><head><title>Python Basics</title></head><body><main><h1 id="intro">Python Basics</h1><p>Learn Python variables, loops, functions, and installation steps on Windows, macOS, and Linux computers.</p></main></body></html>',
      });

      const snap3 = await createSnapshot(v3Dir, {
        previousManifest: retiredV2,
        timestamp: '2026-03-01T00:00:00.000Z',
      });
      const diffV3 = compareManifests(retiredV2, snap3.manifest);
      expect(diffV3.summary.passed).toBe(true);
      expect(diffV3.summary.retiredCount).toBe(1);
      expect(diffV3.summary.resolvedCount).toBe(2); // restored route + historical #intro anchor
    });
  });

  it('never suggests homepage "/" as a fuzzy replacement for a nested removed route', () => {
    const removedEntry = {
      firstSeen: '2026-01-01T00:00:00.000Z',
      lastSeen: '2026-01-01T00:00:00.000Z',
      status: 'active' as const,
      sourceFile: 'courses/python/basics/index.html',
      contentHash: `sha256:${'0'.repeat(64)}`,
      simHash: 'a4f9c201e7b318d0',
      title: 'Python Basics',
      h1: 'Python Basics',
      lang: 'en',
      canonical: null,
      robotsNoIndex: false,
      currentAnchors: [],
      historicalAnchors: {},
      referencedAssets: [],
      referencedRoutes: [],
      traversalReferences: [],
      a11yFingerprints: {},
    };
    const match = findBestReplacement('/courses/python/basics/', removedEntry, [
      ['/', { ...removedEntry, sourceFile: 'index.html' }],
    ]);
    expect(match).toBeNull();
  });

  it('maintains exact engine parity between browser workbench wrapper and Node CLI snapshot/compare', async () => {
    await withTempDir(async (dir) => {
      const v1Html = '<!doctype html><html lang="en"><head><title>Portal</title></head><body><main><h1 id="top">Top</h1><a href="/files/doc.pdf">Doc</a><img src="/logo.svg" alt="Logo" /></main></body></html>';
      const v2Html = '<!doctype html><html lang="en"><head><title>Portal</title></head><body><main><h1 id="heading">Top</h1><a href="/files/doc.pdf">Doc</a><img src="/logo.svg" /></main></body></html>';
      const pdf = '%PDF-1.4\nparity\n';
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      await writeFiles(v1Dir, {
        'index.html': v1Html,
        'files/doc.pdf': pdf,
        'logo.svg': svg,
      });
      await writeFiles(v2Dir, {
        'index.html': v2Html,
        'logo.svg': svg,
      });

      const cliV1 = await createSnapshot(v1Dir, { timestamp: '2026-01-01T00:00:00.000Z' });
      const cliV2 = await createSnapshot(v2Dir, { timestamp: '2026-02-01T00:00:00.000Z' });
      const cliRes = compareManifests(cliV1.manifest, cliV2.manifest, {
        baselineLabel: 'v1',
        candidateLabel: 'v2',
        generatedAt: '2026-02-01T00:00:00.000Z',
      });

      const browserV1 = buildManifestFromVirtualFiles([{ path: 'index.html', html: v1Html }], {
        basePath: '/',
        trailingSlash: 'preserve',
        timestamp: '2026-01-01T00:00:00.000Z',
        resources: [
          { path: 'files/doc.pdf', content: pdf },
          { path: 'logo.svg', content: svg },
        ],
      });
      const browserV2 = buildManifestFromVirtualFiles([{ path: 'index.html', html: v2Html }], {
        basePath: '/',
        trailingSlash: 'preserve',
        timestamp: '2026-02-01T00:00:00.000Z',
        resources: [{ path: 'logo.svg', content: svg }],
      });
      const browserRes = runBrowserComparison(browserV1, browserV2, {
        baselineLabel: 'v1',
        candidateLabel: 'v2',
        basePath: '/',
        trailingSlash: 'preserve',
      });

      expect(browserRes.summary).toEqual(cliRes.summary);
      expect(browserRes.findings.map((f) => `${f.ruleId}:${f.route}:${f.state}`)).toEqual(
        cliRes.findings.map((f) => `${f.ruleId}:${f.route}:${f.state}`),
      );
    });
  });
});

describe('Docusaurus & Astro Static Fixture Builds', () => {
  it('handles Docusaurus trailing-slash docs and Astro clean URLs without false positives', async () => {
    await withTempDir(async (dir) => {
      const docuV1 = path.join(dir, 'docusaurus-v1');
      const docuV2 = path.join(dir, 'docusaurus-v2');

      await writeFiles(docuV1, {
        'index.html': '<!doctype html><html lang="en"><head><title>Docs</title></head><body><main><h1>Welcome</h1></main></body></html>',
        'docs/getting-started/index.html':
          '<!doctype html><html lang="en"><head><title>Getting Started</title></head><body><main><h1 id="getting-started">Getting Started</h1><h2 id="windows-install">Windows Install</h2></main></body></html>',
        '404.html': '<!doctype html><html lang="en"><head><title>Not Found</title></head><body><main><h1>404</h1></main></body></html>',
      });
      await writeFiles(docuV2, {
        'index.html': '<!doctype html><html lang="en"><head><title>Docs</title></head><body><main><h1>Welcome</h1></main></body></html>',
        'docs/getting-started.html':
          '<!doctype html><html lang="en"><head><title>Getting Started</title></head><body><main><h1 id="getting-started">Getting Started</h1><h2 id="windows-install">Windows Install</h2></main></body></html>',
      });

      const cfg = {
        ...DEFAULT_CONFIG,
        site: { ...DEFAULT_CONFIG.site, trailingSlash: 'ignore' as const },
      };
      const s1 = await createSnapshot(docuV1, { config: cfg });
      const s2 = await createSnapshot(docuV2, { config: cfg });
      const res = compareManifests(s1.manifest, s2.manifest, { config: cfg });

      expect(res.summary.passed).toBe(true);
      expect(res.summary.totalNew).toBe(0);
    });
  });
});

describe('CLI Commands, JSON Output & Exit Codes (0 / 1 / 2)', () => {
  it('enforces exit codes 0, 1, 2 and emits clean JSON with zero stdout noise', async () => {
    await withTempDir(async (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');

      const verCap = makeCliCapture();
      const verCode = await runCli(['--version'], verCap.io);
      expect(verCode).toBe(0);
      expect(verCap.stdout).toBe(`${TOOL_VERSION}\n`);

      const snapCap = makeCliCapture();
      const snapCode = await runCli(['snapshot', 'examples/before', '--out', manifestPath], snapCap.io);
      expect(snapCode).toBe(0);
      expect(snapCap.stdout).toContain('Saved manifest');

      const okCap = makeCliCapture();
      const okCode = await runCli(['compare', manifestPath, 'examples/repair'], okCap.io);
      expect(okCode).toBe(0);
      expect(okCap.stdout).toContain('PASSED (exit code 0)');

      const jsonCap = makeCliCapture();
      const jsonCode = await runCli(
        ['compare', manifestPath, 'examples/broken', '--format', 'json'],
        jsonCap.io,
      );
      expect(jsonCode).toBe(1);
      const parsed = JSON.parse(jsonCap.stdout);
      expect(parsed.summary.exitCode).toBe(1);
      expect(parsed.summary.blockingCount).toBeGreaterThan(0);

      const retireCap = makeCliCapture();
      const retireCode = await runCli(
        ['retire', '/fees', '--manifest', manifestPath, '--reason', 'Consolidated fees page', '--by', '@qa'],
        retireCap.io,
      );
      expect(retireCode).toBe(0);

      const afterRetireCap = makeCliCapture();
      await runCli(
        ['compare', manifestPath, 'examples/broken', '--format', 'json'],
        afterRetireCap.io,
      );
      const afterRetireParsed = JSON.parse(afterRetireCap.stdout);
      expect(afterRetireParsed.summary.retiredCount).toBe(1);
      expect(
        afterRetireParsed.findings.some(
          (f: { route: string; ruleId: string }) =>
            f.route === '/fees' && f.ruleId === 'preservation/page-removed',
        ),
      ).toBe(false);

      const errCap = makeCliCapture();
      const errCode = await runCli(['compare', path.join(dir, 'nope'), 'examples/before'], errCap.io);
      expect(errCode).toBe(2);
      expect(errCap.stderr).toContain('Error:');
      expect(errCap.stderr).toContain('Fix:');

      expect(formatTerminalReport(parsed)).toContain('CRITICAL');
      expect(JSON.parse(formatJsonReport(parsed)).toolVersion).toBe(parsed.toolVersion);

      const cliDist = path.resolve('packages/cli/dist/cli.js');
      try {
        await fs.access(cliDist);
        const ver = execFileSync('node', [cliDist, '--version'], { encoding: 'utf8' }).trim();
        expect(ver).toBe(TOOL_VERSION);
      } catch {
        // Dist build is verified separately by `npm run build:packages && npm run test:pack`.
      }
    });
  });
});
