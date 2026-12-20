import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const aliases = {
  '@openaccess-guard/core': path.join(rootDir, 'packages/core/src/index.ts'),
  '@openaccess-guard/parser-static': path.join(rootDir, 'packages/parser-static/src/index.ts'),
  '@openaccess-guard/reporters': path.join(rootDir, 'packages/reporters/src/index.ts'),
};

async function build() {
  const cliOut = path.join(rootDir, 'packages/cli/dist/cli.js');
  await fs.mkdir(path.dirname(cliOut), { recursive: true });

  // Bundle workspace source cleanly into a standalone ESM executable with parse5 & zod externalized
  // so `npm pack` + offline install works without workspace:* symlinks.
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'packages/cli/src/index.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    outfile: cliOut,
    alias: aliases,
    external: ['parse5', 'zod'],
    sourcemap: false,
    logLevel: 'info',
  });

  await fs.chmod(cliOut, 0o755);
  console.log('Built packages/cli/dist/cli.js successfully.');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
