import { useMemo, useState } from 'react';
import { Archive, Download, RotateCcw, Search } from 'lucide-react';
import type { Manifest } from '@openaccess-guard/core';
import { triggerJsonDownload } from '../utils/engine';

interface KnowledgeVaultViewProps {
  manifest: Manifest;
  candidateRoutes: ReadonlySet<string>;
  onRequestRetire: (route: string) => void;
  onRestoreRetirement: (route: string) => void;
}

export function KnowledgeVaultView({
  manifest,
  candidateRoutes,
  onRequestRetire,
  onRestoreRetirement,
}: KnowledgeVaultViewProps) {
  const [query, setQuery] = useState('');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.entries(manifest.routes)
      .filter(([route, entry]) => {
        if (!q) return true;
        return `${route} ${entry.title} ${entry.sourceFile}`.toLowerCase().includes(q);
      })
      .map(([route, entry]) => {
        const retirement = manifest.retirements[route];
        const isRetired = Boolean(retirement?.active);
        const status = isRetired
          ? 'retired'
          : candidateRoutes.has(route)
            ? 'active'
            : 'missing';
        return { route, entry, retirement: isRetired ? retirement : undefined, status };
      });
  }, [manifest, candidateRoutes, query]);

  const totalAnchors = Object.values(manifest.routes).reduce(
    (sum, entry) => sum + Object.keys(entry.historicalAnchors).length,
    0,
  );
  const totalResources = Object.keys(manifest.resources).length;
  const activeRetirements = Object.values(manifest.retirements).filter((r) => r.active).length;

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Knowledge Vault
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Historical Manifest v{manifest.schemaVersion} ·{' '}
            <span className="tabular-nums">{Object.keys(manifest.routes).length} routes</span> ·{' '}
            <span className="tabular-nums">{totalAnchors} protected anchors</span> ·{' '}
            <span className="tabular-nums">{totalResources} resources</span> ·{' '}
            <span className="tabular-nums">{activeRetirements} retired</span>
          </p>
        </div>

        <button
          type="button"
          onClick={() =>
            triggerJsonDownload('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`)
          }
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-800 whitespace-nowrap dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Export manifest.json
        </button>
      </div>

      <label className="relative block max-w-sm">
        <span className="sr-only">Search historical routes</span>
        <Search
          className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400"
          aria-hidden="true"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search route, title, or file"
          className="w-full rounded-md border border-slate-200 bg-white py-2 pr-3 pl-9 text-sm text-slate-900 placeholder:text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400"
        />
      </label>

      <div className="min-w-0 overflow-x-auto border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <table className="w-full min-w-[720px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
              <th scope="col" className="px-4 py-3">Canonical route</th>
              <th scope="col" className="px-4 py-3">Status</th>
              <th scope="col" className="px-4 py-3 text-right">Anchors</th>
              <th scope="col" className="px-4 py-3">SimHash</th>
              <th scope="col" className="px-4 py-3">First seen</th>
              <th scope="col" className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
            {rows.map(({ route, entry, retirement, status }) => {
              const historicalCount = Object.keys(entry.historicalAnchors).length;
              return (
                <tr
                  key={route}
                  className="transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <td className="px-4 py-3 align-top">
                    <div className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {route}
                    </div>
                    <div className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                      {entry.title || '(no title)'}
                    </div>
                    {retirement && (
                      <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Reason: {retirement.reason}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top text-xs font-medium whitespace-nowrap">
                    {status === 'active' && (
                      <span className="text-emerald-700 dark:text-emerald-400">Active</span>
                    )}
                    {status === 'retired' && (
                      <span className="text-slate-600 dark:text-slate-400">
                        Retired ({retirement?.status ?? 'gone'})
                      </span>
                    )}
                    {status === 'missing' && (
                      <span className="text-red-700 dark:text-red-400">Removed</span>
                    )}
                  </td>
                  <td className="px-4 py-3 align-top text-right font-mono text-xs tabular-nums text-slate-800 dark:text-slate-200">
                    {historicalCount}
                  </td>
                  <td className="px-4 py-3 align-top font-mono text-xs text-slate-600 dark:text-slate-400">
                    {entry.simHash}
                  </td>
                  <td className="px-4 py-3 align-top font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                    {entry.firstSeen.slice(0, 10)}
                  </td>
                  <td className="px-4 py-3 align-top text-right whitespace-nowrap">
                    {retirement ? (
                      <button
                        type="button"
                        onClick={() => onRestoreRetirement(route)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Undo retire
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onRequestRetire(route)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Archive className="h-3 w-3" aria-hidden="true" />
                        Retire
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
