import { OperationalError } from './errors.js';
import { diceSimilarity } from './matcher.js';
import {
  LegacyManifestV2Schema,
  ManifestSchema,
  SCHEMA_VERSION,
  TOOL_VERSION,
  type HistoricalAnchorRecord,
  type HistoricalRedirect,
  type Manifest,
  type ManifestSite,
  type ResourceEntry,
  type RetirementEntry,
  type RouteCollision,
  type RouteEntry,
} from './schema.js';
import { canonicalizeRouteString, normalizeResourcePath } from './url.js';

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  const sorted: Record<string, T> = {};
  for (const key of Object.keys(record).sort(compareCodeUnits)) {
    const value = record[key];
    if (value !== undefined) {
      sorted[key] = value;
    }
  }
  return sorted;
}

function sortStringsUnique(items: readonly string[]): string[] {
  return [...new Set(items)].sort(compareCodeUnits);
}

function sortCollisions(collisions: readonly RouteCollision[]): RouteCollision[] {
  return [...collisions]
    .map((collision) => ({
      ...collision,
      sourceFiles: sortStringsUnique(collision.sourceFiles),
    }))
    .sort((a, b) => {
      const routeCmp = compareCodeUnits(a.route, b.route);
      if (routeCmp !== 0) return routeCmp;
      return compareCodeUnits(a.kind, b.kind);
    });
}

export function sortManifest(manifest: Manifest): Manifest {
  const routes: Record<string, RouteEntry> = {};
  for (const key of Object.keys(manifest.routes).sort(compareCodeUnits)) {
    const entry = manifest.routes[key];
    if (!entry) continue;
    routes[key] = {
      ...entry,
      currentAnchors: sortStringsUnique(entry.currentAnchors),
      historicalAnchors: sortRecord(entry.historicalAnchors),
      referencedAssets: sortStringsUnique(entry.referencedAssets),
      referencedRoutes: sortStringsUnique(entry.referencedRoutes),
      traversalReferences: sortStringsUnique(entry.traversalReferences),
      a11yFingerprints: sortRecord(entry.a11yFingerprints),
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: manifest.generatedAt,
    toolVersion: manifest.toolVersion,
    site: { ...manifest.site },
    routes,
    resources: sortRecord<ResourceEntry>(manifest.resources),
    collisions: sortCollisions(manifest.collisions),
    historicalRedirects: sortRecord<HistoricalRedirect>(manifest.historicalRedirects),
    retirements: sortRecord<RetirementEntry>(manifest.retirements),
  };
}

/**
 * Validates a raw JSON manifest (v3) or automatically migrates a v2 manifest to v3.
 */
export function parseOrMigrateManifest(rawJson: unknown, sourceLabel = 'manifest.json'): Manifest {
  const v3Result = ManifestSchema.safeParse(rawJson);
  if (v3Result.success) {
    return sortManifest(v3Result.data);
  }

  const v2Result = LegacyManifestV2Schema.safeParse(rawJson);
  if (v2Result.success) {
    const v2 = v2Result.data;
    const routes: Record<string, RouteEntry> = {};
    const retirements: Record<string, RetirementEntry> = {};

    for (const [route, ret] of Object.entries(v2.retirements)) {
      retirements[route] = {
        target: route,
        kind: 'route',
        status: ret.status,
        reason: ret.reason,
        retiredAt: ret.approvedAt,
        ...(ret.approvedBy ? { approvedBy: ret.approvedBy } : {}),
        ...(ret.replacementRoute ? { replacedBy: ret.replacementRoute } : {}),
        active: true,
        history: [
          {
            action: 'retired',
            at: ret.approvedAt,
            reason: ret.reason,
            ...(ret.approvedBy ? { by: ret.approvedBy } : {}),
          },
        ],
      };
    }

    for (const [route, entry] of Object.entries(v2.routes)) {
      const status =
        entry.status === 'retired' || retirements[route]?.active
          ? 'retired'
          : entry.status === 'removed'
            ? 'missing'
            : 'active';

      const historicalAnchors: Record<string, HistoricalAnchorRecord> = {};
      for (const anchor of entry.anchors) {
        historicalAnchors[anchor] = {
          firstSeen: entry.firstSeen,
          lastSeen: entry.lastSeen,
          status: status === 'retired' ? 'retired' : status === 'missing' ? 'missing' : 'active',
          ...(status === 'missing' ? { missingSince: v2.generatedAt } : {}),
        };
      }

      routes[route] = {
        firstSeen: entry.firstSeen,
        lastSeen: entry.lastSeen,
        status,
        ...(status === 'missing' ? { missingSince: v2.generatedAt } : {}),
        sourceFile: entry.sourceFile,
        contentHash: entry.contentHash,
        simHash: entry.simHash,
        title: entry.title,
        h1: entry.h1,
        lang: entry.lang,
        canonical: entry.canonical,
        robotsNoIndex: entry.robotsNoIndex,
        currentAnchors: entry.anchors,
        historicalAnchors,
        referencedAssets: entry.assets,
        referencedRoutes: [],
        traversalReferences: [],
        a11yFingerprints: entry.a11yFingerprints,
      };
    }

    return sortManifest({
      schemaVersion: SCHEMA_VERSION,
      generatedAt: v2.generatedAt,
      toolVersion: v2.toolVersion,
      site: v2.site,
      routes,
      resources: {},
      collisions: [],
      historicalRedirects: v2.historicalRedirects,
      retirements,
    });
  }

  const firstIssue = v3Result.error.issues[0];
  const issueDetail = firstIssue
    ? `${firstIssue.path.join('.') || 'root'}: ${firstIssue.message}`
    : 'Schema validation failed.';
  throw new OperationalError({
    code: 'INVALID_MANIFEST',
    whatFailed: `Manifest does not match schemaVersion 3 (or migratable v2): ${issueDetail}.`,
    where: sourceLabel,
    nextStep: 'Regenerate the manifest with `openaccess-guard snapshot <dir> --out <manifest>`.',
  });
}

export function createEmptyManifest(
  site: ManifestSite = { basePath: '/', trailingSlash: 'preserve' },
  generatedAt = new Date().toISOString(),
): Manifest {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    toolVersion: TOOL_VERSION,
    site: { ...site },
    routes: {},
    resources: {},
    collisions: [],
    historicalRedirects: {},
    retirements: {},
  };
}

export function buildManifestFromRoutes(
  routes: Record<string, RouteEntry>,
  site: ManifestSite = { basePath: '/', trailingSlash: 'preserve' },
  generatedAt = new Date().toISOString(),
  resources: Record<string, ResourceEntry> = {},
  collisions: RouteCollision[] = [],
): Manifest {
  return sortManifest({
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    toolVersion: TOOL_VERSION,
    site,
    routes,
    resources,
    collisions,
    historicalRedirects: {},
    retirements: {},
  });
}

function isAnchorRetired(
  retirements: Record<string, RetirementEntry>,
  route: string,
  anchor: string,
): RetirementEntry | undefined {
  const rec = retirements[`${route}#${anchor}`];
  return rec?.active ? rec : undefined;
}

function isTargetRetired(
  retirements: Record<string, RetirementEntry>,
  key: string,
): RetirementEntry | undefined {
  const rec = retirements[key];
  return rec?.active ? rec : undefined;
}

/**
 * Merges a new build snapshot into a previous manifest across releases (V1 -> V2 -> V3).
 * - Preserves firstSeen timestamps and lastSeen timestamps.
 * - Keeps removed routes AND removed historical anchors in their persistent ledgers
 *   so `#apply` renamed to `#application` (V2) and `#registration` (V3) never forgets `#apply`.
 * - Tracks physical resource lifecycle identically.
 */
export function mergeManifest(
  previous: Manifest,
  snapshot: Manifest,
  generatedAt = snapshot.generatedAt,
): Manifest {
  const retirements: Record<string, RetirementEntry> = {
    ...previous.retirements,
    ...snapshot.retirements,
  };

  const historicalRedirects: Record<string, HistoricalRedirect> = {
    ...previous.historicalRedirects,
    ...snapshot.historicalRedirects,
  };

  const mergedRoutes: Record<string, RouteEntry> = {};

  for (const [route, prevEntry] of Object.entries(previous.routes)) {
    const nextEntry = snapshot.routes[route];
    const routeRet = isTargetRetired(retirements, route);

    if (nextEntry) {
      const mergedAnchors: Record<string, HistoricalAnchorRecord> = {};
      const nextAnchorSet = new Set(nextEntry.currentAnchors);

      // Carry forward EVERY previously published anchor on this route.
      for (const [anchor, prevAnchor] of Object.entries(prevEntry.historicalAnchors)) {
        const anchorRet = isAnchorRetired(retirements, route, anchor);
        if (anchorRet) {
          mergedAnchors[anchor] = {
            firstSeen: prevAnchor.firstSeen,
            lastSeen: prevAnchor.lastSeen,
            status: 'retired',
            retiredAt: anchorRet.retiredAt,
            retiredReason: anchorRet.reason,
            ...(anchorRet.replacedBy ? { aliasedTo: anchorRet.replacedBy } : {}),
          };
          continue;
        }

        if (nextAnchorSet.has(anchor)) {
          mergedAnchors[anchor] = {
            firstSeen: prevAnchor.firstSeen,
            lastSeen: nextEntry.lastSeen || generatedAt,
            status: 'active',
          };
        } else {
          // Preserve missing anchor with its original lastSeen and first missingSince timestamp!
          mergedAnchors[anchor] = {
            firstSeen: prevAnchor.firstSeen,
            lastSeen: prevAnchor.lastSeen,
            status: 'missing',
            missingSince: prevAnchor.missingSince ?? generatedAt,
          };
        }
      }

      // Add newly introduced anchors from this snapshot.
      for (const anchor of nextEntry.currentAnchors) {
        if (Object.prototype.hasOwnProperty.call(mergedAnchors, anchor)) continue;
        const anchorRet = isAnchorRetired(retirements, route, anchor);
        mergedAnchors[anchor] = anchorRet
          ? {
              firstSeen: nextEntry.firstSeen || generatedAt,
              lastSeen: nextEntry.lastSeen || generatedAt,
              status: 'retired',
              retiredAt: anchorRet.retiredAt,
              retiredReason: anchorRet.reason,
              ...(anchorRet.replacedBy ? { aliasedTo: anchorRet.replacedBy } : {}),
            }
          : {
              firstSeen: nextEntry.firstSeen || generatedAt,
              lastSeen: nextEntry.lastSeen || generatedAt,
              status: 'active',
            };
      }

      mergedRoutes[route] = {
        ...nextEntry,
        firstSeen: prevEntry.firstSeen,
        lastSeen: nextEntry.lastSeen || generatedAt,
        status: routeRet ? 'retired' : 'active',
        historicalAnchors: mergedAnchors,
      };
    } else {
      // Route absent from snapshot: keep route + all its historical anchors intact.
      const carriedAnchors: Record<string, HistoricalAnchorRecord> = {};
      for (const [anchor, prevAnchor] of Object.entries(prevEntry.historicalAnchors)) {
        const anchorRet = isAnchorRetired(retirements, route, anchor);
        carriedAnchors[anchor] = anchorRet
          ? {
              ...prevAnchor,
              status: 'retired',
              retiredAt: anchorRet.retiredAt,
              retiredReason: anchorRet.reason,
            }
          : routeRet
            ? {
                ...prevAnchor,
                status: 'retired',
                retiredAt: routeRet.retiredAt,
                retiredReason: routeRet.reason,
              }
            : {
                ...prevAnchor,
                status: prevAnchor.status === 'retired' ? 'retired' : 'missing',
                ...(prevAnchor.status === 'retired'
                  ? {}
                  : { missingSince: prevAnchor.missingSince ?? generatedAt }),
              };
      }

      mergedRoutes[route] = {
        ...prevEntry,
        status: routeRet ? 'retired' : 'missing',
        ...(routeRet ? {} : { missingSince: prevEntry.missingSince ?? generatedAt }),
        historicalAnchors: carriedAnchors,
      };
    }
  }

  for (const [route, nextEntry] of Object.entries(snapshot.routes)) {
    if (Object.prototype.hasOwnProperty.call(mergedRoutes, route)) continue;
    const routeRet = isTargetRetired(retirements, route);
    mergedRoutes[route] = {
      ...nextEntry,
      status: routeRet ? 'retired' : 'active',
    };
  }

  // Merge physical resources ledger across releases.
  const mergedResources: Record<string, ResourceEntry> = {};
  for (const [resPath, prevRes] of Object.entries(previous.resources)) {
    const nextRes = snapshot.resources[resPath];
    const resRet = isTargetRetired(retirements, resPath);
    if (nextRes) {
      mergedResources[resPath] = {
        ...nextRes,
        firstSeen: prevRes.firstSeen,
        lastSeen: nextRes.lastSeen || generatedAt,
        status: resRet ? 'retired' : 'active',
      };
    } else {
      mergedResources[resPath] = {
        ...prevRes,
        status: resRet ? 'retired' : 'missing',
        ...(resRet
          ? { retiredAt: resRet.retiredAt, retiredReason: resRet.reason }
          : { missingSince: prevRes.missingSince ?? generatedAt }),
      };
    }
  }
  for (const [resPath, nextRes] of Object.entries(snapshot.resources)) {
    if (Object.prototype.hasOwnProperty.call(mergedResources, resPath)) continue;
    const resRet = isTargetRetired(retirements, resPath);
    mergedResources[resPath] = {
      ...nextRes,
      status: resRet ? 'retired' : 'active',
    };
  }

  return sortManifest({
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    toolVersion: TOOL_VERSION,
    site: { ...snapshot.site },
    routes: mergedRoutes,
    resources: mergedResources,
    collisions: snapshot.collisions,
    historicalRedirects,
    retirements,
  });
}

export interface RetireTargetOptions {
  reason: string;
  approvedBy?: string;
  approvedAt?: string;
  status?: 'gone' | 'redirected';
  replacedBy?: string;
}

type ResolvedTarget =
  | { kind: 'route'; key: string }
  | { kind: 'anchor'; key: string; route: string; anchor: string }
  | { kind: 'resource'; key: string };

function suggestClosestTarget(target: string, candidates: readonly string[]): string | null {
  let best: { key: string; score: number } | null = null;
  for (const candidate of candidates) {
    const score = diceSimilarity(target, candidate);
    if (score >= 0.35 && (!best || score > best.score)) {
      best = { key: candidate, score };
    }
  }
  return best?.key ?? null;
}

function resolveKnownTarget(manifest: Manifest, rawTarget: string): ResolvedTarget | null {
  const trimmed = rawTarget.trim();

  // Check resource keys first so literal filenames containing "#" (e.g. files/file#1.pdf)
  // are matched before interpreting "#" as a route fragment delimiter.
  if (manifest.resources[trimmed]) {
    return { kind: 'resource', key: trimmed };
  }
  const normResLiteral = normalizeResourcePath(trimmed, {
    basePath: manifest.site.basePath,
    literalPath: true,
  });
  if (manifest.resources[normResLiteral]) {
    return { kind: 'resource', key: normResLiteral };
  }
  const normResDecoded = normalizeResourcePath(trimmed, {
    basePath: manifest.site.basePath,
    literalPath: false,
  });
  if (manifest.resources[normResDecoded]) {
    return { kind: 'resource', key: normResDecoded };
  }

  const hashIdx = trimmed.indexOf('#');
  if (hashIdx !== -1) {
    const rawRoute = trimmed.slice(0, hashIdx) || '/';
    const anchor = trimmed.slice(hashIdx + 1);
    const normRoute = canonicalizeRouteString(rawRoute, manifest.site);
    const routeKey = manifest.routes[normRoute]
      ? normRoute
      : manifest.routes[rawRoute]
        ? rawRoute
        : null;
    if (routeKey && manifest.routes[routeKey]?.historicalAnchors[anchor]) {
      return { kind: 'anchor', key: `${routeKey}#${anchor}`, route: routeKey, anchor };
    }
    return null;
  }

  const normRoute = canonicalizeRouteString(trimmed, manifest.site);
  if (manifest.routes[normRoute]) {
    return { kind: 'route', key: normRoute };
  }
  if (manifest.routes[trimmed]) {
    return { kind: 'route', key: trimmed };
  }

  return null;
}

/**
 * Validates and records an explicit retirement tombstone for a route, anchor, or physical resource.
 * Rejects empty reasons, unknown targets (with closest suggestion), duplicate retirements,
 * and dead --replaced-by destinations.
 */
export function retireTargetInManifest(
  manifest: Manifest,
  rawTarget: string,
  options: RetireTargetOptions,
): Manifest {
  const reason = options.reason.trim();
  if (!reason) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Retirement reason cannot be empty.',
      where: '--reason',
      nextStep: 'Pass a clear explanation, e.g. --reason "Archived 2024 event page".',
    });
  }

  const resolved = resolveKnownTarget(manifest, rawTarget);
  if (!resolved) {
    const allTargets = [
      ...Object.keys(manifest.routes),
      ...Object.keys(manifest.resources),
    ];
    const hint = suggestClosestTarget(rawTarget, allTargets);
    throw new OperationalError({
      code: 'ROUTE_NOT_FOUND',
      whatFailed: `Unknown target "${rawTarget}" in manifest.${hint ? ` Did you mean "${hint}"?` : ''}`,
      where: rawTarget,
      nextStep: hint
        ? `Check the exact target path in your manifest (did you mean "${hint}"?).`
        : 'Run `openaccess-guard snapshot` or inspect manifest.json to confirm the exact route, anchor, or resource path.',
    });
  }

  const existingRet = manifest.retirements[resolved.key];
  if (existingRet?.active) {
    throw new OperationalError({
      code: 'ALREADY_RETIRED',
      whatFailed: `"${resolved.key}" is already retired (since ${existingRet.retiredAt}: "${existingRet.reason}").`,
      where: resolved.key,
      nextStep: `Run \`openaccess-guard restore ${resolved.key} --manifest <file> --reason "..."\` first if you need to re-retire it.`,
    });
  }

  let validatedReplacedBy: string | undefined;
  if (options.replacedBy) {
    const rep = resolveKnownTarget(manifest, options.replacedBy);
    if (!rep) {
      throw new OperationalError({
        code: 'INVALID_REPLACEMENT',
        whatFailed: `Replacement destination "${options.replacedBy}" does not exist in the manifest.`,
        where: '--replaced-by',
        nextStep: 'Specify an existing active route or resource in the manifest.',
      });
    }
    const isActive =
      rep.kind === 'route'
        ? manifest.routes[rep.key]?.status === 'active'
        : rep.kind === 'resource'
          ? manifest.resources[rep.key]?.status === 'active'
          : manifest.routes[rep.route]?.historicalAnchors[rep.anchor]?.status === 'active';
    if (!isActive) {
      throw new OperationalError({
        code: 'INVALID_REPLACEMENT',
        whatFailed: `Replacement destination "${options.replacedBy}" is not currently active.`,
        where: '--replaced-by',
        nextStep: 'Point --replaced-by to an active route, anchor, or resource.',
      });
    }
    validatedReplacedBy = rep.key;
  }

  const retiredAt = options.approvedAt ?? new Date().toISOString();
  const status = validatedReplacedBy ? 'redirected' : (options.status ?? 'gone');
  const nextHistory = [
    ...(existingRet?.history ?? []),
    {
      action: 'retired' as const,
      at: retiredAt,
      reason,
      ...(options.approvedBy ? { by: options.approvedBy } : {}),
    },
  ];

  const retirement: RetirementEntry = {
    target: resolved.key,
    kind: resolved.kind,
    status,
    reason,
    retiredAt,
    ...(options.approvedBy ? { approvedBy: options.approvedBy } : {}),
    ...(validatedReplacedBy ? { replacedBy: validatedReplacedBy } : {}),
    active: true,
    history: nextHistory,
  };

  const nextRoutes = { ...manifest.routes };
  const nextResources = { ...manifest.resources };

  if (resolved.kind === 'route') {
    const entry = nextRoutes[resolved.key];
    if (entry) {
      nextRoutes[resolved.key] = { ...entry, status: 'retired' };
    }
  } else if (resolved.kind === 'resource') {
    const res = nextResources[resolved.key];
    if (res) {
      nextResources[resolved.key] = {
        ...res,
        status: 'retired',
        retiredAt,
        retiredReason: reason,
      };
    }
  } else if (resolved.kind === 'anchor') {
    const entry = nextRoutes[resolved.route];
    const anchorRec = entry?.historicalAnchors[resolved.anchor];
    if (entry && anchorRec) {
      nextRoutes[resolved.route] = {
        ...entry,
        historicalAnchors: {
          ...entry.historicalAnchors,
          [resolved.anchor]: {
            ...anchorRec,
            status: 'retired',
            retiredAt,
            retiredReason: reason,
            ...(validatedReplacedBy ? { aliasedTo: validatedReplacedBy } : {}),
          },
        },
      };
    }
  }

  return sortManifest({
    ...manifest,
    generatedAt: retiredAt,
    routes: nextRoutes,
    resources: nextResources,
    retirements: {
      ...manifest.retirements,
      [resolved.key]: retirement,
    },
  });
}

// Backwards-compatible alias for callers using the Sprint 1 function name.
export const retireRouteInManifest = retireTargetInManifest;

export interface RestoreTargetOptions {
  reason: string;
  approvedBy?: string;
  restoredAt?: string;
}

/**
 * Restores a previously retired route, anchor, or resource back under active historical protection.
 */
export function restoreTargetInManifest(
  manifest: Manifest,
  rawTarget: string,
  options: RestoreTargetOptions,
): Manifest {
  const reason = options.reason.trim();
  if (!reason) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Restore reason cannot be empty.',
      where: '--reason',
      nextStep: 'Pass a short explanation, e.g. --reason "Re-opened annual event page".',
    });
  }

  const resolved = resolveKnownTarget(manifest, rawTarget);
  const key = resolved?.key ?? rawTarget.trim();
  const existingRet = manifest.retirements[key];

  if (!existingRet || !existingRet.active) {
    throw new OperationalError({
      code: 'NOT_RETIRED',
      whatFailed: `"${rawTarget}" is not currently retired in the manifest.`,
      where: rawTarget,
      nextStep: 'Verify the exact retired target path in manifest.json before running restore.',
    });
  }

  const restoredAt = options.restoredAt ?? new Date().toISOString();
  const updatedRet: RetirementEntry = {
    ...existingRet,
    active: false,
    history: [
      ...existingRet.history,
      {
        action: 'restored',
        at: restoredAt,
        reason,
        ...(options.approvedBy ? { by: options.approvedBy } : {}),
      },
    ],
  };

  const nextRoutes = { ...manifest.routes };
  const nextResources = { ...manifest.resources };

  if (existingRet.kind === 'route') {
    const entry = nextRoutes[key];
    if (entry) {
      const { missingSince: _ignore, ...rest } = entry;
      nextRoutes[key] = { ...rest, status: 'missing', missingSince: restoredAt };
    }
  } else if (existingRet.kind === 'resource') {
    const res = nextResources[key];
    if (res) {
      const { retiredAt: _r, retiredReason: _rr, ...rest } = res;
      nextResources[key] = { ...rest, status: 'missing', missingSince: restoredAt };
    }
  } else if (existingRet.kind === 'anchor' && resolved?.kind === 'anchor') {
    const entry = nextRoutes[resolved.route];
    const anchorRec = entry?.historicalAnchors[resolved.anchor];
    if (entry && anchorRec) {
      const { retiredAt: _r, retiredReason: _rr, aliasedTo: _a, ...rest } = anchorRec;
      nextRoutes[resolved.route] = {
        ...entry,
        historicalAnchors: {
          ...entry.historicalAnchors,
          [resolved.anchor]: { ...rest, status: 'missing', missingSince: restoredAt },
        },
      };
    }
  }

  return sortManifest({
    ...manifest,
    generatedAt: restoredAt,
    routes: nextRoutes,
    resources: nextResources,
    retirements: {
      ...manifest.retirements,
      [key]: updatedRet,
    },
  });
}
