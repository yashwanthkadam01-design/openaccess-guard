import fs from 'node:fs/promises';
import path from 'node:path';
import { OperationalError } from './errors.js';
import { parseOrMigrateManifest } from './manifest.js';
import { type Manifest } from './schema.js';

export async function isManifestFile(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.resolve(targetPath));
    return stat.isFile() && targetPath.toLowerCase().endsWith('.json');
  } catch {
    return false;
  }
}

export async function readManifest(filePath: string): Promise<Manifest> {
  const resolved = path.resolve(filePath);
  let raw: string;
  try {
    raw = await fs.readFile(resolved, 'utf8');
  } catch (err) {
    throw new OperationalError(
      {
        code: 'MISSING_PATH',
        whatFailed: 'Could not read manifest file.',
        where: filePath,
        nextStep: 'Run `openaccess-guard snapshot <dir> --out <manifest>` to create it first.',
      },
      { cause: err },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new OperationalError(
      {
        code: 'INVALID_MANIFEST',
        whatFailed: 'Manifest file contains invalid JSON.',
        where: filePath,
        nextStep: 'Fix the JSON syntax or regenerate the manifest with `openaccess-guard snapshot`.',
      },
      { cause: err },
    );
  }

  return parseOrMigrateManifest(parsedJson, filePath);
}

export async function writeManifest(filePath: string, manifest: Manifest): Promise<void> {
  const resolved = path.resolve(filePath);
  const parentDir = path.dirname(resolved);
  await fs.mkdir(parentDir, { recursive: true });
  const normalized = parseOrMigrateManifest(manifest, filePath);
  await fs.writeFile(resolved, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
}
