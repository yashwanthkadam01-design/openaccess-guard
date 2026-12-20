import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Info,
  Search,
  XCircle,
} from 'lucide-react';
import type { Category, CompareResult, Finding, FindingState, Severity } from '@openaccess-guard/core';

interface DiffViewProps {
  result: CompareResult;
  onRequestRetire: (route: string) => void;
  onInspectRoute: (route: string) => void;
}

const SEVERITY_META: Record<
  Severity,
  { label: string; textClass: string; Icon: typeof XCircle }
> = {
  critical: {
    label: 'Critical',
    textClass: 'text-red-700 dark:text-red-400',
    Icon: XCircle,
  },
  high: {
    label: 'High',
    textClass: 'text-amber-700 dark:text-amber-400',
    Icon: AlertTriangle,
  },
  medium: {
    label: 'Medium',
    textClass: 'text-slate-700 dark:text-slate-300',
    Icon: Info,
  },
  low: {
    label: 'Low',
    textClass: 'text-slate-600 dark:text-slate-400',
    Icon: Info,
  },
};

export function DiffView({ result, onRequestRetire, onInspectRoute }: DiffViewProps) {
  const [stateFilter, setStateFilter] = useState<'all' | FindingState>('new');
  const [categoryFilter, setCategoryFilter] = useState<'all' | Category>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | Severity>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => {
    const first = result.findings.find((f) => f.state === 'new');
    return first ? new Set([first.id]) : new Set();
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filteredFindings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return result.findings.filter((f) => {
      if (stateFilter !== 'all' && f.state !== stateFilter) return false;
      if (categoryFilter !== 'all' && f.category !== categoryFilter) return false;
      if (severityFilter !== 'all' && f.severity !== severityFilter) return false;
      if (q) {
        const hay = `${f.route} ${f.ruleId} ${f.summary} ${f.location.file ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [result.findings, stateFilter, categoryFilter, severityFilter, searchQuery]);

  function toggleExpanded(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  async function handleCopySnippet(findingId: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(findingId);
      window.setTimeout(() => setCopiedId((curr) => (curr === findingId ? null : curr)), 1600);
    } catch {
      // Clipboard may be restricted in non-HTTPS contexts; keep UI responsive.
    }
  }

  const { summary } = result;

  return (
    <div className="min-w-0 space-y-8">
      {/* Status Banner + Flat Metric Strip */}
      <section aria-labelledby="diff-summary-heading" className="min-w-0 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-baseline sm:justify-between">
          <div className="min-w-0">
            <h1
              id="diff-summary-heading"
              className="text-2xl font-semibold tracking-tight text-slate-900 break-words dark:text-slate-50"
            >
              {summary.passed ? 'Release check passed' : 'Blocking regressions detected'}
            </h1>
            <p className="mt-1 text-sm text-slate-600 break-words dark:text-slate-400">
              <span>{result.baselineLabel}</span>
              <span className="mx-2 text-slate-400 dark:text-slate-600" aria-hidden="true">/</span>
              <span>{result.candidateLabel}</span>
              <span className="mx-2 text-slate-400 dark:text-slate-600" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums whitespace-nowrap">exit code {summary.exitCode}</span>
            </p>
          </div>
          <div className="shrink-0 text-sm font-medium whitespace-nowrap">
            {summary.passed ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {summary.warningCount > 0
                  ? `Passed (${summary.warningCount} warning${summary.warningCount === 1 ? '' : 's'})`
                  : 'Passed'}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-red-700 dark:text-red-400">
                <XCircle className="h-4 w-4" aria-hidden="true" />
                {summary.blockingCount} blocking {summary.blockingCount === 1 ? 'issue' : 'issues'}
              </span>
            )}
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-px border border-slate-200 bg-slate-200 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-800">
          <div className="min-w-0 bg-white p-3.5 sm:p-4 dark:bg-slate-900">
            <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">Blocking regressions</dt>
            <dd
              className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                summary.blockingCount > 0
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {summary.blockingCount}
            </dd>
          </div>
          <div className="min-w-0 bg-white p-3.5 sm:p-4 dark:bg-slate-900">
            <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">Non-blocking warnings</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {summary.warningCount}
            </dd>
          </div>
          <div className="min-w-0 bg-white p-3.5 sm:p-4 dark:bg-slate-900">
            <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">Routes inspected</dt>
            <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {summary.candidateRoutes}
              <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                of {summary.baselineRoutes}
              </span>
            </dd>
          </div>
          <div className="min-w-0 bg-white p-3.5 sm:p-4 dark:bg-slate-900">
            <dt className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Resolved / legacy ignored
            </dt>
            <dd className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {summary.resolvedCount}
              <span className="mx-1 text-base font-normal text-slate-400 dark:text-slate-600">/</span>
              <span className="text-slate-600 dark:text-slate-400">{summary.legacyIgnoredCount}</span>
            </dd>
          </div>
        </dl>
      </section>

      {/* Filter Toolbar */}
      <section aria-label="Filter findings" className="min-w-0 space-y-4">
        <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div
            role="tablist"
            aria-label="Finding state"
            className="flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900"
          >
            {(
              [
                ['new', `New (${summary.totalNew})`],
                ...(summary.persistingMissingCount > 0
                  ? [['persisting-missing', `Persisting (${summary.persistingMissingCount})`] as const]
                  : []),
                ['resolved', `Resolved (${summary.resolvedCount})`],
                ['legacy', 'Legacy'],
                ['all', 'All'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={stateFilter === value}
                onClick={() => setStateFilter(value)}
                className={`shrink-0 rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-3 ${
                  stateFilter === value
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="relative w-full min-w-0 sm:w-56">
              <span className="sr-only">Search routes or rules</span>
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by route or rule"
                className="w-full min-w-0 rounded-md border border-slate-200 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-900 placeholder:text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-400"
              />
            </label>

            <label className="min-w-0 flex-1 sm:flex-none">
              <span className="sr-only">Filter by category</span>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value as 'all' | Category)}
                className="w-full min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 sm:w-auto dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="all">All categories</option>
                <option value="preservation">Preservation</option>
                <option value="accessibility">Accessibility</option>
              </select>
            </label>

            <label className="min-w-0 flex-1 sm:flex-none">
              <span className="sr-only">Filter by severity</span>
              <select
                value={severityFilter}
                onChange={(e) => setSeverityFilter(e.target.value as 'all' | Severity)}
                className="w-full min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 sm:w-auto dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="all">All severities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </label>
          </div>
        </div>

        {/* Findings List */}
        {filteredFindings.length === 0 ? (
          <div className="border border-slate-200 bg-white px-6 py-10 text-center dark:border-slate-800 dark:bg-slate-900">
            <CheckCircle2
              className="mx-auto h-6 w-6 text-emerald-700 dark:text-emerald-400"
              aria-hidden="true"
            />
            <p className="mt-3 text-sm font-medium text-slate-900 dark:text-slate-100">
              {stateFilter === 'new' && summary.totalNew === 0
                ? 'No new regressions detected in this release.'
                : 'No findings match the current filter.'}
            </p>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {summary.retiredCount > 0
                ? `${summary.retiredCount} target${summary.retiredCount === 1 ? ' is' : 's are'} explicitly retired and suppressed.`
                : 'Preexisting legacy accessibility debt stays isolated so teams can focus on new regressions.'}
            </p>
          </div>
        ) : (
          <ul
            key={`${result.baselineLabel}::${result.candidateLabel}::${stateFilter}`}
            className="min-w-0 divide-y divide-slate-200 border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900"
          >
            {filteredFindings.map((finding: Finding) => {
              const isExpanded = expandedIds.has(finding.id);
              const meta = SEVERITY_META[finding.severity];
              const Icon = finding.state === 'resolved' ? CheckCircle2 : meta.Icon;
              const anchorsAtRisk = Array.isArray(finding.evidence['anchorsAtRisk'])
                ? (finding.evidence['anchorsAtRisk'] as string[])
                : [];
              const canRetire =
                finding.state === 'new' &&
                (finding.ruleId === 'preservation/page-removed' ||
                  finding.ruleId === 'preservation/resource-removed');

              return (
                <li key={finding.id} className="diff-item-fade min-w-0 bg-white dark:bg-slate-900">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => toggleExpanded(finding.id)}
                    className="flex w-full min-w-0 items-start justify-between gap-3 px-3.5 py-3.5 text-left transition-colors hover:bg-slate-50 sm:gap-4 sm:px-4 dark:hover:bg-slate-800/50"
                  >
                    <div className="flex min-w-0 items-start gap-2.5 sm:gap-3">
                      <Icon
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          finding.state === 'resolved'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : meta.textClass
                        }`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-mono text-sm font-medium text-slate-900 break-all dark:text-slate-100">
                            {finding.route}
                          </span>
                          <span className="text-xs text-slate-500 break-all dark:text-slate-400">
                            <span
                              className={
                                finding.state === 'resolved'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : meta.textClass
                              }
                            >
                              {finding.state === 'resolved'
                                ? 'Resolved'
                                : finding.state === 'persisting-missing'
                                  ? 'Persisting'
                                  : meta.label}
                            </span>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="font-mono break-all">{finding.ruleId}</span>
                            {finding.suggestion.score !== null && (
                              <>
                                <span className="mx-1.5" aria-hidden="true">·</span>
                                <span className="tabular-nums text-emerald-700 dark:text-emerald-400">
                                  {finding.suggestion.matchReason === 'exact-content-hash'
                                    ? '100% SHA-256 match'
                                    : `${Math.round(finding.suggestion.score * 100)}% match`}
                                </span>
                              </>
                            )}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-slate-700 break-words dark:text-slate-300">
                          {finding.summary}
                        </p>
                      </div>
                    </div>
                    {isExpanded ? (
                      <ChevronDown className="mt-1 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    )}
                  </button>

                  {isExpanded && (
                    <div className="min-w-0 border-t border-slate-100 bg-slate-50/70 px-3.5 py-4 sm:px-4 sm:pl-11 dark:border-slate-800/70 dark:bg-slate-950/50">
                      <div className="grid min-w-0 gap-4 md:grid-cols-2">
                        <div className="min-w-0 space-y-2 text-xs">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            Who is affected
                          </p>
                          <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                            {finding.affectedUsers.map((user) => (
                              <li key={user}>{user}</li>
                            ))}
                          </ul>
                          {anchorsAtRisk.length > 0 && (
                            <p className="pt-1 text-slate-600 break-words dark:text-slate-400">
                              Anchors at risk:{' '}
                              <span className="font-mono text-slate-800 break-all dark:text-slate-200">
                                {anchorsAtRisk.map((a) => `#${a}`).join(', ')}
                              </span>
                            </p>
                          )}
                          {finding.location.file && (
                            <p className="text-slate-600 break-words dark:text-slate-400">
                              Source:{' '}
                              <span className="font-mono text-slate-800 break-all dark:text-slate-200">
                                {finding.location.file}
                                {finding.location.selector ? ` (${finding.location.selector})` : ''}
                              </span>
                            </p>
                          )}
                        </div>

                        <div className="min-w-0 space-y-2 text-xs">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            Recommended correction
                            {finding.suggestion.candidateRoute &&
                              finding.suggestion.score !== null && (
                                <span className="ml-2 font-normal text-emerald-700 dark:text-emerald-400">
                                  {finding.suggestion.matchReason === 'exact-content-hash'
                                    ? 'exact SHA-256 match'
                                    : `${finding.suggestion.confidence} confidence · ${Math.round(finding.suggestion.score * 100)}%`}
                                </span>
                              )}
                          </p>
                          <p className="text-slate-700 break-words dark:text-slate-300">
                            {finding.suggestion.action}
                          </p>

                          {finding.suggestion.snippet && (
                            <div className="flex min-w-0 items-start justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
                              <code className="min-w-0 overflow-x-auto font-mono text-xs text-slate-900 break-all dark:text-slate-100">
                                {finding.suggestion.snippet}
                              </code>
                              <button
                                type="button"
                                aria-label={`Copy fix snippet for ${finding.route}`}
                                onClick={() =>
                                  handleCopySnippet(finding.id, finding.suggestion.snippet ?? '')
                                }
                                className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                              >
                                {copiedId === finding.id ? (
                                  <>
                                    <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                    Copy
                                  </>
                                )}
                              </button>
                            </div>
                          )}

                          <p className="text-slate-600 break-words dark:text-slate-400">
                            Validate: {finding.validationStep}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => onInspectRoute(finding.route)}
                          className="shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          Inspect route HTML
                        </button>
                        {canRetire && (
                          <button
                            type="button"
                            onClick={() => onRequestRetire(finding.route)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                          >
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            {finding.ruleId === 'preservation/resource-removed'
                              ? 'Retire resource'
                              : 'Retire route'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <footer className="border-t border-slate-200 pt-4 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
        Automated static checks detect only a subset of WCAG success criteria and cannot certify
        accessibility compliance. Review alt-text meaning, reading order, and keyboard usability
        manually before publishing.
      </footer>
    </div>
  );
}
