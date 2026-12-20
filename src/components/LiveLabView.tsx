import { useMemo, type ChangeEvent } from 'react';
import { Upload } from 'lucide-react';
import type { TrailingSlashMode } from '@openaccess-guard/core';
import { parseStaticHtml } from '@openaccess-guard/parser-static';
import type { VirtualFile } from '../data/fixtures';

interface LiveLabViewProps {
  baselineFiles: VirtualFile[];
  candidateFiles: VirtualFile[];
  selectedFilePath: string;
  trailingSlash: TrailingSlashMode;
  basePath: string;
  onSelectFilePath: (path: string) => void;
  onUpdateBaselineHtml: (path: string, html: string) => void;
  onUpdateCandidateHtml: (path: string, html: string) => void;
  onChangeTrailingSlash: (mode: TrailingSlashMode) => void;
  onChangeBasePath: (basePath: string) => void;
  onImportCandidateFiles: (files: VirtualFile[]) => void;
}

export function LiveLabView({
  baselineFiles,
  candidateFiles,
  selectedFilePath,
  trailingSlash,
  basePath,
  onSelectFilePath,
  onUpdateBaselineHtml,
  onUpdateCandidateHtml,
  onChangeTrailingSlash,
  onChangeBasePath,
  onImportCandidateFiles,
}: LiveLabViewProps) {
  const allPaths = useMemo(() => {
    const set = new Set<string>([
      ...baselineFiles.map((f) => f.path),
      ...candidateFiles.map((f) => f.path),
    ]);
    return [...set].sort((a, b) => a.localeCompare(b, 'en'));
  }, [baselineFiles, candidateFiles]);

  const activePath = allPaths.includes(selectedFilePath)
    ? selectedFilePath
    : (allPaths[0] ?? 'index.html');

  const baselineFile = baselineFiles.find((f) => f.path === activePath);
  const candidateFile = candidateFiles.find((f) => f.path === activePath);

  const parsedCandidate = useMemo(() => {
    if (!candidateFile) return null;
    return parseStaticHtml(candidateFile.html, {
      route: `/${activePath}`,
      sourceFile: activePath,
    });
  }, [candidateFile, activePath]);

  async function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0) return;

    const imported: VirtualFile[] = [];
    for (const file of Array.from(fileList)) {
      if (!/\.html?$/i.test(file.name)) continue;
      const html = await file.text();
      const rel = file.webkitRelativePath
        ? file.webkitRelativePath.split('/').slice(1).join('/') || file.name
        : file.name;
      imported.push({ path: rel, html });
    }
    if (imported.length > 0) {
      onImportCandidateFiles(imported);
    }
    event.target.value = '';
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Live HTML Lab
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Edit baseline or candidate HTML directly. The <span className="font-mono">parse5</span> parser, SimHash, and diff engine recompute immediately in your browser.
          </p>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800">
          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
          Upload candidate HTML
          <input
            type="file"
            multiple
            accept=".html,.htm"
            onChange={handleFileInput}
            className="sr-only"
          />
        </label>
      </div>

      {/* Controls */}
      <div className="grid gap-4 border border-slate-200 bg-white p-4 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-900">
        <label className="space-y-1.5">
          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            File path
          </span>
          <select
            value={activePath}
            onChange={(e) => onSelectFilePath(e.target.value)}
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          >
            {allPaths.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1.5">
          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Trailing slash mode
          </span>
          <select
            value={trailingSlash}
            onChange={(e) => onChangeTrailingSlash(e.target.value as TrailingSlashMode)}
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value="preserve">preserve</option>
            <option value="always">always</option>
            <option value="never">never</option>
            <option value="ignore">ignore</option>
          </select>
        </label>

        <label className="space-y-1.5">
          <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Base path prefix
          </span>
          <input
            type="text"
            value={basePath}
            onChange={(e) => onChangeBasePath(e.target.value)}
            placeholder="/"
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>
      </div>

      {/* Side-by-side HTML editors */}
      <div className="grid gap-4 lg:grid-cols-2">
        <label className="flex flex-col space-y-1.5">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Baseline HTML ({baselineFile ? activePath : 'not present in baseline'})
          </span>
          <textarea
            value={baselineFile?.html ?? ''}
            onChange={(e) => onUpdateBaselineHtml(activePath, e.target.value)}
            rows={14}
            spellCheck={false}
            placeholder="Paste baseline HTML here..."
            className="w-full rounded-md border border-slate-200 bg-white p-3 font-mono text-xs leading-relaxed text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>

        <label className="flex flex-col space-y-1.5">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Candidate HTML ({candidateFile ? activePath : 'removed from candidate'})
          </span>
          <textarea
            value={candidateFile?.html ?? ''}
            onChange={(e) => onUpdateCandidateHtml(activePath, e.target.value)}
            rows={14}
            spellCheck={false}
            placeholder="Paste candidate HTML here..."
            className="w-full rounded-md border border-slate-200 bg-white p-3 font-mono text-xs leading-relaxed text-slate-900 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          />
        </label>
      </div>

      {/* Live parse5 inspection readout */}
      {parsedCandidate && (
        <section className="border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Extracted from candidate HTML
          </h2>
          <dl className="mt-3 grid gap-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Title / Lang</dt>
              <dd className="mt-1 font-medium text-slate-900 dark:text-slate-100">
                {parsedCandidate.title || '(none)'} · {parsedCandidate.lang ?? 'missing'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">64-bit SimHash</dt>
              <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
                {parsedCandidate.simHash}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Anchors (case-sensitive)</dt>
              <dd className="mt-1 font-mono text-slate-900 dark:text-slate-100">
                {parsedCandidate.anchors.length > 0
                  ? parsedCandidate.anchors.map((a) => `#${a}`).join(', ')
                  : '(none)'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500 dark:text-slate-400">Duplicate IDs / A11y issues</dt>
              <dd className="mt-1 font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {parsedCandidate.duplicateIds.length} duplicate ·{' '}
                {Object.values(parsedCandidate.a11yFingerprints).reduce((a, b) => a + b, 0)} flagged
              </dd>
            </div>
          </dl>
        </section>
      )}
    </div>
  );
}
