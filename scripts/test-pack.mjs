import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPkgDir = path.join(rootDir, 'packages/cli');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

function run(cmd, args, cwd, env) {
  return execFileSync(cmd, args, {
    cwd,
    env: env ?? process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWin && cmd.endsWith('.cmd'),
  });
}

function runExpectExit(cmd, args, cwd, expectedCode, env) {
  try {
    const out = run(cmd, args, cwd, env);
    if (expectedCode !== 0) {
      throw new Error(
        `Expected exit code ${expectedCode}, but command succeeded: ${cmd} ${args.join(' ')}\n${out}`,
      );
    }
    return { stdout: out, stderr: '' };
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? err.status : -1;
    if (status !== expectedCode) {
      throw new Error(
        `Expected exit code ${expectedCode}, got ${String(status)} for ${cmd} ${args.join(' ')}.\n${String(err.stderr || err.message)}`,
      );
    }
    return {
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || ''),
    };
  }
}

async function dirSizeBytes(targetPath) {
  const entries = await fs.readdir(targetPath, { withFileTypes: true });
  let total = 0;
  for (const entry of entries) {
    const full = path.join(targetPath, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await dirSizeBytes(full);
    } else if (entry.isFile()) {
      const st = await fs.stat(full);
      total += st.size;
    }
  }
  return total;
}

async function countInstalledPackages(nodeModulesDir) {
  let count = 0;
  let entries;
  try {
    entries = await fs.readdir(nodeModulesDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '.bin') continue;
    if (entry.name.startsWith('@')) {
      const scoped = await fs.readdir(path.join(nodeModulesDir, entry.name), { withFileTypes: true });
      count += scoped.filter((e) => e.isDirectory() || e.isSymbolicLink()).length;
    } else if (entry.isDirectory() || entry.isSymbolicLink()) {
      count += 1;
    }
  }
  return count;
}

function hasFeesRemovedFinding(jsonReport) {
  return (
    Array.isArray(jsonReport.findings) &&
    jsonReport.findings.some(
      (f) => f.route === '/fees' && f.ruleId === 'preservation/page-removed',
    )
  );
}

async function main() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'oag-pack-test-'));
  const consumerDir = path.join(tempRoot, 'consumer');
  const emptyCacheDir = path.join(tempRoot, 'empty-npm-cache');
  const workDir = path.join(tempRoot, 'work');
  await fs.mkdir(consumerDir, { recursive: true });
  await fs.mkdir(emptyCacheDir, { recursive: true });
  await fs.mkdir(workDir, { recursive: true });

  try {
    // 1. Build standalone CLI bundle.
    run('node', ['scripts/build-packages.mjs'], rootDir);

    // 2. Pack packages/cli and inspect JSON metadata.
    const packJsonRaw = run(
      npmCmd,
      ['pack', '--json', '--pack-destination', tempRoot],
      cliPkgDir,
    ).trim();
    const packInfo = JSON.parse(packJsonRaw)[0];
    if (!packInfo || !packInfo.filename) {
      throw new Error(`npm pack --json did not return a tarball filename: ${packJsonRaw}`);
    }
    const tarballPath = path.join(tempRoot, packInfo.filename);
    const tarballKB = packInfo.size / 1024;
    const unpackedKB = packInfo.unpackedSize / 1024;
    const packedFiles = packInfo.files.map((f) => f.path).sort();

    // Verify zero workbench/source leaks inside tarball.
    const allowedFiles = new Set(['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'dist/cli.js', 'package.json']);
    const unexpected = packedFiles.filter((f) => !allowedFiles.has(f));
    if (unexpected.length > 0) {
      throw new Error(`Unexpected files inside packed CLI tarball: ${unexpected.join(', ')}`);
    }

    // 3. Verify package.json has zero runtime dependencies.
    const cliPkg = JSON.parse(await fs.readFile(path.join(cliPkgDir, 'package.json'), 'utf8'));
    const runtimeDepCount = Object.keys(cliPkg.dependencies ?? {}).length;
    if (runtimeDepCount !== 0) {
      throw new Error(`Expected 0 runtime dependencies in packages/cli/package.json, found ${runtimeDepCount}.`);
    }

    // 4. Initialize isolated consumer project and install tarball with EMPTY cache + --offline.
    run(npmCmd, ['init', '-y'], consumerDir);
    let offlinePassed = false;
    run(
      npmCmd,
      ['install', tarballPath, '--ignore-scripts', '--offline', '--no-audit', '--no-fund', '--cache', emptyCacheDir],
      consumerDir,
    );
    offlinePassed = true;

    const installedNodeModules = path.join(consumerDir, 'node_modules');
    const installedPkgCount = await countInstalledPackages(installedNodeModules);
    const nodeModulesMB = (await dirSizeBytes(installedNodeModules)) / (1024 * 1024);

    // 5. Execute installed binary via node_modules/.bin/openaccess-guard.
    const binName = isWin ? 'openaccess-guard.cmd' : 'openaccess-guard';
    const cliBin = path.join(installedNodeModules, '.bin', binName);

    const t0 = performance.now();
    const version = run(cliBin, ['--version'], consumerDir).trim();
    const coldStartMs = Math.round(performance.now() - t0);

    if (version !== cliPkg.version) {
      throw new Error(`Expected CLI version ${cliPkg.version}, got ${version}`);
    }

    const helpOut = run(cliBin, ['--help'], consumerDir);
    if (!helpOut.includes('restore')) {
      throw new Error('Expected --help output to include the restore command.');
    }

    const beforeDir = path.join(rootDir, 'examples/before');
    const brokenDir = path.join(rootDir, 'examples/broken');
    const repairDir = path.join(rootDir, 'examples/repair');
    const manifestPath = path.join(workDir, 'manifest.json');

    // snapshot
    runExpectExit(cliBin, ['snapshot', beforeDir, '--out', manifestPath], consumerDir, 0);
    const originalManifestBytes = await fs.readFile(manifestPath);

    // compare exit 0, 1, 2
    runExpectExit(cliBin, ['compare', beforeDir, repairDir], consumerDir, 0);
    runExpectExit(cliBin, ['compare', beforeDir, brokenDir], consumerDir, 1);
    runExpectExit(cliBin, ['compare', path.join(tempRoot, 'missing-dir'), beforeDir], consumerDir, 2);

    // Safety check: compare --out <baseline> must abort with exit 2 and leave baseline untouched.
    runExpectExit(cliBin, ['compare', manifestPath, brokenDir, '--out', manifestPath], consumerDir, 2);
    const afterCollisionBytes = await fs.readFile(manifestPath);
    if (!originalManifestBytes.equals(afterCollisionBytes)) {
      throw new Error('Baseline manifest bytes changed after rejected --out collision!');
    }

    // Strict stdout-only JSON assertions across retire -> restore lifecycle for /fees.
    const beforeRetire = runExpectExit(
      cliBin,
      ['compare', manifestPath, brokenDir, '--format', 'json'],
      consumerDir,
      1,
    );
    const beforeRetireJson = JSON.parse(beforeRetire.stdout);
    if (!hasFeesRemovedFinding(beforeRetireJson)) {
      throw new Error('Expected preservation/page-removed finding for /fees before retirement.');
    }

    runExpectExit(
      cliBin,
      ['retire', '/fees', '--manifest', manifestPath, '--reason', 'Pack test retirement', '--by', 'ci'],
      consumerDir,
      0,
    );

    const afterRetire = runExpectExit(
      cliBin,
      ['compare', manifestPath, brokenDir, '--format', 'json'],
      consumerDir,
      1,
    );
    const afterRetireJson = JSON.parse(afterRetire.stdout);
    if (hasFeesRemovedFinding(afterRetireJson)) {
      throw new Error('Expected /fees preservation/page-removed finding to disappear after retirement.');
    }

    runExpectExit(
      cliBin,
      ['restore', '/fees', '--manifest', manifestPath, '--reason', 'Pack test restore', '--by', 'ci'],
      consumerDir,
      0,
    );

    const afterRestore = runExpectExit(
      cliBin,
      ['compare', manifestPath, brokenDir, '--format', 'json'],
      consumerDir,
      1,
    );
    const afterRestoreJson = JSON.parse(afterRestore.stdout);
    if (!hasFeesRemovedFinding(afterRestoreJson)) {
      throw new Error('Expected /fees preservation/page-removed finding to return after restore.');
    }

    // 6. Verify clean uninstall removes the binary.
    run(npmCmd, ['uninstall', 'openaccess-guard', '--ignore-scripts', '--no-audit', '--no-fund'], consumerDir);
    let binExistsAfterUninstall = true;
    try {
      await fs.access(cliBin);
    } catch {
      binExistsAfterUninstall = false;
    }
    if (binExistsAfterUninstall) {
      throw new Error(`Expected ${cliBin} to be removed after npm uninstall.`);
    }

    console.log('=== Package & Distribution Metrics ===');
    console.log(`Tarball:            ${packInfo.filename} (${tarballKB.toFixed(1)} KB compressed, ${unpackedKB.toFixed(1)} KB unpacked)`);
    console.log(`Packed files:       ${packedFiles.join(', ')}`);
    console.log(`Runtime deps:       ${runtimeDepCount}`);
    console.log(`Installed packages: ${installedPkgCount}`);
    console.log(`node_modules size:  ${nodeModulesMB.toFixed(2)} MB`);
    console.log(`CLI cold-start:     ${coldStartMs} ms (--version -> ${version})`);
    console.log(`Empty-cache offline:${offlinePassed ? ' PASS' : ' FAIL'}`);
    console.log('Uninstall cleanup:  PASS (binary removed)');
    console.log('All CLI commands (version, help, snapshot, compare 0/1/2, collision guard, retire/restore JSON assertions) PASSED.');
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
