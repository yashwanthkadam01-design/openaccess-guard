/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  Database,
  FileCode2,
  GitCompareArrows,
  Menu,
  Moon,
  RotateCcw,
  Sun,
  Terminal,
  X,
} from 'lucide-react';
import {
  retireTargetInManifest,
  type Manifest,
  type RetirementEntry,
  type TrailingSlashMode,
} from '@openaccess-guard/core';
import { FIXTURE_PRESETS, type VirtualFile } from './data/fixtures';
import { buildManifestFromVirtualFiles, runBrowserComparison } from './utils/engine';
import { DiffView } from './components/DiffView';
import { RetireDialog } from './components/RetireDialog';

const KnowledgeVaultView = lazy(() =>
  import('./components/KnowledgeVaultView').then((m) => ({ default: m.KnowledgeVaultView })),
);
const LiveLabView = lazy(() =>
  import('./components/LiveLabView').then((m) => ({ default: m.LiveLabView })),
);
const OutputView = lazy(() =>
  import('./components/OutputView').then((m) => ({ default: m.OutputView })),
);

type NavView = 'diff' | 'vault' | 'lab' | 'output';

const NAV_ITEMS: ReadonlyArray<{ id: NavView; label: string; Icon: typeof GitCompareArrows }> = [
  { id: 'diff', label: 'Diff Report', Icon: GitCompareArrows },
  { id: 'vault', label: 'Knowledge Vault', Icon: Database },
  { id: 'lab', label: 'Live HTML Lab', Icon: FileCode2 },
  { id: 'output', label: 'CLI & JSON', Icon: Terminal },
];

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('oag-theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [activeView, setActiveView] = useState<NavView>('diff');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [presetId, setPresetId] = useState<string>(FIXTURE_PRESETS[0]!.id);
  const preset = FIXTURE_PRESETS.find((p) => p.id === presetId) ?? FIXTURE_PRESETS[0]!;

  const [baselineFiles, setBaselineFiles] = useState<VirtualFile[]>(preset.baselineFiles);
  const [candidateFiles, setCandidateFiles] = useState<VirtualFile[]>(preset.candidateFiles);
  const [trailingSlash, setTrailingSlash] = useState<TrailingSlashMode>(preset.trailingSlash);
  const [basePath, setBasePath] = useState<string>(preset.basePath);
  const [retirements, setRetirements] = useState<Record<string, RetirementEntry>>({});
  const [selectedFilePath, setSelectedFilePath] = useState<string>(
    preset.baselineFiles[0]?.path ?? 'index.html',
  );
  const [retireTargetRoute, setRetireTargetRoute] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>('');

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      window.localStorage.setItem('oag-theme', darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }, [darkMode]);

  function loadPreset(nextId: string) {
    const next = FIXTURE_PRESETS.find((p) => p.id === nextId);
    if (!next) return;
    setPresetId(next.id);
    setBaselineFiles(next.baselineFiles.map((f) => ({ ...f })));
    setCandidateFiles(next.candidateFiles.map((f) => ({ ...f })));
    setTrailingSlash(next.trailingSlash);
    setBasePath(next.basePath);
    setRetirements({});
    setSelectedFilePath(next.baselineFiles[0]?.path ?? 'index.html');
    setAnnouncement(`Loaded fixture ${next.shortLabel}.`);
  }

  const baselineManifest: Manifest = useMemo(() => {
    const built = buildManifestFromVirtualFiles(baselineFiles, {
      basePath,
      trailingSlash,
      timestamp: preset.baselineTimestamp,
      ...(preset.baselineResources ? { resources: preset.baselineResources } : {}),
    });
    let withRetirements = built;
    for (const [target, entry] of Object.entries(retirements)) {
      if (!entry.active) continue;
      withRetirements = retireTargetInManifest(withRetirements, target, {
        reason: entry.reason,
        status: entry.status,
        approvedAt: entry.retiredAt,
        ...(entry.approvedBy ? { approvedBy: entry.approvedBy } : {}),
        ...(entry.replacedBy ? { replacedBy: entry.replacedBy } : {}),
      });
    }
    return withRetirements;
  }, [baselineFiles, basePath, trailingSlash, preset.baselineTimestamp, preset.baselineResources, retirements]);

  const candidateManifest: Manifest = useMemo(
    () =>
      buildManifestFromVirtualFiles(candidateFiles, {
        basePath,
        trailingSlash,
        timestamp: preset.candidateTimestamp,
        ...(preset.candidateResources ? { resources: preset.candidateResources } : {}),
      }),
    [candidateFiles, basePath, trailingSlash, preset.candidateTimestamp, preset.candidateResources],
  );

  const compareResult = useMemo(
    () =>
      runBrowserComparison(baselineManifest, candidateManifest, {
        baselineLabel: preset.baselineLabel,
        candidateLabel: preset.candidateLabel,
        trailingSlash,
        basePath,
      }),
    [baselineManifest, candidateManifest, preset.baselineLabel, preset.candidateLabel, trailingSlash, basePath],
  );

  const candidateRouteSet = useMemo(
    () => new Set(Object.keys(candidateManifest.routes)),
    [candidateManifest.routes],
  );

  function handleConfirmRetire(payload: { route: string; reason: string; approvedBy: string }) {
    const retiredAt = new Date().toISOString();
    const isResource = Boolean(baselineManifest.resources[payload.route]);
    setRetirements((prev) => ({
      ...prev,
      [payload.route]: {
        target: payload.route,
        kind: isResource ? 'resource' : 'route',
        status: 'gone',
        reason: payload.reason,
        retiredAt,
        approvedBy: payload.approvedBy,
        active: true,
        history: [
          ...(prev[payload.route]?.history ?? []),
          {
            action: 'retired',
            at: retiredAt,
            reason: payload.reason,
            by: payload.approvedBy,
          },
        ],
      },
    }));
    setRetireTargetRoute(null);
    setAnnouncement(`Retired ${payload.route}.`);
  }

  function handleRestoreRetirement(route: string) {
    setRetirements((prev) => {
      const next = { ...prev };
      delete next[route];
      return next;
    });
    setAnnouncement(`Restored ${route} to historical protection.`);
  }

  function handleInspectRoute(route: string) {
    const entry = baselineManifest.routes[route] ?? candidateManifest.routes[route];
    if (entry?.sourceFile) {
      setSelectedFilePath(entry.sourceFile);
    }
    setActiveView('lab');
  }

  function updateFileHtml(
    list: VirtualFile[],
    setter: (files: VirtualFile[]) => void,
    filePath: string,
    html: string,
  ) {
    const exists = list.some((f) => f.path === filePath);
    if (exists) {
      setter(list.map((f) => (f.path === filePath ? { ...f, html } : f)));
    } else {
      setter([...list, { path: filePath, html }]);
    }
  }

  function handleImportCandidateFiles(imported: VirtualFile[]) {
    setCandidateFiles((prev) => {
      const byPath = new Map(prev.map((f) => [f.path, f]));
      for (const file of imported) {
        byPath.set(file.path, file);
      }
      return [...byPath.values()];
    });
    if (imported[0]) {
      setSelectedFilePath(imported[0].path);
    }
    setAnnouncement(`Imported ${imported.length} candidate HTML file(s).`);
  }

  const activeNavLabel = NAV_ITEMS.find((item) => item.id === activeView)?.label ?? 'Diff Report';

  return (
    <div className="min-h-screen overflow-x-clip bg-slate-50 text-slate-800 dark:bg-[#0B1120] dark:text-slate-200">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded focus:bg-slate-900 focus:px-4 focus:py-2 focus:text-sm focus:text-white dark:focus:bg-slate-100 dark:focus:text-slate-900"
      >
        Skip to main content
      </a>

      {/* Screen-reader live announcement region for scan/fixture/retire updates */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement ||
          `${compareResult.summary.blockingCount} blocking regressions, ${compareResult.summary.warningCount} warnings.`}
      </div>

      <div className="flex min-h-screen min-w-0">
        {/* Desktop Sidebar Rail */}
        <aside
          aria-label="Workspace sidebar"
          className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex dark:border-slate-800 dark:bg-[#111827]"
        >
          <div className="flex h-14 items-center border-b border-slate-200 px-5 dark:border-slate-800">
            <span className="text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap dark:text-slate-50">
              OpenAccess Guard
            </span>
          </div>

          <nav aria-label="Workspace navigation" className="flex-1 space-y-1 p-3">
            {NAV_ITEMS.map(({ id, label, Icon }) => {
              const isActive = activeView === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => setActiveView(id)}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-50'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{label}</span>
                  {id === 'diff' && compareResult.summary.blockingCount > 0 && (
                    <span className="ml-auto font-mono text-xs tabular-nums text-red-700 dark:text-red-400">
                      {compareResult.summary.blockingCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="border-t border-slate-200 p-4 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
            <p className="font-medium text-slate-800 dark:text-slate-200">Local-first engine</p>
            <p className="mt-1 leading-relaxed">
              Runs in your browser with zero uploads, accounts, or AI dependencies.
            </p>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-40 flex md:hidden">
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setMobileNavOpen(false)}
              className="fixed inset-0 bg-slate-950/50"
            />
            <aside
              aria-label="Mobile navigation sidebar"
              className="relative z-50 flex w-64 flex-col bg-white shadow-xl dark:bg-[#111827]"
            >
              <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
                <span className="text-base font-semibold text-slate-900 dark:text-slate-50">
                  OpenAccess Guard
                </span>
                <button
                  type="button"
                  aria-label="Close menu"
                  onClick={() => setMobileNavOpen(false)}
                  className="rounded p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <nav aria-label="Mobile navigation" className="space-y-1 p-3">
                {NAV_ITEMS.map(({ id, label, Icon }) => {
                  const isActive = activeView === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => {
                        setActiveView(id);
                        setMobileNavOpen(false);
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-sm font-medium transition-colors ${
                        isActive
                          ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-50'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </nav>
            </aside>
          </div>
        )}

        {/* Main Column */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top Bar */}
          <header className="sticky top-0 z-20 flex h-14 min-w-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 sm:gap-4 sm:px-6 dark:border-slate-800 dark:bg-[#111827]">
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
              <button
                type="button"
                aria-label="Open navigation menu"
                onClick={() => setMobileNavOpen(true)}
                className="shrink-0 rounded p-1.5 text-slate-700 hover:bg-slate-100 md:hidden dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </button>
              <div className="flex min-w-0 items-center gap-2 text-sm">
                <span className="hidden truncate text-slate-500 sm:inline dark:text-slate-400">
                  {preset.shortLabel}
                </span>
                <span className="hidden text-slate-300 sm:inline dark:text-slate-700" aria-hidden="true">
                  /
                </span>
                <span className="truncate font-semibold text-slate-900 dark:text-slate-50">
                  {activeNavLabel}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setDarkMode((prev) => !prev)}
                aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {darkMode ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </header>

          {/* Main Workspace (contains Fixture Toolbar so every element sits inside a landmark) */}
          <main id="main-content" className="flex min-w-0 flex-1 flex-col">
            <section
              aria-label="Fixture selection"
              className="border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6 dark:border-slate-800 dark:bg-[#0B1120]"
            >
              <div className="mx-auto flex max-w-6xl min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <label className="flex min-w-0 max-w-full flex-1 items-center gap-2 text-xs font-medium text-slate-700 sm:flex-none dark:text-slate-300">
                    <span className="shrink-0">Fixture</span>
                    <select
                      value={presetId}
                      onChange={(e) => loadPreset(e.target.value)}
                      className="min-w-0 flex-1 truncate rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 sm:flex-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    >
                      {FIXTURE_PRESETS.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <button
                    type="button"
                    onClick={() => loadPreset(presetId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    Reset fixture
                  </button>
                </div>

                <p className="min-w-0 max-w-xl text-xs text-slate-600 break-words dark:text-slate-400">
                  {preset.description}
                </p>
              </div>
            </section>

            <div className="mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 py-6 sm:px-6 sm:py-8">
              {activeView === 'diff' && (
                <DiffView
                  result={compareResult}
                  onRequestRetire={(route) => setRetireTargetRoute(route)}
                  onInspectRoute={handleInspectRoute}
                />
              )}

              <Suspense
                fallback={
                  <div className="border border-slate-200 bg-white px-4 py-8 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                    Loading view...
                  </div>
                }
              >
                {activeView === 'vault' && (
                  <KnowledgeVaultView
                    manifest={baselineManifest}
                    candidateRoutes={candidateRouteSet}
                    onRequestRetire={(route) => setRetireTargetRoute(route)}
                    onRestoreRetirement={handleRestoreRetirement}
                  />
                )}

                {activeView === 'lab' && (
                  <LiveLabView
                    baselineFiles={baselineFiles}
                    candidateFiles={candidateFiles}
                    selectedFilePath={selectedFilePath}
                    trailingSlash={trailingSlash}
                    basePath={basePath}
                    onSelectFilePath={setSelectedFilePath}
                    onUpdateBaselineHtml={(filePath, html) =>
                      updateFileHtml(baselineFiles, setBaselineFiles, filePath, html)
                    }
                    onUpdateCandidateHtml={(filePath, html) =>
                      updateFileHtml(candidateFiles, setCandidateFiles, filePath, html)
                    }
                    onChangeTrailingSlash={setTrailingSlash}
                    onChangeBasePath={setBasePath}
                    onImportCandidateFiles={handleImportCandidateFiles}
                  />
                )}

                {activeView === 'output' && <OutputView result={compareResult} />}
              </Suspense>
            </div>
          </main>
        </div>
      </div>

      {retireTargetRoute && (
        <RetireDialog
          route={retireTargetRoute}
          onCancel={() => setRetireTargetRoute(null)}
          onConfirm={handleConfirmRetire}
        />
      )}
    </div>
  );
}
