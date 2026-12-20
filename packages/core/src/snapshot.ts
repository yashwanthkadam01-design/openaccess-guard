import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { parseStaticHtml } from '@openaccess-guard/parser-static';
import { safeWalkBuildDir } from './fs-safe.js';
import { buildManifestFromRoutes } from './manifest.js';
import {
  DEFAULT_CONFIG,
  type Config,
  type Manifest,
  type RouteEntry,
  type TrailingSlashMode,
} from './schema.js';
import { isIgnoredRoute, normalizeBasePath, normalizeRoute } from './url.js';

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
  };
}

function sha256Node(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Scans a static build directory securely and produces a Manifest v2 snapshot.
 * Fast-path: when a file's SHA-256 matches the previous manifest, reuses the cached route entry
 * without re-parsing its DOM.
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

  const { htmlFiles } = await safeWalkBuildDir(buildDir);
  const routes: Record<string, RouteEntry> = {};

  let parsedFiles = 0;
  let reusedFromCache = 0;

  for (const file of htmlFiles) {
    const route = normalizeRoute(file.relativePath, '', {
      basePath,
      trailingSlash,
    });

    if (isIgnoredRoute(route, ignoreRoutes)) {
      continue;
    }

    const rawBytes = await fs.readFile(file.absolutePath);
    const html = utf8Decoder.decode(rawBytes);
    const contentHash = `sha256:${sha256Node(html)}`;

    const prevEntry = options.previousManifest?.routes[route];
    if (prevEntry && prevEntry.contentHash === contentHash && prevEntry.status === 'active') {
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
      trackDownloads,
      computeHash: sha256Node,
      timestamp,
    });

    routes[route] = {
      ...parsed,
      contentHash,
      firstSeen: prevEntry?.firstSeen ?? timestamp,
      lastSeen: timestamp,
      status: 'active',
    };
    parsedFiles += 1;
  }

  const manifest = buildManifestFromRoutes(
    routes,
    { basePath, trailingSlash },
    timestamp,
  );

  return {
    manifest,
    stats: {
      totalFiles: htmlFiles.length,
      parsedFiles,
      reusedFromCache,
    },
  };
}
