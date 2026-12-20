import {
  DEFAULT_CONFIG,
  buildManifestFromRoutes,
  compareCodeUnits,
  compareManifests,
  isIgnoredRoute,
  normalizeBasePath,
  normalizeResourcePath,
  normalizeRoute,
  type CompareResult,
  type Config,
  type Manifest,
  type ResourceEntry,
  type RouteCollision,
  type RouteEntry,
  type TrailingSlashMode,
} from '@openaccess-guard/core';
import { parseStaticHtml, sha256Hex } from '@openaccess-guard/parser-static';
import type { VirtualFile, VirtualResource } from '../data/fixtures';

export interface BuildManifestOptions {
  basePath: string;
  trailingSlash: TrailingSlashMode;
  timestamp: string;
  resources?: readonly VirtualResource[];
}

function detectVirtualCollisions(
  entries: ReadonlyArray<{ route: string; sourceFile: string }>,
): RouteCollision[] {
  const exactMap = new Map<string, string[]>();
  const lowerMap = new Map<string, Set<string>>();
  const lowerFiles = new Map<string, string[]>();

  for (const { route, sourceFile } of entries) {
    const exactList = exactMap.get(route) ?? [];
    exactList.push(sourceFile);
    exactMap.set(route, exactList);

    const lower = route.toLowerCase();
    const variants = lowerMap.get(lower) ?? new Set<string>();
    variants.add(route);
    lowerMap.set(lower, variants);

    const fileList = lowerFiles.get(lower) ?? [];
    fileList.push(sourceFile);
    lowerFiles.set(lower, fileList);
  }

  const collisions: RouteCollision[] = [];
  for (const [route, sourceFiles] of exactMap.entries()) {
    if (sourceFiles.length > 1) {
      collisions.push({
        route,
        kind: 'exact',
        sourceFiles: [...new Set(sourceFiles)].sort(compareCodeUnits),
      });
    }
  }
  for (const [lower, variants] of lowerMap.entries()) {
    if (variants.size > 1) {
      const files = [...new Set(lowerFiles.get(lower) ?? [])].sort(compareCodeUnits);
      collisions.push({
        route: [...variants].sort(compareCodeUnits)[0] ?? lower,
        kind: 'case-insensitive',
        sourceFiles: files,
      });
    }
  }
  return collisions;
}

export function buildManifestFromVirtualFiles(
  files: readonly VirtualFile[],
  options: BuildManifestOptions,
): Manifest {
  const basePath = normalizeBasePath(options.basePath);
  const routes: Record<string, RouteEntry> = {};
  const mapped: Array<{ route: string; sourceFile: string }> = [];

  const sortedFiles = [...files].sort((a, b) =>
    compareCodeUnits(a.path.replace(/\\/g, '/'), b.path.replace(/\\/g, '/')),
  );

  for (const file of sortedFiles) {
    const normalizedSource = file.path.replace(/\\/g, '/');
    const route = normalizeRoute(file.path, '', {
      basePath,
      trailingSlash: options.trailingSlash,
      literalPath: true,
    });
    if (isIgnoredRoute(route, DEFAULT_CONFIG.site.ignoreRoutes)) {
      continue;
    }

    mapped.push({ route, sourceFile: normalizedSource });

    // Match CLI precedence: keep the first deterministically sorted source file on collision.
    if (Object.prototype.hasOwnProperty.call(routes, route)) {
      continue;
    }

    const parsed = parseStaticHtml(file.html, {
      route,
      sourceFile: normalizedSource,
      basePath,
      trackDownloads: DEFAULT_CONFIG.modules.preservation.trackDownloads,
      timestamp: options.timestamp,
    });

    routes[route] = {
      sourceFile: parsed.sourceFile,
      contentHash: parsed.contentHash,
      simHash: parsed.simHash,
      title: parsed.title,
      h1: parsed.h1,
      lang: parsed.lang,
      canonical: parsed.canonical,
      robotsNoIndex: parsed.robotsNoIndex,
      currentAnchors: parsed.currentAnchors,
      historicalAnchors: parsed.historicalAnchors,
      referencedAssets: parsed.referencedAssets,
      referencedRoutes: parsed.referencedRoutes,
      traversalReferences: parsed.traversalReferences,
      a11yFingerprints: parsed.a11yFingerprints,
      firstSeen: options.timestamp,
      lastSeen: options.timestamp,
      status: 'active',
    };
  }

  const resources: Record<string, ResourceEntry> = {};
  const sortedVirtualResources = [...(options.resources ?? [])].sort((a, b) =>
    compareCodeUnits(a.path.replace(/\\/g, '/'), b.path.replace(/\\/g, '/')),
  );
  for (const res of sortedVirtualResources) {
    const resKey = normalizeResourcePath(res.path, { basePath, literalPath: true });
    const hex = res.contentHash
      ? res.contentHash.replace(/^sha256:/, '')
      : sha256Hex(res.content);
    const byteLength =
      typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(res.content).length
        : res.content.length;
    resources[resKey] = {
      sourceFile: res.path.replace(/\\/g, '/'),
      sizeBytes: res.sizeBytes ?? byteLength,
      contentHash: `sha256:${hex}`,
      firstSeen: options.timestamp,
      lastSeen: options.timestamp,
      status: 'active',
    };
  }

  const collisions = detectVirtualCollisions(mapped);

  return buildManifestFromRoutes(
    routes,
    { basePath, trailingSlash: options.trailingSlash },
    options.timestamp,
    resources,
    collisions,
  );
}

export function runBrowserComparison(
  baselineManifest: Manifest,
  candidateManifest: Manifest,
  options: {
    baselineLabel: string;
    candidateLabel: string;
    trailingSlash: TrailingSlashMode;
    basePath: string;
    strictMode?: boolean;
    checkPhysicalResources?: boolean;
  },
): CompareResult {
  const config: Config = {
    ...DEFAULT_CONFIG,
    site: {
      ...DEFAULT_CONFIG.site,
      basePath: normalizeBasePath(options.basePath),
      trailingSlash: options.trailingSlash,
    },
    policy: {
      ...DEFAULT_CONFIG.policy,
      mode: options.strictMode ? 'strict' : 'regressions-only',
    },
  };

  const hasResources =
    Object.keys(baselineManifest.resources).length > 0 ||
    Object.keys(candidateManifest.resources).length > 0;

  return compareManifests(baselineManifest, candidateManifest, {
    baselineLabel: options.baselineLabel,
    candidateLabel: options.candidateLabel,
    config,
    checkPhysicalResources: options.checkPhysicalResources ?? hasResources,
  });
}

export function triggerJsonDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
