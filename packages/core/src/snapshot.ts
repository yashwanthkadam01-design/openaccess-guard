import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { parseStaticHtml } from '@openaccess-guard/parser-static';
import { safeWalkBuildDir } from './fs-safe.js';
import { buildManifestFromRoutes, compareCodeUnits } from './manifest.js';
import {
  DEFAULT_CONFIG,
  TOOL_VERSION,
  type Config,
  type Manifest,
  type ResourceEntry,
  type RouteCollision,
  type RouteEntry,
  type TrailingSlashMode,
} from './schema.js';
import {
  hasResourceExtension,
  isIgnoredRoute,
  normalizeBasePath,
  normalizeResourcePath,
  normalizeRoute,
} from './url.js';

export interface SnapshotOptions {
  basePath?: string;
  trailingSlash?: TrailingSlashMode;
  trackDownloads?: readonly string[];
  ignoreRoutes?: readonly string[];
  previousManifest?: Manifest;
  timestamp?: string;
  config?: Config;
}

export interface SnapshotResult {
  manifest: Manifest;
  stats: {
    totalFiles: number;
    parsedFiles: number;
    reusedFromCache: number;
    resourceFiles: number;
    collisionCount: number;
  };
}

function sha256Node(content: string | Uint8Array): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function sha256FileStream(filePath: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function normalizeExtensionKey(extensions: readonly string[]): string {
  return [...new Set(extensions.map((ext) => ext.trim().toLowerCase()))]
    .sort(compareCodeUnits)
    .join('\0');
}

const DEFAULT_TRACK_DOWNLOADS_KEY = normalizeExtensionKey(
  DEFAULT_CONFIG.modules.preservation.trackDownloads,
);

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Detects exact normalized collisions (e.g. guide.html + guide/index.html under trailingSlash: never)
 * AND cross-platform case-insensitive collisions (e.g. Guide.html + guide.html).
 */
export function detectRouteCollisions(
  fileRoutePairs: ReadonlyArray<{ sourceFile: string; route: string }>,
): RouteCollision[] {
  const exactMap = new Map<string, string[]>();
  const lowerMap = new Map<string, Set<string>>();
  const lowerFiles = new Map<string, string[]>();

  for (const { sourceFile, route } of fileRoutePairs) {
    const exactList = exactMap.get(route) ?? [];
    exactList.push(sourceFile);
    exactMap.set(route, exactList);

    const lower = route.toLowerCase();
    const variantSet = lowerMap.get(lower) ?? new Set<string>();
    variantSet.add(route);
    lowerMap.set(lower, variantSet);

    const fileList = lowerFiles.get(lower) ?? [];
    fileList.push(sourceFile);
    lowerFiles.set(lower, fileList);
  }

  const collisions: RouteCollision[] = [];
  for (const [route, files] of exactMap.entries()) {
    if (files.length > 1) {
      collisions.push({
        route,
        kind: 'exact',
        sourceFiles: [...new Set(files)].sort(compareCodeUnits),
      });
    }
  }

  for (const [lower, variants] of lowerMap.entries()) {
    if (variants.size > 1) {
      const files = [...new Set(lowerFiles.get(lower) ?? [])].sort(compareCodeUnits);
      const canonical = [...variants].sort(compareCodeUnits)[0] ?? lower;
      collisions.push({
        route: canonical,
        kind: 'case-insensitive',
        sourceFiles: files,
      });
    }
  }

  return collisions.sort((a, b) => {
    const r = compareCodeUnits(a.route, b.route);
    return r !== 0 ? r : compareCodeUnits(a.kind, b.kind);
  });
}

/**
 * Scans a static build directory securely and produces a Manifest v3 snapshot
 * with physical resource inventory, route collision detection, and SHA-256 fast-path caching.
 */
export async function createSnapshot(
  buildDir: string,
  options: SnapshotOptions = {},
): Promise<SnapshotResult> {
  const cfg = options.config ?? DEFAULT_CONFIG;
  const basePath = normalizeBasePath(options.basePath ?? cfg.site.basePath);
  const trailingSlash = options.trailingSlash ?? cfg.site.trailingSlash;
  const trackDownloads = options.trackDownloads ?? cfg.modules.preservation.trackDownloads;
  const ignoreRoutes = options.ignoreRoutes ?? cfg.site.ignoreRoutes;
  const timestamp = options.timestamp ?? new Date().toISOString();

  const { htmlFiles, resourceFiles } = await safeWalkBuildDir(buildDir);
  const routes: Record<string, RouteEntry> = {};
  const fileRoutePairs: Array<{ sourceFile: string; route: string }> = [];

  const prevManifest = options.previousManifest;
  const canReuseHtmlCache =
    prevManifest !== undefined &&
    prevManifest.toolVersion === TOOL_VERSION &&
    normalizeBasePath(prevManifest.site.basePath) === basePath &&
    prevManifest.site.trailingSlash === trailingSlash &&
    normalizeExtensionKey(trackDownloads) === DEFAULT_TRACK_DOWNLOADS_KEY;

  let parsedFiles = 0;
  let reusedFromCache = 0;

  // Deterministic order across OSes so collision resolution never depends on filesystem order.
  const sortedHtml = [...htmlFiles].sort((a, b) => compareCodeUnits(a.relativePath, b.relativePath));

  for (const file of sortedHtml) {
    const route = normalizeRoute(file.relativePath, '', {
      basePath,
      trailingSlash,
      literalPath: true,
    });

    if (isIgnoredRoute(route, ignoreRoutes)) {
      continue;
    }

    fileRoutePairs.push({ sourceFile: file.relativePath, route });

    // Preserve first deterministic file when colliding; collision itself is reported as HIGH finding.
    if (Object.prototype.hasOwnProperty.call(routes, route)) {
      parsedFiles += 1;
      continue;
    }

    const rawBytes = await fs.readFile(file.absolutePath);
    const html = utf8Decoder.decode(rawBytes);
    const contentHash = `sha256:${sha256Node(html)}`;

    const prevEntry = prevManifest?.routes[route];
    if (
      canReuseHtmlCache &&
      prevEntry &&
      prevEntry.contentHash === contentHash &&
      prevEntry.status === 'active'
    ) {
      routes[route] = {
        ...prevEntry,
        sourceFile: file.relativePath,
        lastSeen: timestamp,
        status: 'active',
      };
      reusedFromCache += 1;
      continue;
    }

    const parsed = parseStaticHtml(html, {
      route,
      sourceFile: file.relativePath,
      basePath,
      trackDownloads,
      computeHash: (s) => sha256Node(s),
      timestamp,
    });

    routes[route] = {
      sourceFile: parsed.sourceFile,
      contentHash,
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
      firstSeen: prevEntry?.firstSeen ?? timestamp,
      lastSeen: timestamp,
      status: 'active',
    };
    parsedFiles += 1;
  }

  // Collect every local path referenced by HTML so explicitly linked downloads are indexed
  // even when their extension is outside the default trackDownloads list.
  const explicitlyLinkedPaths = new Set<string>();
  for (const entry of Object.values(routes)) {
    for (const asset of entry.referencedAssets) {
      explicitlyLinkedPaths.add(asset);
    }
    for (const refRoute of entry.referencedRoutes) {
      explicitlyLinkedPaths.add(refRoute);
    }
  }

  // Index physical non-HTML resources using streamed SHA-256 hashing so large files never fill RAM.
  const resources: Record<string, ResourceEntry> = {};
  const sortedResources = [...resourceFiles].sort((a, b) =>
    compareCodeUnits(a.relativePath, b.relativePath),
  );
  for (const file of sortedResources) {
    const resourcePath = normalizeResourcePath(file.relativePath, {
      basePath,
      literalPath: true,
    });
    const matchesTrackedExtension = hasResourceExtension(file.relativePath, trackDownloads, {
      literalPath: true,
    });
    if (!matchesTrackedExtension && !explicitlyLinkedPaths.has(resourcePath)) {
      continue;
    }

    const contentHash = `sha256:${await sha256FileStream(file.absolutePath)}`;
    const prevRes = prevManifest?.resources[resourcePath];

    resources[resourcePath] = {
      sourceFile: file.relativePath,
      sizeBytes: file.sizeBytes,
      contentHash,
      firstSeen: prevRes?.firstSeen ?? timestamp,
      lastSeen: timestamp,
      status: 'active',
    };
  }

  const collisions = detectRouteCollisions(fileRoutePairs);
  const manifest = buildManifestFromRoutes(
    routes,
    { basePath, trailingSlash },
    timestamp,
    resources,
    collisions,
  );

  return {
    manifest,
    stats: {
      totalFiles: htmlFiles.length,
      parsedFiles,
      reusedFromCache,
      resourceFiles: Object.keys(resources).length,
      collisionCount: collisions.length,
    },
  };
}
