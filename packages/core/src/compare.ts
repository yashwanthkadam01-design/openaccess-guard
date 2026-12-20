import { diceSimilarity, findBestAnchorReplacement, findBestReplacement } from './matcher.js';
import {
  DEFAULT_CONFIG,
  TOOL_VERSION,
  type Category,
  type CompareResult,
  type CompareSummary,
  type Config,
  type Finding,
  type Manifest,
  type ResourceEntry,
  type RouteEntry,
  type Severity,
} from './schema.js';
import { isIgnoredRoute, toComparisonKey } from './url.js';

export interface CompareOptions {
  baselineLabel?: string;
  candidateLabel?: string;
  config?: Config;
  generatedAt?: string;
  /** Disable physical resource existence check only when comparing pure HTML snippets without files. */
  checkPhysicalResources?: boolean;
}

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const STATE_RANK: Record<Finding['state'], number> = {
  new: 0,
  'persisting-missing': 1,
  legacy: 2,
  resolved: 3,
};

function makeFindingId(seed: string): string {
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
    total += entry.currentAnchors.length;
  }
  return total;
}

function findResourceMoveMatch(
  removedPath: string,
  removedRes: ResourceEntry,
  addedResources: ReadonlyArray<readonly [string, ResourceEntry]>,
): {
  candidateRoute: string;
  score: number;
  confidence: 'high' | 'medium';
  matchReason: 'exact-content-hash' | 'fuzzy-similarity';
} | null {
  // Case D1: Exact SHA-256 content match (100% confidence redirect).
  for (const [candPath, candRes] of addedResources) {
    if (candRes.contentHash === removedRes.contentHash && candRes.sizeBytes > 0) {
      return {
        candidateRoute: candPath,
        score: 1,
        confidence: 'high',
        matchReason: 'exact-content-hash',
      };
    }
  }

  // Case D2: Filename / path similarity fallback.
  let best: { candidateRoute: string; score: number } | null = null;
  for (const [candPath] of addedResources) {
    const score = diceSimilarity(removedPath, candPath);
    if (score >= 0.65 && (!best || score > best.score)) {
      best = { candidateRoute: candPath, score: Math.round(score * 100) / 100 };
    }
  }
  if (!best) return null;
  return {
    candidateRoute: best.candidateRoute,
    score: best.score,
    confidence: best.score >= 0.82 ? 'high' : 'medium',
    matchReason: 'fuzzy-similarity',
  };
}

/**
 * Compares a historical Manifest v3 (or migrated v2) against a candidate build Manifest.
 * Handles persistent historical anchors, physical resource existence, route collisions,
 * scoped retirements, broken links to retired targets, and multiset a11y fingerprinting.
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
  const checkPhysicalResources = options.checkPhysicalResources ?? true;
  const generatedAt = options.generatedAt ?? new Date().toISOString();

  const baselineMap = new Map<string, [string, RouteEntry]>();
  const candidateMap = new Map<string, [string, RouteEntry]>();

  const activeRetirements = new Map<string, NonNullable<Manifest['retirements'][string]>>();
  for (const [key, rec] of Object.entries(baseline.retirements)) {
    if (rec.active) activeRetirements.set(key, rec);
  }
  for (const [key, rec] of Object.entries(candidate.retirements)) {
    if (rec.active) activeRetirements.set(key, rec);
  }

  const retiredRouteKeys = new Set<string>();
  const retiredGoneRoutes = new Map<string, string>();
  for (const [key, rec] of activeRetirements.entries()) {
    if (rec.kind === 'route') {
      const compKey = toComparisonKey(key, trailingSlash);
      retiredRouteKeys.add(compKey);
      if (rec.status === 'gone') {
        retiredGoneRoutes.set(compKey, key);
      }
    }
  }

  for (const [route, entry] of Object.entries(baseline.routes)) {
    if (isIgnoredRoute(route, ignorePatterns)) continue;
    baselineMap.set(toComparisonKey(route, trailingSlash), [route, entry]);
  }

  for (const [route, entry] of Object.entries(candidate.routes)) {
    if (isIgnoredRoute(route, ignorePatterns)) continue;
    candidateMap.set(toComparisonKey(route, trailingSlash), [route, entry]);
  }

  const replacementCandidates: Array<[string, RouteEntry]> = [];
  for (const [key, [candRoute, candEntry]] of candidateMap.entries()) {
    const prev = baselineMap.get(key);
    if (!prev || prev[1].status !== 'active' || prev[1].contentHash !== candEntry.contentHash) {
      replacementCandidates.push([candRoute, candEntry]);
    }
  }

  const addedResources: Array<[string, ResourceEntry]> = [];
  for (const [resPath, resEntry] of Object.entries(candidate.resources)) {
    if (!baseline.resources[resPath] && resEntry.status === 'active') {
      addedResources.push([resPath, resEntry]);
    }
  }

  const findings: Finding[] = [];
  let legacyIgnoredCount = 0;
  let retiredCount = 0;
  const brokenRefKeys = new Set<string>();

  // 0. Route collisions (exact & cross-platform case-insensitive).
  for (const collision of candidate.collisions) {
    findings.push({
      id: makeFindingId(`collision:${collision.kind}:${collision.route}`),
      ruleId: 'preservation/route-collision',
      category: 'preservation',
      severity: 'high',
      state: 'new',
      route: collision.route,
      location: {
        file: collision.sourceFiles.join(', '),
        selector: null,
        line: null,
      },
      summary:
        collision.kind === 'exact'
          ? `Multiple source files normalize to the same route "${collision.route}": ${collision.sourceFiles.join(', ')}.`
          : `Case-insensitive route collision for "${collision.route}": ${collision.sourceFiles.join(', ')} may conflict on macOS/Windows.`,
      affectedUsers: [
        'Visitors routed to the wrong page depending on build order or host OS',
      ],
      evidence: {
        collisionKind: collision.kind,
        sourceFiles: collision.sourceFiles,
      },
      suggestion: {
        confidence: 'manual',
        score: null,
        matchReason: 'manual',
        candidateRoute: null,
        candidateAnchor: null,
        action: 'Rename or remove duplicate source files so every page maps to a unique canonical route.',
        snippetFormat: null,
        snippet: null,
      },
      validationStep: 'Re-run openaccess-guard compare after resolving the conflicting files.',
    });
  }

  // 1. Check baseline routes against candidate.
  for (const [key, [baseRoute, baseEntry]] of baselineMap.entries()) {
    const candPair = candidateMap.get(key);

    if (retiredRouteKeys.has(key) || baseEntry.status === 'retired') {
      retiredCount += 1;
      continue;
    }

    if (!candPair) {
      if (!config.modules.preservation.enabled) continue;

      const match = findBestReplacement(
        baseRoute,
        {
          ...baseEntry,
          status: baseEntry.status,
        },
        replacementCandidates,
        config.modules.preservation.fuzzyMatchThreshold,
      );

      const isPersistingMissing = baseEntry.status === 'missing';
      findings.push({
        id: makeFindingId(`page-removed:${baseRoute}`),
        ruleId: 'preservation/page-removed',
        category: 'preservation',
        severity: 'critical',
        state: isPersistingMissing ? 'persisting-missing' : 'new',
        route: baseRoute,
        location: {
          file: baseEntry.sourceFile,
          selector: null,
          line: null,
        },
        summary: isPersistingMissing
          ? 'Previously missing page is still unavailable without a redirect.'
          : 'Previously published page was removed without a redirect.',
        affectedUsers: [
          'External visitors following bookmarks or search results',
          'Readers referencing saved documentation links',
        ],
        evidence: {
          firstSeen: baseEntry.firstSeen,
          lastSeen: baseEntry.lastSeen,
          missingSince: baseEntry.missingSince ?? generatedAt,
          previousStatus: baseEntry.status,
          anchorsAtRisk: Object.keys(baseEntry.historicalAnchors),
        },
        suggestion: match
          ? {
              confidence: match.confidence,
              score: match.score,
              matchReason: 'fuzzy-similarity',
              candidateRoute: match.candidateRoute,
              candidateAnchor: null,
              action: `Add a 301 redirect to ${match.candidateRoute}, or explicitly retire this route.`,
              snippetFormat: 'netlify-redirects',
              snippet: buildRedirectSnippet(baseRoute, match.candidateRoute),
            }
          : {
              confidence: 'manual',
              score: null,
              matchReason: 'manual',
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

    if (baseEntry.status === 'missing' && candEntry.status === 'active') {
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
          matchReason: 'manual',
          candidateRoute: candRoute,
          candidateAnchor: null,
          action: 'No further action needed.',
          snippetFormat: null,
          snippet: null,
        },
        validationStep: 'Update the baseline manifest after merging.',
      });
    }

    // 2. Persistent historical anchor preservation (never forgotten across V1 -> V2 -> V3!).
    if (config.modules.preservation.enabled && config.modules.preservation.trackAnchors) {
      const candAnchorSet = new Set(candEntry.currentAnchors);
      const seenAnchors = new Set<string>();

      for (const [anchor, histRecord] of Object.entries(baseEntry.historicalAnchors)) {
        if (seenAnchors.has(anchor)) continue;
        seenAnchors.add(anchor);

        const anchorRet = activeRetirements.get(`${baseRoute}#${anchor}`);
        if (histRecord.status === 'retired' || anchorRet) {
          retiredCount += 1;
          continue;
        }

        if (candAnchorSet.has(anchor)) {
          if (histRecord.status === 'missing') {
            findings.push({
              id: makeFindingId(`anchor-restored:${candRoute}#${anchor}`),
              ruleId: 'preservation/anchor-removed',
              category: 'preservation',
              severity: 'medium',
              state: 'resolved',
              route: candRoute,
              location: { file: candEntry.sourceFile, selector: `#${anchor}`, line: null },
              summary: `Previously missing anchor #${anchor} is restored.`,
              affectedUsers: ['Visitors following deep links'],
              evidence: { firstSeen: histRecord.firstSeen, missingSince: histRecord.missingSince },
              suggestion: {
                confidence: 'manual',
                score: null,
                matchReason: 'manual',
                candidateRoute: candRoute,
                candidateAnchor: anchor,
                action: 'No further action needed.',
                snippetFormat: null,
                snippet: null,
              },
              validationStep: 'Update baseline manifest after merging.',
            });
          }
          continue;
        }

        const anchorMatch = findBestAnchorReplacement(anchor, candEntry.currentAnchors);
        const isPersisting = histRecord.status === 'missing';

        findings.push({
          id: makeFindingId(`anchor-removed:${candRoute}#${anchor}`),
          ruleId: 'preservation/anchor-removed',
          category: 'preservation',
          severity: 'medium',
          state: isPersisting ? 'persisting-missing' : 'new',
          route: candRoute,
          location: {
            file: candEntry.sourceFile,
            selector: `#${anchor}`,
            line: null,
          },
          summary: isPersisting
            ? `Historical anchor #${anchor} remains missing (last seen ${histRecord.lastSeen.slice(0, 10)}).`
            : `Section anchor #${anchor} was removed or renamed.`,
          affectedUsers: [
            'Visitors following deep links to this specific section',
            'External tutorials and documentation bookmarks',
          ],
          evidence: {
            removedAnchor: anchor,
            firstSeen: histRecord.firstSeen,
            lastSeen: histRecord.lastSeen,
            missingSince: histRecord.missingSince ?? generatedAt,
            availableAnchors: candEntry.currentAnchors,
          },
          suggestion: anchorMatch
            ? {
                confidence: anchorMatch.confidence,
                score: anchorMatch.score,
                matchReason: 'fuzzy-similarity',
                candidateRoute: candRoute,
                candidateAnchor: anchorMatch.candidateAnchor,
                action: `Preserve #${anchor} as a legacy alias before #${anchorMatch.candidateAnchor}.`,
                snippetFormat: 'html',
                snippet: `<span id="${anchor}"></span>`,
              }
            : {
                confidence: 'manual',
                score: null,
                matchReason: 'manual',
                candidateRoute: candRoute,
                candidateAnchor: null,
                action: `Restore id="${anchor}" on the corresponding section heading, or retire ${candRoute}#${anchor}.`,
                snippetFormat: 'html',
                snippet: `<span id="${anchor}"></span>`,
              },
          validationStep:
            'Re-run openaccess-guard compare and verify the #anchor resolves on the target page.',
        });
      }
    }

    // 3. Reference removed while physical file preserved (Case C — LOW, non-blocking).
    if (config.modules.preservation.enabled && checkPhysicalResources) {
      const candAssets = new Set(candEntry.referencedAssets);
      for (const asset of baseEntry.referencedAssets) {
        if (candAssets.has(asset)) continue;
        if (activeRetirements.has(asset)) continue;
        const stillOnDisk = candidate.resources[asset];
        if (stillOnDisk && stillOnDisk.status === 'active') {
          findings.push({
            id: makeFindingId(`asset-ref-removed:${candRoute}:${asset}`),
            ruleId: 'preservation/resource-reference-removed',
            category: 'preservation',
            severity: 'low',
            state: 'new',
            route: candRoute,
            location: { file: candEntry.sourceFile, selector: null, line: null },
            summary: `HTML reference to ${asset} was removed, though the file still exists on disk.`,
            affectedUsers: ['Readers navigating from this page to the linked resource'],
            evidence: { asset, sizeBytes: stillOnDisk.sizeBytes },
            suggestion: {
              confidence: 'manual',
              score: null,
              matchReason: 'manual',
              candidateRoute: null,
              candidateAnchor: null,
              action: 'Confirm whether this resource should remain reachable or be unlinked intentionally.',
              snippetFormat: null,
              snippet: null,
            },
            validationStep: 'Review page navigation if users still need a link to this file.',
          });
        }
      }
    }

    // 4. Accessibility multiset fingerprint diff.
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
          if (baseCount > 0) legacyIgnoredCount += baseCount;
          findings.push({
            id: makeFindingId(`a11y-new:${candRoute}:${fp}`),
            ruleId: meta.ruleId,
            category: 'accessibility',
            severity,
            state: 'new',
            route: candRoute,
            location: { file: candEntry.sourceFile, selector: `${meta.landmark} ${meta.tag}`, line: null },
            summary: added > 1 ? `${ruleSummary} (${added} added)` : ruleSummary,
            affectedUsers,
            evidence: { fingerprint: fp, baselineCount: baseCount, candidateCount: candCount, addedCount: added },
            suggestion: {
              confidence: 'manual',
              score: null,
              matchReason: 'manual',
              candidateRoute: candRoute,
              candidateAnchor: null,
              action: fixAction,
              snippetFormat: snippet ? 'html' : null,
              snippet,
            },
            validationStep: 'Re-run openaccess-guard compare and review the change with a screen reader.',
          });
        } else if (candCount < baseCount) {
          if (candCount > 0) legacyIgnoredCount += candCount;
          findings.push({
            id: makeFindingId(`a11y-resolved:${candRoute}:${fp}`),
            ruleId: meta.ruleId,
            category: 'accessibility',
            severity,
            state: 'resolved',
            route: candRoute,
            location: { file: candEntry.sourceFile, selector: `${meta.landmark} ${meta.tag}`, line: null },
            summary: isDuplicateId
              ? `Resolved duplicate id "${meta.target}".`
              : `Resolved missing alt text on ${meta.target}.`,
            affectedUsers,
            evidence: { fingerprint: fp, baselineCount: baseCount, candidateCount: candCount, resolvedCount: baseCount - candCount },
            suggestion: {
              confidence: 'manual',
              score: null,
              matchReason: 'manual',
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
              location: { file: candEntry.sourceFile, selector: `${meta.landmark} ${meta.tag}`, line: null },
              summary: ruleSummary,
              affectedUsers,
              evidence: { fingerprint: fp, baselineCount: baseCount, candidateCount: candCount },
              suggestion: {
                confidence: 'manual',
                score: null,
                matchReason: 'manual',
                candidateRoute: candRoute,
                candidateAnchor: null,
                action: fixAction,
                snippetFormat: snippet ? 'html' : null,
                snippet,
              },
              validationStep: 'Re-run openaccess-guard compare and review the change with a screen reader.',
            });
          }
        }
      }
    }
  }

  // 5. Physical resource removal (Case B) + exact SHA-256 move matching (Case D).
  if (config.modules.preservation.enabled && checkPhysicalResources) {
    for (const [resPath, baseRes] of Object.entries(baseline.resources)) {
      const ret = activeRetirements.get(resPath);
      if (baseRes.status === 'retired' || ret) {
        retiredCount += 1;
        continue;
      }

      const candRes = candidate.resources[resPath];
      if (!candRes) {
        const moveMatch = findResourceMoveMatch(resPath, baseRes, addedResources);
        const isPersisting = baseRes.status === 'missing';
        findings.push({
          id: makeFindingId(`resource-removed:${resPath}`),
          ruleId: 'preservation/resource-removed',
          category: 'preservation',
          severity: 'critical',
          state: isPersisting ? 'persisting-missing' : 'new',
          route: resPath,
          location: { file: baseRes.sourceFile, selector: null, line: null },
          summary: isPersisting
            ? `Historical physical file ${resPath} remains missing from the build.`
            : `Physical file ${resPath} was deleted from the build output.`,
          affectedUsers: ['Users following direct links or bookmarks to this file'],
          evidence: {
            sourceFile: baseRes.sourceFile,
            sizeBytes: baseRes.sizeBytes,
            contentHash: baseRes.contentHash,
            firstSeen: baseRes.firstSeen,
            lastSeen: baseRes.lastSeen,
          },
          suggestion: moveMatch
            ? {
                confidence: moveMatch.confidence,
                score: moveMatch.score,
                matchReason: moveMatch.matchReason,
                candidateRoute: moveMatch.candidateRoute,
                candidateAnchor: null,
                action:
                  moveMatch.matchReason === 'exact-content-hash'
                    ? `Exact file moved to ${moveMatch.candidateRoute} (SHA-256 match). Add a 301 redirect.`
                    : `Add a 301 redirect to ${moveMatch.candidateRoute}, or restore the file.`,
                snippetFormat: 'netlify-redirects',
                snippet: `${resPath}  ${moveMatch.candidateRoute}  301`,
              }
            : {
                confidence: 'manual',
                score: null,
                matchReason: 'manual',
                candidateRoute: null,
                candidateAnchor: null,
                action: 'Restore the file, redirect to its replacement, or retire it explicitly.',
                snippetFormat: 'cli',
                snippet: `openaccess-guard retire ${resPath} --manifest .openaccess-guard/manifest.json --reason "Describe why"`,
              },
          validationStep: 'Re-run openaccess-guard compare after restoring or redirecting the file.',
        });
      }
    }
  }

  // 6. Candidate-side physical link integrity (Case A broken link, Case E empty file, traversal, retired target links).
  for (const [, [candRoute, candEntry]] of candidateMap.entries()) {
    // Reject path-traversal href/src attempts safely.
    for (const trav of candEntry.traversalReferences) {
      findings.push({
        id: makeFindingId(`traversal:${candRoute}:${trav}`),
        ruleId: 'preservation/resource-link-broken',
        category: 'preservation',
        severity: 'high',
        state: 'new',
        route: candRoute,
        location: { file: candEntry.sourceFile, selector: trav, line: null },
        summary: `Unsafe relative link "${trav}" escapes the build root directory.`,
        affectedUsers: ['Visitors encountering 404 or broken links'],
        evidence: { rawReference: trav },
        suggestion: {
          confidence: 'manual',
          score: null,
          matchReason: 'manual',
          candidateRoute: null,
          candidateAnchor: null,
          action: 'Rewrite this path so it resolves within the published build directory.',
          snippetFormat: null,
          snippet: null,
        },
        validationStep: 'Update the link path and re-run openaccess-guard compare.',
      });
    }

    // Active internal links pointing to a retired `gone` route.
    for (const refRoute of candEntry.referencedRoutes) {
      const refKey = toComparisonKey(refRoute, trailingSlash);
      const retiredTarget = retiredGoneRoutes.get(refKey);
      if (retiredTarget) {
        findings.push({
          id: makeFindingId(`link-to-retired:${candRoute}:${retiredTarget}`),
          ruleId: 'preservation/link-to-retired-target',
          category: 'preservation',
          severity: 'high',
          state: 'new',
          route: candRoute,
          location: { file: candEntry.sourceFile, selector: refRoute, line: null },
          summary: `Active page still links to retired route ${retiredTarget}.`,
          affectedUsers: ['Visitors clicking this navigation or body link'],
          evidence: { targetRoute: retiredTarget },
          suggestion: {
            confidence: 'manual',
            score: null,
            matchReason: 'manual',
            candidateRoute: null,
            candidateAnchor: null,
            action: `Remove or update the link pointing to ${retiredTarget}.`,
            snippetFormat: null,
            snippet: null,
          },
          validationStep: 'Remove the dead link and re-run openaccess-guard compare.',
        });
      }
    }

    if (config.modules.preservation.enabled && checkPhysicalResources) {
      for (const asset of candEntry.referencedAssets) {
        const key = `${candRoute}::${asset}`;
        if (brokenRefKeys.has(key)) continue;
        brokenRefKeys.add(key);

        const candRes = candidate.resources[asset];
        if (!candRes) {
          findings.push({
            id: makeFindingId(`resource-link-broken:${candRoute}:${asset}`),
            ruleId: 'preservation/resource-link-broken',
            category: 'preservation',
            severity: 'critical',
            state: 'new',
            route: candRoute,
            location: { file: candEntry.sourceFile, selector: asset, line: null },
            summary: `Referenced file ${asset} does not exist in the candidate build.`,
            affectedUsers: ['Users attempting to download or view this resource'],
            evidence: { referencedAsset: asset, existsOnDisk: false },
            suggestion: {
              confidence: 'manual',
              score: null,
              matchReason: 'manual',
              candidateRoute: null,
              candidateAnchor: null,
              action: `Restore ${asset} to the build output or update the reference on ${candRoute}.`,
              snippetFormat: null,
              snippet: null,
            },
            validationStep: 'Rebuild the site with the file included and re-run openaccess-guard compare.',
          });
        } else if (candRes.sizeBytes === 0) {
          findings.push({
            id: makeFindingId(`resource-empty:${candRoute}:${asset}`),
            ruleId: 'preservation/resource-empty',
            category: 'preservation',
            severity: 'high',
            state: 'new',
            route: candRoute,
            location: { file: candRes.sourceFile, selector: asset, line: null },
            summary: `Referenced file ${asset} exists on disk but is empty (0 bytes).`,
            affectedUsers: ['Users downloading an empty or corrupted file'],
            evidence: { referencedAsset: asset, sizeBytes: 0 },
            suggestion: {
              confidence: 'manual',
              score: null,
              matchReason: 'manual',
              candidateRoute: null,
              candidateAnchor: null,
              action: `Replace ${asset} with the valid non-empty file.`,
              snippetFormat: null,
              snippet: null,
            },
            validationStep: 'Verify the file opens correctly and re-run openaccess-guard compare.',
          });
        }
      }
    }
  }

  // 7. Brand-new candidate routes: newly introduced Tier 1 accessibility barriers.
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
          location: { file: candEntry.sourceFile, selector: `${meta.landmark} ${meta.tag}`, line: null },
          summary: isDuplicateId
            ? `Duplicate element id "${meta.target}" on new page.`
            : `Image missing alt attribute on new page (${meta.target}).`,
          affectedUsers: isDuplicateId
            ? ['Screen reader users relying on ARIA references']
            : ['Screen reader users who rely on image descriptions'],
          evidence: { fingerprint: fp, baselineCount: 0, candidateCount: count, addedCount: count },
          suggestion: {
            confidence: 'manual',
            score: null,
            matchReason: 'manual',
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
          validationStep: 'Re-run openaccess-guard compare and verify with a screen reader.',
        });
      }
    }
  }

  findings.sort((a, b) => {
    if (STATE_RANK[a.state] !== STATE_RANK[b.state]) {
      return STATE_RANK[a.state] - STATE_RANK[b.state];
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
  let persistingMissingCount = 0;
  let resolvedCount = 0;

  for (const finding of findings) {
    if (finding.state === 'resolved') {
      resolvedCount += 1;
      continue;
    }

    if (finding.state === 'persisting-missing') {
      persistingMissingCount += 1;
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
    baselineResources: Object.keys(baseline.resources).length,
    candidateRoutes: candidateMap.size,
    candidateAnchors: countTotalAnchors([...candidateMap.values()]),
    candidateResources: Object.keys(candidate.resources).length,
    totalNew,
    blockingCount,
    warningCount,
    persistingMissingCount,
    resolvedCount,
    legacyIgnoredCount,
    retiredCount,
    collisionCount: candidate.collisions.length,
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
