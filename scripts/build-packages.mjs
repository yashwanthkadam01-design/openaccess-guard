import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliPkgDir = path.join(rootDir, 'packages/cli');

const aliases = {
  '@openaccess-guard/core': path.join(rootDir, 'packages/core/src/index.ts'),
  '@openaccess-guard/parser-static': path.join(rootDir, 'packages/parser-static/src/index.ts'),
  '@openaccess-guard/reporters': path.join(rootDir, 'packages/reporters/src/index.ts'),
};

async function generateThirdPartyNotices() {
  const bundledDeps = ['parse5', 'entities', 'zod'];
  const sections = [
    '# Third-Party Notices',
    '',
    'The bundled `openaccess-guard` CLI executable (`dist/cli.js`) includes the following third-party open-source packages:',
    '',
  ];

  for (const pkgName of bundledDeps) {
    const pkgDir = path.join(rootDir, 'node_modules', pkgName);
    const pkgJson = JSON.parse(await fs.readFile(path.join(pkgDir, 'package.json'), 'utf8'));
    const licensePath = path.join(pkgDir, 'LICENSE');
    const licenseText = (await fs.readFile(licensePath, 'utf8')).trim();

    sections.push(`## ${pkgJson.name}@${pkgJson.version} (${pkgJson.license})`);
    sections.push('');
    sections.push('```text');
    sections.push(licenseText);
    sections.push('```');
    sections.push('');
  }

  await fs.writeFile(
    path.join(cliPkgDir, 'THIRD_PARTY_NOTICES.md'),
    `${sections.join('\n')}`,
    'utf8',
  );
}

async function build() {
  const cliOut = path.join(cliPkgDir, 'dist/cli.js');
  await fs.mkdir(path.dirname(cliOut), { recursive: true });

  // Bundle workspace source and runtime deps (parse5, entities, zod) into one
  // self-contained ESM CLI executable so `dependencies` stays empty and offline
  // tarball installation works with zero network fetches or workspace symlinks.
  await esbuild.build({
    entryPoints: [path.join(cliPkgDir, 'src/index.ts')],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    outfile: cliOut,
    alias: aliases,
    sourcemap: false,
    logLevel: 'info',
  });

  await fs.chmod(cliOut, 0o755);
  await fs.copyFile(path.join(rootDir, 'LICENSE'), path.join(cliPkgDir, 'LICENSE'));
  await generateThirdPartyNotices();

  const stat = await fs.stat(cliOut);
  console.log(
    `Built packages/cli/dist/cli.js (${(stat.size / 1024).toFixed(1)} KB) with LICENSE and THIRD_PARTY_NOTICES.md.`,
  );
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
