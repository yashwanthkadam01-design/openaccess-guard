import { OperationalError } from './errors.js';
import {
  SCHEMA_VERSION,
  TOOL_VERSION,
  type HistoricalRedirect,
  type Manifest,
  type ManifestSite,
  type RetirementEntry,
  type RouteEntry,
} from './schema.js';
import { canonicalizeRouteString } from './url.js';

function compareCodeUnits(a: string, b: string): number {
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

export function sortManifest(manifest: Manifest): Manifest {
  const routes: Record<string, RouteEntry> = {};
  for (const key of Object.keys(manifest.routes).sort(compareCodeUnits)) {
    const entry = manifest.routes[key];
    if (!entry) continue;
    routes[key] = {
      ...entry,
      anchors: sortStringsUnique(entry.anchors),
      duplicateIds: sortStringsUnique(entry.duplicateIds),
      assets: sortStringsUnique(entry.assets),
      a11yFingerprints: sortRecord(entry.a11yFingerprints),
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: manifest.generatedAt,
    toolVersion: manifest.toolVersion,
    site: { ...manifest.site },
    routes,
    historicalRedirects: sortRecord<HistoricalRedirect>(manifest.historicalRedirects),
    retirements: sortRecord<RetirementEntry>(manifest.retirements),
  };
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
    historicalRedirects: {},
    retirements: {},
  };
}

export function buildManifestFromRoutes(
  routes: Record<string, RouteEntry>,
  site: ManifestSite = { basePath: '/', trailingSlash: 'preserve' },
  generatedAt = new Date().toISOString(),
): Manifest {
  return sortManifest({
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    toolVersion: TOOL_VERSION,
    site,
    routes,
    historicalRedirects: {},
    retirements: {},
  });
}

/**
 * Merges a new build snapshot into a previous manifest across releases (V1 -> V2 -> V3).
 * Preserves firstSeen timestamps, keeps removed routes in history, and retains tombstones.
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

  // Carry forward previously known routes so deleted URLs stay protected across V1->V2->V3.
  for (const [route, prevEntry] of Object.entries(previous.routes)) {
    const nextEntry = snapshot.routes[route];
    const isRetired = Object.prototype.hasOwnProperty.call(retirements, route);

    if (nextEntry) {
      mergedRoutes[route] = {
        ...nextEntry,
        firstSeen: prevEntry.firstSeen,
        lastSeen: nextEntry.lastSeen || generatedAt,
        status: isRetired ? 'retired' : 'active',
      };
    } else {
      mergedRoutes[route] = {
        ...prevEntry,
        status: isRetired ? 'retired' : 'removed',
      };
    }
  }

  // Add brand new routes from the latest snapshot.
  for (const [route, nextEntry] of Object.entries(snapshot.routes)) {
    if (Object.prototype.hasOwnProperty.call(mergedRoutes, route)) {
      continue;
    }
    const isRetired = Object.prototype.hasOwnProperty.call(retirements, route);
    mergedRoutes[route] = {
      ...nextEntry,
      status: isRetired ? 'retired' : 'active',
    };
  }

  return sortManifest({
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    toolVersion: TOOL_VERSION,
    site: { ...snapshot.site },
    routes: mergedRoutes,
    historicalRedirects,
    retirements,
  });
}

export interface RetireRouteOptions {
  reason: string;
  approvedBy?: string;
  approvedAt?: string;
  status?: 'gone' | 'redirected';
  replacementRoute?: string;
}

/**
 * Records an explicit tombstone for an intentionally retired route.
 */
export function retireRouteInManifest(
  manifest: Manifest,
  rawRoute: string,
  options: RetireRouteOptions,
): Manifest {
  const reason = options.reason.trim();
  if (!reason) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Retirement reason cannot be empty.',
      where: '--reason',
      nextStep: 'Pass a short explanation, e.g. --reason "Archived 2024 event page".',
    });
  }

  const normalizedRoute = canonicalizeRouteString(rawRoute, {
    basePath: manifest.site.basePath,
    trailingSlash: manifest.site.trailingSlash,
  });

  const existingEntry = manifest.routes[normalizedRoute] ?? manifest.routes[rawRoute];
  const targetKey = manifest.routes[normalizedRoute]
    ? normalizedRoute
    : manifest.routes[rawRoute]
      ? rawRoute
      : normalizedRoute;

  const retirement: RetirementEntry = {
    status: options.status ?? 'gone',
    reason,
    approvedAt: options.approvedAt ?? new Date().toISOString().slice(0, 10),
    ...(options.approvedBy ? { approvedBy: options.approvedBy } : {}),
    ...(options.replacementRoute ? { replacementRoute: options.replacementRoute } : {}),
  };

  const nextRoutes: Record<string, RouteEntry> = { ...manifest.routes };
  if (existingEntry) {
    nextRoutes[targetKey] = {
      ...existingEntry,
      status: 'retired',
    };
  }

  return sortManifest({
    ...manifest,
    generatedAt: new Date().toISOString(),
    routes: nextRoutes,
    retirements: {
      ...manifest.retirements,
      [targetKey]: retirement,
    },
  });
}
