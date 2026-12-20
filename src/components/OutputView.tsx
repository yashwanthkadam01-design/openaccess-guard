import { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { CompareResult } from '@openaccess-guard/core';
import { formatJsonReport, formatTerminalReport } from '@openaccess-guard/reporters';
import { triggerJsonDownload } from '../utils/engine';

interface OutputViewProps {
  result: CompareResult;
}

export function OutputView({ result }: OutputViewProps) {
  const [format, setFormat] = useState<'terminal' | 'json'>('terminal');
  const [copied, setCopied] = useState(false);

  const output = useMemo(
    () => (format === 'json' ? formatJsonReport(result) : formatTerminalReport(result)),
    [format, result],
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(output);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard denial in restricted frames.
    }
  }

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            CLI &amp; JSON Output
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Exact output produced by the <span className="font-mono">@openaccess-guard/reporters</span> package.
          </p>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Report format"
            className="inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-md border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900"
          >
            <button
              type="button"
              role="tab"
              aria-selected={format === 'terminal'}
              onClick={() => setFormat('terminal')}
              className={`shrink-0 rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                format === 'terminal'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              Terminal
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={format === 'json'}
              onClick={() => setFormat('json')}
              className={`shrink-0 rounded px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                format === 'json'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-50'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
              }`}
            >
              JSON
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copied ? 'Copied' : 'Copy output'}
          </button>

          <button
            type="button"
            onClick={() => triggerJsonDownload('report.json', formatJsonReport(result))}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download JSON
          </button>
        </div>
      </div>

      <pre className="max-w-full overflow-x-auto rounded-md border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 dark:border-slate-800">
        {output}
      </pre>

      <section
        aria-labelledby="cli-usage-heading"
        className="min-w-0 space-y-2 border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2
          id="cli-usage-heading"
          className="text-sm font-semibold text-slate-900 dark:text-slate-100"
        >
          Run locally with the CLI
        </h2>
        <pre className="max-w-full overflow-x-auto rounded bg-slate-100 p-3 font-mono text-xs text-slate-800 dark:bg-slate-950 dark:text-slate-200">
{`npm run build:packages
node packages/cli/dist/cli.js snapshot examples/before --out .openaccess-guard/manifest.json
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/broken
node packages/cli/dist/cli.js compare .openaccess-guard/manifest.json examples/repair
node packages/cli/dist/cli.js retire /fees --manifest .openaccess-guard/manifest.json --reason "Archived" --by maintainer
node packages/cli/dist/cli.js restore /fees --manifest .openaccess-guard/manifest.json --reason "Re-opened" --by maintainer`}
        </pre>
      </section>
    </div>
  );
}
