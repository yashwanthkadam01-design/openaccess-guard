import crypto from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { OperationalError } from './errors.js';
import { parseOrMigrateManifest } from './manifest.js';
import { type Manifest } from './schema.js';

/**
 * Detects a manifest candidate input by file type (regular file vs. directory),
 * allowing extensionless manifest files such as `baseline-ledger`.
 */
export async function isManifestFile(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.resolve(targetPath));
    return stat.isFile();
  } catch {
    return false;
  }
}

async function statIfExists(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.stat(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw err;
  }
}

async function lstatIfExists(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.lstat(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw err;
  }
}

async function realpathIfExists(targetPath: string): Promise<string | null> {
  try {
    return await fs.realpath(targetPath);
  } catch {
    return null;
  }
}

/**
 * Verifies an output destination is not the same file/directory as an input path
 * (checking normalized paths, canonical realpaths, and dev+ino identity for hard links).
 */
export async function assertDistinctOutputPath(
  inputPath: string,
  outputPath: string,
  inputLabel = 'input path',
): Promise<void> {
  const resolvedInput = path.resolve(inputPath);
  const resolvedOutput = path.resolve(outputPath);

  if (resolvedInput === resolvedOutput) {
    throw new OperationalError({
      code: 'UNSAFE_OUTPUT_PATH',
      whatFailed: `Output path cannot be the same as the ${inputLabel}.`,
      where: outputPath,
      nextStep: 'Write the report to a separate file (e.g., --out report.json) so the baseline is preserved.',
    });
  }

  const [inputReal, outputReal] = await Promise.all([
    realpathIfExists(resolvedInput),
    realpathIfExists(resolvedOutput),
  ]);
  if (inputReal && outputReal && inputReal === outputReal) {
    throw new OperationalError({
      code: 'UNSAFE_OUTPUT_PATH',
      whatFailed: `Output path resolves to the same target as the ${inputLabel} (symlink collision).`,
      where: outputPath,
      nextStep: 'Choose a separate --out path that does not point to the baseline file or directory.',
    });
  }

  const [inputStat, outputStat] = await Promise.all([
    statIfExists(resolvedInput),
    statIfExists(resolvedOutput),
  ]);
  if (inputStat && outputStat && inputStat.dev === outputStat.dev && inputStat.ino === outputStat.ino) {
    throw new OperationalError({
      code: 'UNSAFE_OUTPUT_PATH',
      whatFailed: `Output path shares the same underlying file identity as the ${inputLabel} (hard-link or alias collision).`,
      where: outputPath,
      nextStep: 'Write the report to a distinct file path so the baseline manifest is never overwritten.',
    });
  }
}

/**
 * Rejects existing non-regular destinations (directories, FIFOs, sockets, device nodes).
 * Returns the canonical target path to atomically rename over.
 */
export async function assertRegularWritableDestination(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  const lstat = await lstatIfExists(resolved);
  if (!lstat) {
    return resolved;
  }

  if (lstat.isSymbolicLink()) {
    const targetStat = await statIfExists(resolved);
    if (!targetStat || !targetStat.isFile()) {
      throw new OperationalError({
        code: 'UNSAFE_OUTPUT_PATH',
        whatFailed: 'Output destination is a symlink that does not point to an existing regular file.',
        where: filePath,
        nextStep: 'Specify a regular file path instead of a directory, broken symlink, or special device.',
      });
    }
    return resolved;
  }

  if (!lstat.isFile()) {
    throw new OperationalError({
      code: 'UNSAFE_OUTPUT_PATH',
      whatFailed: 'Output destination already exists and is not a regular file (directory, FIFO, socket, or device).',
      where: filePath,
      nextStep: 'Choose a regular file path for --out.',
    });
  }

  return resolved;
}

/**
 * Atomically writes UTF-8 text to a regular file via a sibling temp file, fsync, close, and rename.
 */
export async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const target = await assertRegularWritableDestination(filePath);
  const parentDir = path.dirname(target);
  await fs.mkdir(parentDir, { recursive: true });

  const baseName = path.basename(target);
  const tempPath = path.join(
    parentDir,
    `.${baseName}.${process.pid}.${crypto.randomUUID()}.tmp`,
  );

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tempPath, 'w', 0o644);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(tempPath, target);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.unlink(tempPath).catch(() => {});
    if (err instanceof OperationalError) {
      throw err;
    }
    throw new OperationalError(
      {
        code: 'UNREADABLE_PATH',
        whatFailed: `Could not safely write file: ${err instanceof Error ? err.message : String(err)}`,
        where: filePath,
        nextStep: 'Verify write permissions and free disk space in the destination directory.',
      },
      { cause: err },
    );
  }
}

export async function readManifest(filePath: string): Promise<Manifest> {
  const resolved = path.resolve(filePath);
  const stat = await statIfExists(resolved);
  if (!stat || !stat.isFile()) {
    throw new OperationalError({
      code: 'MISSING_PATH',
      whatFailed: 'Could not read manifest file.',
      where: filePath,
      nextStep: 'Run `openaccess-guard snapshot <dir> --out <manifest>` to create it first.',
    });
  }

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

/**
 * Validates the manifest schema before touching the filesystem, rejects non-regular targets,
 * and writes atomically through a flushed sibling temporary file.
 */
export async function writeManifest(filePath: string, manifest: Manifest): Promise<void> {
  const normalized = parseOrMigrateManifest(manifest, filePath);
  const serialized = `${JSON.stringify(normalized, null, 2)}\n`;
  await writeFileAtomic(filePath, serialized);
}
