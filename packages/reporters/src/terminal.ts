import type { CompareResult, Finding, Severity } from '@openaccess-guard/core';

export interface TerminalFormatOptions {
  color?: boolean;
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
} as const;

const SEVERITY_LABEL: Record<Severity, { symbol: string; text: string; color: keyof typeof ANSI }> = {
  critical: { symbol: '✖', text: 'CRITICAL', color: 'red' },
  high: { symbol: '▲', text: 'HIGH', color: 'yellow' },
  medium: { symbol: '●', text: 'MEDIUM', color: 'cyan' },
  low: { symbol: '·', text: 'LOW', color: 'dim' },
};

function paint(text: string, color: keyof typeof ANSI, useColor: boolean): string {
  return useColor ? `${ANSI[color]}${text}${ANSI.reset}` : text;
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function groupByRuleAndSeverity(findings: readonly Finding[]): Array<{
  ruleId: string;
  severity: Severity;
  items: Finding[];
}> {
  const map = new Map<string, { ruleId: string; severity: Severity; items: Finding[] }>();
  for (const finding of findings) {
    const key = `${finding.severity}::${finding.ruleId}`;
    let group = map.get(key);
    if (!group) {
      group = { ruleId: finding.ruleId, severity: finding.severity, items: [] };
      map.set(key, group);
    }
    group.items.push(finding);
  }
  return [...map.values()];
}

export function formatTerminalReport(
  result: CompareResult,
  options: TerminalFormatOptions = {},
): string {
  const useColor = options.color ?? false;
  const lines: string[] = [];
  const { summary } = result;

  lines.push(paint(`OpenAccess Guard v${result.toolVersion} — Differential Check`, 'bold', useColor));
  lines.push(
    `Baseline:  ${result.baselineLabel} (${formatNumber(summary.baselineRoutes)} routes, ${formatNumber(summary.baselineAnchors)} anchors)`,
  );
  lines.push(
    `Candidate: ${result.candidateLabel} (${formatNumber(summary.candidateRoutes)} routes, ${formatNumber(summary.candidateAnchors)} anchors)`,
  );
  lines.push(
    `Policy:    ${result.policy.mode} (fail on: ${result.policy.failOn.join(', ')})`,
  );

  const newFindings = result.findings.filter((f) => f.state === 'new');
  const resolvedFindings = result.findings.filter((f) => f.state === 'resolved');

  if (newFindings.length === 0) {
    lines.push('');
    lines.push(paint('No new regressions detected.', 'green', useColor));
  } else {
    const groups = groupByRuleAndSeverity(newFindings);
    for (const group of groups) {
      const meta = SEVERITY_LABEL[group.severity];
      lines.push('');
      lines.push(
        `${paint(`${meta.symbol} ${meta.text}`, meta.color, useColor)}  ${paint(group.ruleId, 'bold', useColor)} (${group.items.length})`,
      );

      group.items.forEach((finding, index) => {
        const num = index + 1;
        const loc = finding.location.file ? `  (${finding.location.file})` : '';
        lines.push(`  ${num}. ${finding.route}${paint(loc, 'dim', useColor)}`);
        lines.push(`     What:   ${finding.summary}`);
        if (finding.affectedUsers.length > 0) {
          lines.push(`     Impact: ${finding.affectedUsers[0]}`);
        }
        const anchorsAtRisk = Array.isArray(finding.evidence['anchorsAtRisk'])
          ? (finding.evidence['anchorsAtRisk'] as string[])
          : [];
        if (anchorsAtRisk.length > 0) {
          lines.push(
            `     Risk:   ${anchorsAtRisk.length} anchor${anchorsAtRisk.length === 1 ? '' : 's'} (${anchorsAtRisk.map((a) => `#${a}`).join(', ')})`,
          );
        }

        if (finding.suggestion.candidateRoute && finding.suggestion.score !== null) {
          const pct = Math.round(finding.suggestion.score * 100);
          const targetLabel = finding.suggestion.candidateAnchor
            ? `#${finding.suggestion.candidateAnchor}`
            : finding.suggestion.candidateRoute;
          lines.push(
            `     Fix (${pct}% match, ${finding.suggestion.confidence}): ${finding.suggestion.action.replace(finding.suggestion.candidateRoute, targetLabel)}`,
          );
        } else {
          lines.push(`     Fix:    ${finding.suggestion.action}`);
        }

        if (finding.suggestion.snippet) {
          const fmt = finding.suggestion.snippetFormat ?? 'snippet';
          lines.push(`     ${paint(`Snippet (${fmt}):`, 'dim', useColor)} ${finding.suggestion.snippet}`);
        }
      });
    }
  }

  if (resolvedFindings.length > 0) {
    lines.push('');
    lines.push(paint(`Resolved improvements (${resolvedFindings.length}):`, 'green', useColor));
    for (const item of resolvedFindings.slice(0, 5)) {
      lines.push(`  + ${item.route} — ${item.summary}`);
    }
    if (resolvedFindings.length > 5) {
      lines.push(`  + ...and ${resolvedFindings.length - 5} more resolved.`);
    }
  }

  lines.push('');
  lines.push('────────────────────────────────────────────────────────────────────');
  const statusLine = summary.passed
    ? paint('Result: PASSED (exit code 0)', 'green', useColor)
    : paint('Result: FAILED (exit code 1)', 'red', useColor);
  lines.push(statusLine);
  lines.push(
    `  Critical: ${summary.bySeverity.critical}  |  High: ${summary.bySeverity.high}  |  Medium: ${summary.bySeverity.medium}  |  Resolved: ${summary.resolvedCount}  |  Legacy ignored: ${summary.legacyIgnoredCount}  |  Retired: ${summary.retiredCount}`,
  );
  lines.push(
    paint(
      '  Note: Automated checks cover technical regressions only; manual assistive-tech testing still applies.',
      'dim',
      useColor,
    ),
  );

  return `${lines.join('\n')}\n`;
}
