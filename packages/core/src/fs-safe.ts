import fs from 'node:fs/promises';
import path from 'node:path';
import { OperationalError } from './errors.js';

export interface WalkedFile {
  /** Absolute real path on disk */
  absolutePath: string;
  /** Relative path from rootDir using forward slashes */
  relativePath: string;
  /** Physical file size in bytes */
  sizeBytes: number;
}

export type WalkedHtmlFile = WalkedFile;

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const rel = path.relative(rootRealPath, candidateRealPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Walks a static build directory securely using fs.realpath.
 * Indexes both HTML pages and physical non-HTML resource files.
 * Rejects symlink escapes, broken symlinks, missing directories, and zero-HTML builds.
 */
export async function safeWalkBuildDir(rootDir: string): Promise<{
  rootRealPath: string;
  htmlFiles: WalkedFile[];
  resourceFiles: WalkedFile[];
}> {
  const resolvedInput = path.resolve(rootDir);

  let rootRealPath: string;
  try {
    rootRealPath = await fs.realpath(resolvedInput);
  } catch (err) {
    throw new OperationalError(
      {
        code: 'MISSING_PATH',
        whatFailed: 'Build directory does not exist or cannot be accessed.',
        where: rootDir,
        nextStep: 'Pass an existing static build folder (for example, ./dist or ./build).',
      },
      { cause: err },
    );
  }

  let stat;
  try {
    stat = await fs.stat(rootRealPath);
  } catch (err) {
    throw new OperationalError(
      {
        code: 'UNREADABLE_PATH',
        whatFailed: 'Unable to read build directory metadata.',
        where: rootDir,
        nextStep: 'Check directory permissions and try again.',
      },
      { cause: err },
    );
  }

  if (!stat.isDirectory()) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Expected a build directory path, received a file.',
      where: rootDir,
      nextStep: 'Pass the folder containing your built HTML files.',
    });
  }

  const visitedDirs = new Set<string>([rootRealPath]);
  const htmlFiles: WalkedFile[] = [];
  const resourceFiles: WalkedFile[] = [];

  async function walk(currentDir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      throw new OperationalError(
        {
          code: 'UNREADABLE_PATH',
          whatFailed: 'Failed to read directory contents.',
          where: currentDir,
          nextStep: 'Check filesystem permissions for this directory.',
        },
        { cause: err },
      );
    }

    entries.sort((a, b) => compareCodeUnits(a.name, b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);

      let realPath: string;
      try {
        realPath = await fs.realpath(fullPath);
      } catch (err) {
        if (entry.isSymbolicLink()) {
          throw new OperationalError(
            {
              code: 'SYMLINK_ESCAPE',
              whatFailed: 'Broken symbolic link detected inside build directory.',
              where: fullPath,
              nextStep: 'Remove or fix the broken symlink before running OpenAccess Guard.',
            },
            { cause: err },
          );
        }
        throw new OperationalError(
          {
            code: 'UNREADABLE_PATH',
            whatFailed: 'Unable to resolve path inside build directory.',
            where: fullPath,
            nextStep: 'Check permissions or remove invalid entries from the build directory.',
          },
          { cause: err },
        );
      }

      if (!isInsideRoot(rootRealPath, realPath)) {
        throw new OperationalError({
          code: 'SYMLINK_ESCAPE',
          whatFailed: 'Symbolic link resolves outside the build root directory.',
          where: fullPath,
          nextStep: 'Keep all files inside the build directory or replace the symlink with a copied file.',
        });
      }

      let entryStat;
      try {
        entryStat = await fs.stat(realPath);
      } catch (err) {
        throw new OperationalError(
          {
            code: 'UNREADABLE_PATH',
            whatFailed: 'Unable to inspect file metadata inside build directory.',
            where: fullPath,
            nextStep: 'Verify file permissions and retry.',
          },
          { cause: err },
        );
      }

      if (entryStat.isDirectory()) {
        if (visitedDirs.has(realPath)) continue;
        visitedDirs.add(realPath);
        await walk(fullPath);
        continue;
      }

      if (entryStat.isFile()) {
        const relativePath = path.relative(rootRealPath, fullPath).split(path.sep).join('/');
        const walked: WalkedFile = {
          absolutePath: realPath,
          relativePath,
          sizeBytes: entryStat.size,
        };
        if (/\.html?$/i.test(entry.name)) {
          htmlFiles.push(walked);
        } else {
          resourceFiles.push(walked);
        }
      }
    }
  }

  await walk(rootRealPath);

  if (htmlFiles.length === 0) {
    throw new OperationalError({
      code: 'EMPTY_BUILD',
      whatFailed: 'Build directory contains zero HTML files.',
      where: rootDir,
      nextStep: 'Run your site build command first so HTML files exist in the target folder.',
    });
  }

  return { rootRealPath, htmlFiles, resourceFiles };
}
