import { findBestAnchorReplacement, findBestReplacement } from './matcher.js';
import {
  DEFAULT_CONFIG,
  TOOL_VERSION,
  type Category,
  type CompareResult,
  type CompareSummary,
  type Config,
  type Finding,
  type Manifest,
  type RouteEntry,
  type Severity,
} from './schema.js';
import { isIgnoredRoute, toComparisonKey } from './url.js';

export interface CompareOptions {
  baselineLabel?: string;
  candidateLabel?: string;
  config?: Config;
  generatedAt?: string;
}

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function makeFindingId(seed: string): string {
  // Deterministic 32-bit FNV-1a hex ID for stable diffs across runs.
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `oag_${hash.toString(16).padStart(8, '0')}`;
}

function buildRedirectSnippet(fromRoute: string, toRoute: string): string {
  const fromClean = fromRoute.endsWith('/') ? `${fromRoute}*` : fromRoute;
  const toClean = fromRoute.endsWith('/')
    ? `${toRoute.endsWith('/') ? toRoute : `${toRoute}/`}:splat`
    : toRoute;
  return `${fromClean}  ${toClean}  301`;
}

function isTrackableAsset(asset: string, extensions: readonly string[]): boolean {
  const clean = asset.split('#')[0]?.split('?')[0]?.toLowerCase() ?? '';
  return extensions.some((ext) => clean.endsWith(ext.toLowerCase()));
}

function describeFingerprint(fingerprint: string): {
  ruleId: string;
  landmark: string;
  tag: string;
  target: string;
} {
  const parts = fingerprint.split('::');
  return {
    ruleId: parts[0] ?? 'a11y/unknown',
    landmark: parts[1] ?? 'document',
    tag: parts[2] ?? 'element',
    target: parts.slice(3).join('::') || '(unnamed)',
  };
}

function countTotalAnchors(routes: ReadonlyArray<readonly [string, RouteEntry]>): number {
  let total = 0;
  for (const [, entry] of routes) {
    total += entry.anchors.length;
  }
  return total;
}

/**
 * Compares a historical Manifest (or snapshot) against a candidate build Manifest.
 * Distinguishes new regressions, resolved improvements, and unchanged legacy debt.
 */
export function compareManifests(
  baseline: Manifest,
  candidate: Manifest,
  options: CompareOptions = {},
): CompareResult {
  const config = options.config ?? DEFAULT_CONFIG;
  const trailingSlash = config.site.trailingSlash;
  const ignorePatterns = config.site.ignoreRoutes;
  const failOn = new Set<Severity>(config.policy.failOn);
  const generatedAt = options.generatedAt ?? new Date().toISOString();

  const baselineMap = new Map<string, [string, RouteEntry]>();
  const candidateMap = new Map<string, [string, RouteEntry]>();

  const retiredKeys = new Set<string>();
  for (const retiredRoute of Object.keys(baseline.retirements)) {
    retiredKeys.add(toComparisonKey(retiredRoute, trailingSlash));
  }
  for (const retiredRoute of Object.keys(candidate.retirements)) {
    retiredKeys.add(toComparisonKey(retiredRoute, trailingSlash));
  }

  for (const [route, entry] of Object.entries(baseline.routes)) {
    if (isIgnoredRoute(route, ignorePatterns)) continue;
    baselineMap.set(toComparisonKey(route, trailingSlash), [route, entry]);
  }

  for (const [route, entry] of Object.entries(candidate.routes)) {
    if (isIgnoredRoute(route, ignorePatterns)) continue;
    candidateMap.set(toComparisonKey(route, trailingSlash), [route, entry]);
  }

  // Newly added or changed candidate routes serve as fuzzy replacement targets.
  const replacementCandidates: Array<[string, RouteEntry]> = [];
  for (const [key, [candRoute, candEntry]] of candidateMap.entries()) {
    const prev = baselineMap.get(key);
    if (!prev || prev[1].status !== 'active' || prev[1].contentHash !== candEntry.contentHash) {
      replacementCandidates.push([candRoute, candEntry]);
    }
  }

  const findings: Finding[] = [];
  let legacyIgnoredCount = 0;
  let retiredCount = 0;

  // 1. Check baseline routes against candidate.
  for (const [key, [baseRoute, baseEntry]] of baselineMap.entries()) {
    const candPair = candidateMap.get(key);

    if (retiredKeys.has(key) || baseEntry.status === 'retired') {
      retiredCount += 1;
      continue;
    }

    if (!candPair) {
      if (!config.modules.preservation.enabled) continue;

      const match = findBestReplacement(
        baseRoute,
        baseEntry,
        replacementCandidates,
        config.modules.preservation.fuzzyMatchThreshold,
      );

      findings.push({
        id: makeFindingId(`page-removed:${baseRoute}`),
        ruleId: 'preservation/page-removed',
        category: 'preservation',
        severity: 'critical',
        state: 'new',
        route: baseRoute,
        location: {
          file: baseEntry.sourceFile,
          selector: null,
          line: null,
        },
        summary: 'Previously published page was removed without a redirect.',
        affectedUsers: [
          'External visitors following bookmarks or search results',
          'Readers referencing saved documentation links',
        ],
        evidence: {
          firstSeen: baseEntry.firstSeen,
          previousStatus: baseEntry.status,
          anchorsAtRisk: baseEntry.anchors,
        },
        suggestion: match
          ? {
              confidence: match.confidence,
              score: match.score,
              candidateRoute: match.candidateRoute,
              candidateAnchor: null,
              action: `Add a 301 redirect to ${match.candidateRoute}, or explicitly retire this route.`,
              snippetFormat: 'netlify-redirects',
              snippet: buildRedirectSnippet(baseRoute, match.candidateRoute),
            }
          : {
              confidence: 'manual',
              score: null,
              candidateRoute: null,
              candidateAnchor: null,
              action: 'Restore the page, add a 301 redirect, or record an approved retirement.',
              snippetFormat: 'cli',
              snippet: `openaccess-guard retire ${baseRoute} --manifest .openaccess-guard/manifest.json --reason "Describe why"`,
            },
        validationStep:
          'Restore the route, configure a redirect, or retire it, then re-run openaccess-guard compare.',
      });
      continue;
    }

    const [candRoute, candEntry] = candPair;

    // Previously removed route restored in candidate.
    if (baseEntry.status === 'removed' && candEntry.status === 'active') {
      findings.push({
        id: makeFindingId(`page-restored:${candRoute}`),
        ruleId: 'preservation/page-removed',
        category: 'preservation',
        severity: 'critical',
        state: 'resolved',
        route: candRoute,
        location: { file: candEntry.sourceFile, selector: null, line: null },
        summary: 'Previously removed page is reachable again.',
        affectedUsers: ['Visitors with saved bookmarks'],
        evidence: { firstSeen: baseEntry.firstSeen },
        suggestion: {
          confidence: 'manual',
          score: null,
          candidateRoute: candRoute,
          candidateAnchor: null,
          action: 'No further action needed.',
          snippetFormat: null,
          snippet: null,
        },
        validationStep: 'Update the baseline manifest after merging.',
      });
    }

    // 2. Fragment anchor preservation (case-sensitive per HTML spec).
    if (config.modules.preservation.enabled && config.modules.preservation.trackAnchors) {
      const candAnchorSet = new Set(candEntry.anchors);
      for (const anchor of baseEntry.anchors) {
        if (candAnchorSet.has(anchor)) continue;
        const anchorMatch = findBestAnchorReplacement(anchor, candEntry.anchors);

        findings.push({
          id: makeFindingId(`anchor-removed:${candRoute}#${anchor}`),
          ruleId: 'preservation/anchor-removed',
          category: 'preservation',
          severity: 'medium',
          state: 'new',
          route: candRoute,
          location: {
            file: candEntry.sourceFile,
            selector: `#${anchor}`,
            line: null,
          },
          summary: `Section anchor #${anchor} was removed or renamed.`,
          affectedUsers: [
            'Visitors following deep links to this specific section',
            'External tutorials and documentation bookmarks',
          ],
          evidence: {
            removedAnchor: anchor,
            availableAnchors: candEntry.anchors,
          },
          suggestion: anchorMatch
            ? {
                confidence: anchorMatch.confidence,
                score: anchorMatch.score,
                candidateRoute: candRoute,
                candidateAnchor: anchorMatch.candidateAnchor,
                action: `Preserve #${anchor} as a legacy alias before #${anchorMatch.candidateAnchor}.`,
                snippetFormat: 'html',
                snippet: `<span id="${anchor}"></span>`,
              }
            : {
                confidence: 'manual',
                score: null,
                candidateRoute: candRoute,
                candidateAnchor: null,
                action: `Restore id="${anchor}" on the corresponding section heading.`,
                snippetFormat: 'html',
                snippet: `<span id="${anchor}"></span>`,
              },
          validationStep:
            'Re-run openaccess-guard compare and verify the #anchor resolves on the target page.',
        });
      }
    }

    // 3. Tracked downloadable asset references.
    if (config.modules.preservation.enabled) {
      const downloadExts = config.modules.preservation.trackDownloads;
      const candAssets = new Set(candEntry.assets);
      for (const asset of baseEntry.assets) {
        if (!isTrackableAsset(asset, downloadExts)) continue;
        if (candAssets.has(asset)) continue;
        findings.push({
          id: makeFindingId(`asset-removed:${candRoute}:${asset}`),
          ruleId: 'preservation/asset-removed',
          category: 'preservation',
          severity: 'high',
          state: 'new',
          route: candRoute,
          location: { file: candEntry.sourceFile, selector: null, line: null },
          summary: `Tracked downloadable asset reference ${asset} was removed.`,
          affectedUsers: [
            'Users downloading reference documents, forms, or datasets',
          ],
          evidence: { removedAsset: asset },
          suggestion: {
            confidence: 'manual',
            score: null,
            candidateRoute: null,
            candidateAnchor: null,
            action: 'Restore the download link or redirect the old asset path to its replacement.',
            snippetFormat: null,
            snippet: null,
          },
          validationStep: 'Re-run openaccess-guard compare after restoring or updating the asset link.',
        });
      }
    }

    // 4. Accessibility multiset fingerprint diff (prevents CSS-wrapper diff noise).
    if (config.modules.accessibility.tier1Static) {
      const allFingerprints = new Set([
        ...Object.keys(baseEntry.a11yFingerprints),
        ...Object.keys(candEntry.a11yFingerprints),
      ]);

      for (const fp of allFingerprints) {
        const baseCount = baseEntry.a11yFingerprints[fp] ?? 0;
        const candCount = candEntry.a11yFingerprints[fp] ?? 0;
        const meta = describeFingerprint(fp);

        const isDuplicateId = meta.ruleId === 'a11y/duplicate-id';
        const severity: Severity = isDuplicateId ? 'medium' : 'high';
        const ruleSummary = isDuplicateId
          ? `Duplicate element id "${meta.target}" introduced on this page.`
          : `Image missing alt attribute (${meta.target}).`;
        const affectedUsers = isDuplicateId
          ? ['Screen reader users relying on ARIA references', 'Visitors using deep-link anchors']
          : ['Screen reader users who rely on image descriptions', 'Users on low-bandwidth connections'];
        const fixAction = isDuplicateId
          ? `Rename duplicate id="${meta.target}" so every id on the page is unique.`
          : 'Add a meaningful alt description, or alt="" only if the image is purely decorative and not inside a link/button.';
        const snippet = isDuplicateId
          ? null
          : `<img src="${meta.target}" alt="Describe what this image conveys">`;

        if (candCount > baseCount) {
          const added = candCount - baseCount;
          if (baseCount > 0) {
            legacyIgnoredCount += baseCount;
          }
          findings.push({
            id: makeFindingId(`a11y-new:${candRoute}:${fp}`),
            ruleId: meta.ruleId,
            category: 'accessibility',
            severity,
            state: 'new',
            route: candRoute,
            location: {
              file: candEntry.sourceFile,
              selector: `${meta.landmark} ${meta.tag}`,
              line: null,
            },
            summary: added > 1 ? `${ruleSummary} (${added} added)` : ruleSummary,
            affectedUsers,
            evidence: {
              fingerprint: fp,
              baselineCount: baseCount,
              candidateCount: candCount,
              addedCount: added,
            },
            suggestion: {
              confidence: 'manual',
              score: null,
              candidateRoute: candRoute,
              candidateAnchor: null,
              action: fixAction,
              snippetFormat: snippet ? 'html' : null,
              snippet,
            },
            validationStep:
              'Re-run openaccess-guard compare and review the change with a screen reader.',
          });
        } else if (candCount < baseCount) {
          if (candCount > 0) {
            legacyIgnoredCount += candCount;
          }
          findings.push({
            id: makeFindingId(`a11y-resolved:${candRoute}:${fp}`),
            ruleId: meta.ruleId,
            category: 'accessibility',
            severity,
            state: 'resolved',
            route: candRoute,
            location: {
              file: candEntry.sourceFile,
              selector: `${meta.landmark} ${meta.tag}`,
              line: null,
            },
            summary: isDuplicateId
              ? `Resolved duplicate id "${meta.target}".`
              : `Resolved missing alt text on ${meta.target}.`,
            affectedUsers,
            evidence: {
              fingerprint: fp,
              baselineCount: baseCount,
              candidateCount: candCount,
              resolvedCount: baseCount - candCount,
            },
            suggestion: {
              confidence: 'manual',
              score: null,
              candidateRoute: candRoute,
              candidateAnchor: null,
              action: 'No further action needed.',
              snippetFormat: null,
              snippet: null,
            },
            validationStep: 'Confirm alt text accurately describes the image during review.',
          });
        } else if (baseCount > 0) {
          legacyIgnoredCount += baseCount;
          if (config.policy.mode === 'strict') {
            findings.push({
              id: makeFindingId(`a11y-legacy:${candRoute}:${fp}`),
              ruleId: meta.ruleId,
              category: 'accessibility',
              severity,
              state: 'legacy',
              route: candRoute,
              location: {
                file: candEntry.sourceFile,
                selector: `${meta.landmark} ${meta.tag}`,
                line: null,
              },
              summary: ruleSummary,
              affectedUsers,
              evidence: {
                fingerprint: fp,
                baselineCount: baseCount,
                candidateCount: candCount,
              },
              suggestion: {
                confidence: 'manual',
                score: null,
                candidateRoute: candRoute,
                candidateAnchor: null,
                action: fixAction,
                snippetFormat: snippet ? 'html' : null,
                snippet,
              },
              validationStep:
                'Re-run openaccess-guard compare and review the change with a screen reader.',
            });
          }
        }
      }
    }
  }

  // 5. Check brand-new candidate routes for newly introduced Tier 1 accessibility barriers.
  if (config.modules.accessibility.tier1Static) {
    for (const [key, [candRoute, candEntry]] of candidateMap.entries()) {
      if (baselineMap.has(key)) continue;

      for (const [fp, count] of Object.entries(candEntry.a11yFingerprints)) {
        if (count <= 0) continue;
        const meta = describeFingerprint(fp);
        const isDuplicateId = meta.ruleId === 'a11y/duplicate-id';
        const severity: Severity = isDuplicateId ? 'medium' : 'high';
        findings.push({
          id: makeFindingId(`a11y-new-page:${candRoute}:${fp}`),
          ruleId: meta.ruleId,
          category: 'accessibility',
          severity,
          state: 'new',
          route: candRoute,
          location: {
            file: candEntry.sourceFile,
            selector: `${meta.landmark} ${meta.tag}`,
            line: null,
          },
          summary: isDuplicateId
            ? `Duplicate element id "${meta.target}" on new page.`
            : `Image missing alt attribute on new page (${meta.target}).`,
          affectedUsers: isDuplicateId
            ? ['Screen reader users relying on ARIA references']
            : ['Screen reader users who rely on image descriptions'],
          evidence: {
            fingerprint: fp,
            baselineCount: 0,
            candidateCount: count,
            addedCount: count,
          },
          suggestion: {
            confidence: 'manual',
            score: null,
            candidateRoute: candRoute,
            candidateAnchor: null,
            action: isDuplicateId
              ? `Rename duplicate id="${meta.target}" so every id is unique.`
              : 'Add meaningful alt text, or alt="" only for decorative non-interactive images.',
            snippetFormat: isDuplicateId ? null : 'html',
            snippet: isDuplicateId
              ? null
              : `<img src="${meta.target}" alt="Describe what this image conveys">`,
          },
          validationStep:
            'Re-run openaccess-guard compare and verify with a screen reader.',
        });
      }
    }
  }

  findings.sort((a, b) => {
    const stateOrder = { new: 0, legacy: 1, resolved: 2 } as const;
    if (stateOrder[a.state] !== stateOrder[b.state]) {
      return stateOrder[a.state] - stateOrder[b.state];
    }
    if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) {
      return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    }
    if (a.ruleId !== b.ruleId) return a.ruleId.localeCompare(b.ruleId, 'en');
    return a.route.localeCompare(b.route, 'en');
  });

  const bySeverity: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  const byCategory: Record<Category, number> = {
    preservation: 0,
    accessibility: 0,
    documentation: 0,
    discoverability: 0,
  };
  const byRule: Record<string, number> = {};

  let totalNew = 0;
  let blockingCount = 0;
  let warningCount = 0;
  let resolvedCount = 0;

  for (const finding of findings) {
    if (finding.state === 'resolved') {
      resolvedCount += 1;
      continue;
    }

    if (finding.state === 'new') {
      totalNew += 1;
      bySeverity[finding.severity] += 1;
      byCategory[finding.category] += 1;
      byRule[finding.ruleId] = (byRule[finding.ruleId] ?? 0) + 1;

      if (failOn.has(finding.severity)) {
        blockingCount += 1;
      } else {
        warningCount += 1;
      }
    }
  }

  const exitCode: 0 | 1 = blockingCount > 0 ? 1 : 0;
  const summary: CompareSummary = {
    baselineRoutes: baselineMap.size,
    baselineAnchors: countTotalAnchors([...baselineMap.values()]),
    candidateRoutes: candidateMap.size,
    candidateAnchors: countTotalAnchors([...candidateMap.values()]),
    totalNew,
    blockingCount,
    warningCount,
    resolvedCount,
    legacyIgnoredCount,
    retiredCount,
    bySeverity,
    byRule,
    byCategory,
    exitCode,
    passed: exitCode === 0,
  };

  return {
    toolVersion: TOOL_VERSION,
    generatedAt,
    baselineLabel: options.baselineLabel ?? 'baseline',
    candidateLabel: options.candidateLabel ?? 'candidate',
    site: { ...config.site },
    policy: { ...config.policy },
    findings,
    summary,
  };
}
