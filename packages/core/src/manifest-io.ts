import fs from 'node:fs/promises';
import path from 'node:path';
import { OperationalError } from './errors.js';
import { sortManifest } from './manifest.js';
import { ManifestSchema, type Manifest } from './schema.js';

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

  const result = ManifestSchema.safeParse(parsedJson);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const issueDetail = firstIssue
      ? `${firstIssue.path.join('.') || 'root'}: ${firstIssue.message}`
      : 'Schema validation failed.';
    throw new OperationalError({
      code: 'INVALID_MANIFEST',
      whatFailed: `Manifest does not match schemaVersion 2 (${issueDetail}).`,
      where: filePath,
      nextStep: 'Regenerate the manifest with `openaccess-guard snapshot <dir> --out <manifest>`.',
    });
  }

  return sortManifest(result.data);
}

export async function writeManifest(filePath: string, manifest: Manifest): Promise<void> {
  const resolved = path.resolve(filePath);
  const parentDir = path.dirname(resolved);
  await fs.mkdir(parentDir, { recursive: true });
  const sorted = sortManifest(manifest);
  await fs.writeFile(resolved, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
}
