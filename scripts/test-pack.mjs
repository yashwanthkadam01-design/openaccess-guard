import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(cmd, args, cwd) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runExpectExit(cmd, args, cwd, expectedCode) {
  try {
    run(cmd, args, cwd);
    if (expectedCode !== 0) {
      throw new Error(`Expected exit code ${expectedCode}, but command succeeded: ${cmd} ${args.join(' ')}`);
    }
    return '';
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? err.status : -1;
    if (status !== expectedCode) {
      throw new Error(
        `Expected exit code ${expectedCode}, got ${String(status)} for ${cmd} ${args.join(' ')}.\n${String(err.stderr || err.message)}`,
      );
    }
    return String(err.stdout || '') + String(err.stderr || '');
  }
}

async function main() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'oag-pack-test-'));
  const consumerDir = path.join(tempRoot, 'consumer');
  await fs.mkdir(consumerDir, { recursive: true });

  try {
    // 1. Ensure CLI is built.
    run('node', ['scripts/build-packages.mjs'], rootDir);

    // 2. Pack root package into tempRoot.
    const packOutput = run('npm', ['pack', '--pack-destination', tempRoot], rootDir).trim();
    const tarballName = packOutput.split('\n').pop()?.trim();
    if (!tarballName) {
      throw new Error(`npm pack did not output a tarball name: ${packOutput}`);
    }
    const tarballPath = path.join(tempRoot, tarballName);

    // 3. Create isolated offline consumer project and extract/install tarball.
    // Use tar extraction + direct node execution of the packed bin alongside runtime deps
    // symlinked from root node_modules (zero network access needed in air-gapped CI).
    await fs.writeFile(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'oag-offline-consumer', private: true, type: 'module' }, null, 2),
      'utf8',
    );
    const pkgDir = path.join(consumerDir, 'node_modules/openaccess-guard');
    await fs.mkdir(pkgDir, { recursive: true });
    run('tar', ['-xzf', tarballPath, '-C', pkgDir, '--strip-components=1'], consumerDir);

    // Link only runtime dependencies (parse5, zod) to verify the bundle has zero dev/workspace leaks.
    for (const dep of ['parse5', 'zod']) {
      await fs.symlink(
        path.join(rootDir, 'node_modules', dep),
        path.join(consumerDir, 'node_modules', dep),
      );
    }

    const cliBin = path.join(pkgDir, 'packages/cli/dist/cli.js');
    const beforeDir = path.join(rootDir, 'examples/before');
    const brokenDir = path.join(rootDir, 'examples/broken');
    const repairDir = path.join(rootDir, 'examples/repair');

    const version = run('node', [cliBin, '--version'], consumerDir).trim();
    console.log(`Offline packed CLI version: ${version}`);

    runExpectExit('node', [cliBin, 'compare', beforeDir, repairDir], consumerDir, 0);
    console.log('✓ Packed CLI exit 0 (before -> repair)');

    runExpectExit('node', [cliBin, 'compare', beforeDir, brokenDir], consumerDir, 1);
    console.log('✓ Packed CLI exit 1 (before -> broken)');

    runExpectExit('node', [cliBin, 'compare', path.join(tempRoot, 'missing'), beforeDir], consumerDir, 2);
    console.log('✓ Packed CLI exit 2 (missing directory)');

    console.log('npm pack offline consumer verification PASSED.');
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
