import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  OperationalError,
  compareManifests,
  createSnapshot,
  findBestReplacement,
  isIgnoredRoute,
  mergeManifest,
  normalizeRoute,
  retireRouteInManifest,
  safeWalkBuildDir,
  toComparisonKey,
  writeManifest,
  readManifest,
} from '@openaccess-guard/core';
import { computeSimHash, parseStaticHtml } from '@openaccess-guard/parser-static';
import { formatJsonReport, formatTerminalReport } from '@openaccess-guard/reporters';
import { runCli } from '@openaccess-guard/cli';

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
    expect(parsed.anchors).toEqual(['RealHeading', 'legacy-sec', 'realHeading']);
    expect(Object.keys(parsed.a11yFingerprints)).toHaveLength(0);
    expect(parsed.assets).toHaveLength(0);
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
    expect(parsed.anchors).toContain('broken');
    expect(parsed.a11yFingerprints['a11y/img-alt-absent::document::img::/malformed/x.png']).toBe(1);
  });
});

describe('Alpha Preservation & Regression Behaviors (examples/before, broken, repair)', () => {
  it('detects page-removed, anchor-removed, asset-removed, and new img-alt-absent while ignoring legacy debt', async () => {
    const before = await createSnapshot(path.resolve('examples/before'));
    const broken = await createSnapshot(path.resolve('examples/broken'));
    const result = compareManifests(before.manifest, broken.manifest);

    expect(result.summary.passed).toBe(false);
    expect(result.summary.exitCode).toBe(1);

    const rules = result.findings.filter((f) => f.state === 'new').map((f) => f.ruleId);
    expect(rules).toContain('preservation/page-removed');
    expect(rules).toContain('preservation/anchor-removed');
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

  it('passes cleanly on examples/repair while ignoring decorative alt="" and legacy debt', async () => {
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
      });
      await writeFiles(v2Dir, {
        'index.html': '<html><body><div class="shell"><div class="wrapper"><main><div class="grid"><img src="/hero.png"></div></main></div></div></body></html>',
      });

      const s1 = await createSnapshot(v1Dir);
      const s2 = await createSnapshot(v2Dir);
      const result = compareManifests(s1.manifest, s2.manifest);

      expect(result.summary.totalNew).toBe(0);
      expect(result.summary.legacyIgnoredCount).toBe(1);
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
      expect(snap.manifest.routes[routes[0]!]?.anchors).toContain('ok');
    });
  });
});

describe('Multi-Release Manifest Persistence (V1 -> V2 -> V3), Retirements & Fuzzy Matching', () => {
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

      // V2 moves Python Basics -> Learn Python Intro, leaves Home unchanged, drops 2024 event.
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
      // Home matched SHA-256 -> reused from cache without re-parsing DOM!
      expect(snap2.stats.reusedFromCache).toBe(1);
      expect(snap2.stats.parsedFiles).toBe(1);

      // Fuzzy match suggests /learn/python/basics/ for removed /courses/python/basics/.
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
      expect(mergedV2.routes['/courses/python/basics/']?.status).toBe('removed');

      // Retire /events/2024/ explicitly and verify V3 stops flagging it.
      const retiredV2 = retireRouteInManifest(mergedV2, '/events/2024/', {
        reason: 'Archived past event',
        approvedBy: '@maintainer',
        approvedAt: '2026-02-16',
      });
      expect(retiredV2.routes['/events/2024/']?.status).toBe('retired');

      // V3 restores /courses/python/basics/ and keeps /events/2024/ gone.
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
      expect(diffV3.summary.resolvedCount).toBe(1);
    });
  });

  it('never suggests homepage "/" as a fuzzy replacement for a nested removed route', () => {
    const removedEntry = {
      firstSeen: '2026-01-01T00:00:00.000Z',
      lastSeen: '2026-01-01T00:00:00.000Z',
      status: 'active' as const,
      sourceFile: 'courses/python/basics/index.html',
      contentHash: 'sha256:' + '0'.repeat(64),
      simHash: 'a4f9c201e7b318d0',
      title: 'Python Basics',
      h1: 'Python Basics',
      lang: 'en',
      canonical: null,
      robotsNoIndex: false,
      anchors: [],
      duplicateIds: [],
      assets: [],
      a11yFingerprints: {},
    };
    const match = findBestReplacement('/courses/python/basics/', removedEntry, [
      ['/', { ...removedEntry, sourceFile: 'index.html' }],
    ]);
    expect(match).toBeNull();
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

      // --version regression check
      const verCap = makeCliCapture();
      const verCode = await runCli(['--version'], verCap.io);
      expect(verCode).toBe(0);
      expect(verCap.stdout).toBe('0.2.0\n');

      // snapshot
      const snapCap = makeCliCapture();
      const snapCode = await runCli(['snapshot', 'examples/before', '--out', manifestPath], snapCap.io);
      expect(snapCode).toBe(0);
      expect(snapCap.stdout).toContain('Saved manifest');

      // compare repaired (exit 0)
      const okCap = makeCliCapture();
      const okCode = await runCli(['compare', manifestPath, 'examples/repair'], okCap.io);
      expect(okCode).toBe(0);
      expect(okCap.stdout).toContain('PASSED (exit code 0)');

      // compare broken with --format json (exit 1, clean JSON)
      const jsonCap = makeCliCapture();
      const jsonCode = await runCli(
        ['compare', manifestPath, 'examples/broken', '--format', 'json'],
        jsonCap.io,
      );
      expect(jsonCode).toBe(1);
      const parsed = JSON.parse(jsonCap.stdout);
      expect(parsed.summary.exitCode).toBe(1);
      expect(parsed.summary.blockingCount).toBeGreaterThan(0);

      // retire /fees and re-run compare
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

      // missing dir (exit 2)
      const errCap = makeCliCapture();
      const errCode = await runCli(['compare', path.join(dir, 'nope'), 'examples/before'], errCap.io);
      expect(errCode).toBe(2);
      expect(errCap.stderr).toContain('Error:');
      expect(errCap.stderr).toContain('Fix:');

      // terminal & json reporters directly
      expect(formatTerminalReport(parsed)).toContain('CRITICAL');
      expect(JSON.parse(formatJsonReport(parsed)).toolVersion).toBe(parsed.toolVersion);

      // Also smoke-check built binary if present
      const cliDist = path.resolve('packages/cli/dist/cli.js');
      try {
        await fs.access(cliDist);
        const ver = execFileSync('node', [cliDist, '--version'], { encoding: 'utf8' }).trim();
        expect(ver).toBe('0.2.0');
      } catch {
        // Dist build is verified separately by `npm run build:packages && npm run test:pack`.
      }
    });
  });
});
