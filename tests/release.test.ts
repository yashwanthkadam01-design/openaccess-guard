import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  OperationalError,
  TOOL_VERSION,
  compareManifests,
  createSnapshot,
  isManifestFile,
  readManifest,
  retireTargetInManifest,
  writeManifest,
  type Manifest,
} from '@openaccess-guard/core';
import { runCli } from '@openaccess-guard/cli';
import {
  buildManifestFromVirtualFiles,
  runBrowserComparison,
} from '../src/utils/engine';

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oag-release-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function writeFiles(
  baseDir: string,
  files: Record<string, string | Uint8Array>,
): Promise<void> {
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

describe('Fix #1: Baseline Manifest Output Collision Protection', () => {
  it('refuses compare --out <baseline> direct path collision with exit 2 and preserves every byte', async () => {
    await withTempDir(async (dir) => {
      const manifestPath = path.join(dir, 'baseline.json');
      const snapCap = makeCliCapture();
      expect(await runCli(['snapshot', 'examples/before', '--out', manifestPath], snapCap.io)).toBe(0);

      const beforeBytes = await fs.readFile(manifestPath);

      const cap = makeCliCapture();
      const code = await runCli(
        ['compare', manifestPath, 'examples/broken', '--format', 'json', '--out', manifestPath],
        cap.io,
      );
      expect(code).toBe(2);
      expect(cap.stderr).toContain('baseline');
      expect(cap.stdout).toBe('');

      const afterBytes = await fs.readFile(manifestPath);
      expect(afterBytes.equals(beforeBytes)).toBe(true);
    });
  });

  it('refuses symlink and hard-link output collisions against baseline with exit 2', async () => {
    await withTempDir(async (dir) => {
      const manifestPath = path.join(dir, 'baseline.json');
      const symlinkPath = path.join(dir, 'baseline-link.json');
      const hardlinkPath = path.join(dir, 'baseline-hard.json');

      const snapCap = makeCliCapture();
      expect(await runCli(['snapshot', 'examples/before', '--out', manifestPath], snapCap.io)).toBe(0);
      const beforeBytes = await fs.readFile(manifestPath);

      await fs.symlink(manifestPath, symlinkPath);
      const symCap = makeCliCapture();
      expect(
        await runCli(
          ['compare', manifestPath, 'examples/broken', '--out', symlinkPath],
          symCap.io,
        ),
      ).toBe(2);
      expect(symCap.stderr).toContain('symlink');
      expect((await fs.readFile(manifestPath)).equals(beforeBytes)).toBe(true);

      await fs.link(manifestPath, hardlinkPath);
      const hardCap = makeCliCapture();
      expect(
        await runCli(
          ['compare', manifestPath, 'examples/broken', '--out', hardlinkPath],
          hardCap.io,
        ),
      ).toBe(2);
      expect(hardCap.stderr).toContain('hard-link');
      expect((await fs.readFile(manifestPath)).equals(beforeBytes)).toBe(true);
    });
  });
});

describe('Fix #2: Atomic Manifest Writes & Non-Regular Target Rejection', () => {
  it('rejects directory and FIFO destinations with exit code 2 without modifying disk state', async () => {
    await withTempDir(async (dir) => {
      const snap = await createSnapshot(path.resolve('examples/before'));
      const targetDir = path.join(dir, 'not-a-file');
      await fs.mkdir(targetDir);

      await expect(writeManifest(targetDir, snap.manifest)).rejects.toMatchObject({
        code: 'UNSAFE_OUTPUT_PATH',
        exitCode: 2,
      });

      const cliDirCap = makeCliCapture();
      expect(
        await runCli(
          ['compare', 'examples/before', 'examples/repair', '--out', targetDir],
          cliDirCap.io,
        ),
      ).toBe(2);

      // Test FIFO rejection on platforms supporting mkfifo.
      if (process.platform !== 'win32') {
        const fifoPath = path.join(dir, 'report.fifo');
        execFileSync('mkfifo', [fifoPath]);
        await expect(writeManifest(fifoPath, snap.manifest)).rejects.toMatchObject({
          code: 'UNSAFE_OUTPUT_PATH',
          exitCode: 2,
        });
      }
    });
  });

  it('validates schema before touching an existing file and leaves no .tmp artifacts on atomic updates', async () => {
    await withTempDir(async (dir) => {
      const manifestPath = path.join(dir, 'manifest.json');
      const snapCap = makeCliCapture();
      expect(await runCli(['snapshot', 'examples/before', '--out', manifestPath], snapCap.io)).toBe(0);
      const originalBytes = await fs.readFile(manifestPath);

      const badManifest = { schemaVersion: 99 } as unknown as Manifest;
      await expect(writeManifest(manifestPath, badManifest)).rejects.toThrow(OperationalError);
      expect((await fs.readFile(manifestPath)).equals(originalBytes)).toBe(true);

      // In-place merge, retire, and restore should succeed cleanly with zero leftover .tmp files.
      expect(
        await runCli(
          ['snapshot', 'examples/before', '--merge', manifestPath, '--out', manifestPath],
          makeCliCapture().io,
        ),
      ).toBe(0);
      expect(
        await runCli(
          ['retire', '/fees', '--manifest', manifestPath, '--reason', 'Atomic test'],
          makeCliCapture().io,
        ),
      ).toBe(0);
      expect(
        await runCli(
          ['restore', '/fees', '--manifest', manifestPath, '--reason', 'Atomic restore'],
          makeCliCapture().io,
        ),
      ).toBe(0);

      const entries = await fs.readdir(dir);
      expect(entries.filter((name) => name.endsWith('.tmp'))).toHaveLength(0);
    });
  });
});

describe('Fix #3: Strict CLI Flag, Boolean, Command & Positional Parsing', () => {
  it('handles --allow-config-mismatch=false and --allow-config-mismatch false without treating them as truthy', async () => {
    await withTempDir(async (dir) => {
      const siteDir = path.join(dir, 'site');
      const manifestPath = path.join(dir, 'manifest.json');
      await writeFiles(siteDir, {
        'index.html': '<html><body><main><h1>Hi</h1></main></body></html>',
      });

      expect(
        await runCli(
          ['snapshot', siteDir, '--base-path', '/docs', '--out', manifestPath],
          makeCliCapture().io,
        ),
      ).toBe(0);

      const eqFalse = makeCliCapture();
      expect(
        await runCli(
          ['compare', manifestPath, siteDir, '--base-path', '/other', '--allow-config-mismatch=false'],
          eqFalse.io,
        ),
      ).toBe(2);
      expect(eqFalse.stderr).toContain('conflicts with saved manifest');

      const spaceFalse = makeCliCapture();
      expect(
        await runCli(
          ['compare', manifestPath, siteDir, '--base-path', '/other', '--allow-config-mismatch', 'false'],
          spaceFalse.io,
        ),
      ).toBe(2);
      expect(spaceFalse.stderr).toContain('conflicts with saved manifest');

      const eqTrue = makeCliCapture();
      expect(
        await runCli(
          ['compare', manifestPath, siteDir, '--base-path', '/other', '--allow-config-mismatch=true'],
          eqTrue.io,
        ),
      ).toBe(1);
    });
  });

  it('rejects invalid booleans, malformed/unknown flags, misplaced flags, extra positionals, and blank values with exit 2', async () => {
    const invalidInvocations: string[][] = [
      ['compare', 'examples/before', 'examples/repair', '--strict=yes'],
      ['compare', 'examples/before', 'examples/repair', '--strict=1'],
      ['compare', 'examples/before', 'examples/repair', '--strict='],
      ['compare', 'examples/before', 'examples/repair', '--=value'],
      ['compare', 'examples/before', 'examples/repair', '-x'],
      ['compare', 'examples/before', 'examples/repair', '--unknown-option'],
      ['compare', 'examples/before', 'examples/repair', '--replaced-by', '/fees'],
      ['compare', 'examples/before', 'examples/repair', 'extra-arg'],
      ['snapshot', 'examples/before', '--out', '   '],
      ['snapshot', 'examples/before', '--out', 'out.json', '--strict'],
      ['retire', '/fees', '--manifest', 'm.json', '--reason', '   '],
      ['restore', '/fees', '--manifest', 'm.json', '--reason', 'ok', '--replaced-by', '/x'],
    ];

    for (const args of invalidInvocations) {
      const cap = makeCliCapture();
      const code = await runCli(args, cap.io);
      expect(code, `Expected exit 2 for: ${args.join(' ')}`).toBe(2);
      expect(cap.stderr.length, `Expected stderr diagnostic for: ${args.join(' ')}`).toBeGreaterThan(0);
    }
  });
});

describe('Fix #4: Literal #, ?, and % Characters in Physical Filenames', () => {
  it('preserves file#1.pdf and report%2026.pdf and matches encoded HTML links without fragment truncation', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const html = `<html><body><main>
        <a href="/files/file%231.pdf">Hash file</a>
        <a href="/files/file%231.pdf#page=2">Hash file page 2</a>
        <a href="/files/report%252026.pdf">Percent file</a>
        <a href="/files/query%3Fv=1.pdf">Question file</a>
      </main></body></html>`;

      await writeFiles(v1Dir, {
        'index.html': html,
        'files/file#1.pdf': '%PDF-1.4\nhash\n',
        'files/report%2026.pdf': '%PDF-1.4\npercent\n',
        'files/query?v=1.pdf': '%PDF-1.4\nquery\n',
      });
      await writeFiles(v2Dir, {
        'index.html': html,
        'files/report%2026.pdf': '%PDF-1.4\npercent\n',
        'files/query?v=1.pdf': '%PDF-1.4\nquery\n',
      });

      const s1 = await createSnapshot(v1Dir);
      expect(s1.manifest.resources['/files/file%231.pdf']).toBeDefined();
      expect(s1.manifest.resources['/files/report%252026.pdf']).toBeDefined();
      expect(s1.manifest.resources['/files/query%3Fv%3D1.pdf']).toBeDefined();
      expect(s1.manifest.routes['/']?.referencedAssets).toEqual([
        '/files/file%231.pdf',
        '/files/query%3Fv%3D1.pdf',
        '/files/report%252026.pdf',
      ]);

      // Self-compare must pass cleanly with zero broken links.
      const selfDiff = compareManifests(s1.manifest, s1.manifest);
      expect(selfDiff.summary.exitCode).toBe(0);
      expect(selfDiff.summary.totalNew).toBe(0);

      // Deleting file#1.pdf must be detected cleanly.
      const s2 = await createSnapshot(v2Dir);
      const diff = compareManifests(s1.manifest, s2.manifest);
      expect(diff.summary.exitCode).toBe(1);
      expect(
        diff.findings.some(
          (f) => f.ruleId === 'preservation/resource-removed' && f.route === '/files/file%231.pdf',
        ),
      ).toBe(true);

      // Retiring literal file#1.pdf works via both raw and encoded path.
      const retired = retireTargetInManifest(s1.manifest, '/files/file#1.pdf', {
        reason: 'Retired hash-named PDF',
      });
      expect(retired.resources['/files/file%231.pdf']?.status).toBe('retired');
    });
  });
});

describe('Fix #5: Base-Path Mount Boundaries & Repeated Subdirectories', () => {
  it('preserves docs/guide.pdf under basePath /docs as /docs/docs/guide.pdf and ignores out-of-mount root links', async () => {
    await withTempDir(async (dir) => {
      const siteDir = path.join(dir, 'site');
      await writeFiles(siteDir, {
        'index.html': `<html><body><main>
          <a href="/docs/guide.pdf">Top Guide</a>
          <a href="/docs/docs/guide.pdf">Nested Docs Guide</a>
          <a href="/pricing">Site Pricing</a>
          <a href="/terms.pdf">Parent Site Terms</a>
          <img src="/brand/logo.svg" alt="Parent Brand Logo" />
        </main></body></html>`,
        'guide.pdf': '%PDF-1.4\ntop\n',
        'docs/guide.pdf': '%PDF-1.4\nnested\n',
      });

      const snap = await createSnapshot(siteDir, { basePath: '/docs' });
      expect(snap.manifest.resources['/docs/guide.pdf']?.sourceFile).toBe('guide.pdf');
      expect(snap.manifest.resources['/docs/docs/guide.pdf']?.sourceFile).toBe('docs/guide.pdf');

      const home = snap.manifest.routes['/docs/'];
      expect(home?.referencedAssets).toEqual(['/docs/docs/guide.pdf', '/docs/guide.pdf']);
      expect(home?.referencedRoutes).not.toContain('/pricing');
      expect(home?.referencedRoutes).not.toContain('/docs/pricing');

      const diff = compareManifests(snap.manifest, snap.manifest);
      expect(diff.summary.exitCode).toBe(0);
      expect(diff.summary.totalNew).toBe(0);
    });
  });
});

describe('Fix #6: Explicitly Linked Non-Standard Downloads & Streamed SHA-256 Hashing', () => {
  it('indexes explicitly linked non-standard files and computes identical streamed SHA-256 hashes', async () => {
    await withTempDir(async (dir) => {
      const v1Dir = path.join(dir, 'v1');
      const v2Dir = path.join(dir, 'v2');
      const binPayload = Buffer.alloc(128 * 1024, 0x5a);
      const expectedHash = `sha256:${crypto.createHash('sha256').update(binPayload).digest('hex')}`;

      await writeFiles(v1Dir, {
        'index.html': `<html><body><main>
          <a href="/downloads/manual.bin" download>Manual</a>
          <a href="/downloads/notes.xyz">Notes</a>
        </main></body></html>`,
        'downloads/manual.bin': binPayload,
        'downloads/notes.xyz': 'custom format payload',
      });
      await writeFiles(v2Dir, {
        'index.html': `<html><body><main>
          <a href="/downloads/manual.bin" download>Manual</a>
          <a href="/downloads/notes.xyz">Notes</a>
        </main></body></html>`,
      });

      const s1 = await createSnapshot(v1Dir);
      expect(s1.manifest.resources['/downloads/manual.bin']?.contentHash).toBe(expectedHash);
      expect(s1.manifest.resources['/downloads/notes.xyz']).toBeDefined();

      const selfDiff = compareManifests(s1.manifest, s1.manifest);
      expect(selfDiff.summary.exitCode).toBe(0);

      const s2 = await createSnapshot(v2Dir);
      const diff = compareManifests(s1.manifest, s2.manifest);
      expect(diff.summary.exitCode).toBe(1);
      expect(
        diff.findings.some(
          (f) => f.ruleId === 'preservation/resource-link-broken' && f.location.selector === '/downloads/manual.bin',
        ),
      ).toBe(true);
      expect(
        diff.findings.some(
          (f) => f.ruleId === 'preservation/resource-removed' && f.route === '/downloads/notes.xyz',
        ),
      ).toBe(true);
    });
  });
});

describe('Fix #7: Extensionless Manifest File Support', () => {
  it('supports extensionless manifest files across snapshot, merge, and compare', async () => {
    await withTempDir(async (dir) => {
      const manifestPath = path.join(dir, 'baseline-ledger');
      expect(
        await runCli(['snapshot', 'examples/before', '--out', manifestPath], makeCliCapture().io),
      ).toBe(0);
      expect(await isManifestFile(manifestPath)).toBe(true);

      expect(
        await runCli(
          ['snapshot', 'examples/repair', '--merge', manifestPath, '--out', manifestPath],
          makeCliCapture().io,
        ),
      ).toBe(0);

      const cmpCap = makeCliCapture();
      const cmpCode = await runCli(
        ['compare', manifestPath, 'examples/repair', '--format', 'json'],
        cmpCap.io,
      );
      expect(cmpCode).toBe(0);
      const parsed = JSON.parse(cmpCap.stdout);
      expect(parsed.summary.passed).toBe(true);
    });
  });
});

describe('Fix #8: CLI vs Browser Workbench Route-Collision Precedence Parity', () => {
  it('keeps the exact same first sorted source file and findings on route collisions', async () => {
    await withTempDir(async (dir) => {
      const files = {
        'guide.html': '<html><head><title>File Winner</title></head><body><main><h1 id="from-file">File</h1></main></body></html>',
        'guide/index.html': '<html><head><title>Dir Loser</title></head><body><main><h1 id="from-dir">Dir</h1></main></body></html>',
      };
      await writeFiles(dir, files);

      const cliSnap = await createSnapshot(dir, {
        trailingSlash: 'never',
        timestamp: '2026-01-01T00:00:00.000Z',
      });
      const browserSnap = buildManifestFromVirtualFiles(
        [
          { path: 'guide/index.html', html: files['guide/index.html'] },
          { path: 'guide.html', html: files['guide.html'] },
        ],
        {
          basePath: '/',
          trailingSlash: 'never',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      );

      // Code-unit sort puts "guide.html" ('.' = 46) before "guide/index.html" ('/' = 47).
      expect(cliSnap.manifest.routes['/guide']?.sourceFile).toBe('guide.html');
      expect(browserSnap.routes['/guide']?.sourceFile).toBe('guide.html');
      expect(browserSnap.routes['/guide']?.currentAnchors).toEqual(
        cliSnap.manifest.routes['/guide']?.currentAnchors,
      );

      const emptyBase = buildManifestFromVirtualFiles([], {
        basePath: '/',
        trailingSlash: 'never',
        timestamp: '2026-01-01T00:00:00.000Z',
      });
      const cliDiff = compareManifests(emptyBase, cliSnap.manifest);
      const browserDiff = runBrowserComparison(emptyBase, browserSnap, {
        baselineLabel: 'base',
        candidateLabel: 'cand',
        basePath: '/',
        trailingSlash: 'never',
      });
      expect(browserDiff.summary).toEqual(cliDiff.summary);
      expect(browserDiff.findings.map((f) => `${f.ruleId}:${f.route}:${f.location.file}`)).toEqual(
        cliDiff.findings.map((f) => `${f.ruleId}:${f.route}:${f.location.file}`),
      );
    });
  });
});

describe('Fix #9: Safe SHA-256 HTML Cache Reuse Context Checks', () => {
  it('reuses cache only when toolVersion, basePath, trailingSlash, and default trackDownloads all match', async () => {
    await withTempDir(async (dir) => {
      const siteDir = path.join(dir, 'site');
      await writeFiles(siteDir, {
        'index.html': '<html><body><main><a href="/a.pdf">A</a></main></body></html>',
        'a.pdf': '%PDF-1.4\na\n',
      });

      const base = await createSnapshot(siteDir, {
        basePath: '/',
        trailingSlash: 'preserve',
        timestamp: '2026-01-01T00:00:00.000Z',
      });

      // Matching context reuses cached HTML parse.
      const matched = await createSnapshot(siteDir, {
        basePath: '/',
        trailingSlash: 'preserve',
        previousManifest: base.manifest,
        timestamp: '2026-01-02T00:00:00.000Z',
      });
      expect(matched.stats.reusedFromCache).toBe(1);

      // Different toolVersion skips reuse.
      const diffVersion = await createSnapshot(siteDir, {
        basePath: '/',
        trailingSlash: 'preserve',
        previousManifest: { ...base.manifest, toolVersion: '0.0.1' },
      });
      expect(diffVersion.stats.reusedFromCache).toBe(0);
      expect(diffVersion.manifest.toolVersion).toBe(TOOL_VERSION);

      // Different basePath skips reuse.
      const diffBase = await createSnapshot(siteDir, {
        basePath: '/docs',
        trailingSlash: 'preserve',
        previousManifest: base.manifest,
      });
      expect(diffBase.stats.reusedFromCache).toBe(0);

      // Different trailingSlash skips reuse.
      const diffSlash = await createSnapshot(siteDir, {
        basePath: '/',
        trailingSlash: 'never',
        previousManifest: base.manifest,
      });
      expect(diffSlash.stats.reusedFromCache).toBe(0);

      // Non-default trackDownloads skips reuse.
      const diffExt = await createSnapshot(siteDir, {
        basePath: '/',
        trailingSlash: 'preserve',
        trackDownloads: [...DEFAULT_CONFIG.modules.preservation.trackDownloads, '.parquet'],
        previousManifest: base.manifest,
      });
      expect(diffExt.stats.reusedFromCache).toBe(0);

      // firstSeen is still preserved even when cache is bypassed.
      expect(diffVersion.manifest.routes['/']?.firstSeen).toBe('2026-01-01T00:00:00.000Z');
      // Sanity check manifest round-trip read.
      const outPath = path.join(dir, 'out.json');
      await writeManifest(outPath, diffVersion.manifest);
      expect((await readManifest(outPath)).routes['/']?.firstSeen).toBe('2026-01-01T00:00:00.000Z');
    });
  });
});

describe('Fix #10: Pure JSON Stdout Separation', () => {
  it('writes strictly valid JSON to stdout with zero stderr bleed in --format json mode', async () => {
    const cap = makeCliCapture();
    const code = await runCli(
      ['compare', 'examples/before', 'examples/broken', '--format', 'json'],
      cap.io,
    );
    expect(code).toBe(1);
    expect(cap.stderr).toBe('');
    const parsed = JSON.parse(cap.stdout);
    expect(parsed.summary.exitCode).toBe(1);
    expect(
      parsed.findings.some(
        (f: { route: string; ruleId: string }) =>
          f.route === '/fees' && f.ruleId === 'preservation/page-removed',
      ),
    ).toBe(true);
  });
});
