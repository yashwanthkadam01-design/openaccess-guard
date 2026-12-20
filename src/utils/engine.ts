import {
  DEFAULT_CONFIG,
  buildManifestFromRoutes,
  compareManifests,
  isIgnoredRoute,
  normalizeBasePath,
  normalizeRoute,
  type CompareResult,
  type Config,
  type Manifest,
  type RouteEntry,
  type TrailingSlashMode,
} from '@openaccess-guard/core';
import { parseStaticHtml } from '@openaccess-guard/parser-static';
import type { VirtualFile } from '../data/fixtures';

export interface BuildManifestOptions {
  basePath: string;
  trailingSlash: TrailingSlashMode;
  timestamp: string;
}

export function buildManifestFromVirtualFiles(
  files: readonly VirtualFile[],
  options: BuildManifestOptions,
): Manifest {
  const basePath = normalizeBasePath(options.basePath);
  const routes: Record<string, RouteEntry> = {};

  for (const file of files) {
    const route = normalizeRoute(file.path, '', {
      basePath,
      trailingSlash: options.trailingSlash,
    });
    if (isIgnoredRoute(route, DEFAULT_CONFIG.site.ignoreRoutes)) {
      continue;
    }

    const parsed = parseStaticHtml(file.html, {
      route,
      sourceFile: file.path.replace(/\\/g, '/'),
      trackDownloads: DEFAULT_CONFIG.modules.preservation.trackDownloads,
      timestamp: options.timestamp,
    });

    routes[route] = {
      ...parsed,
      firstSeen: options.timestamp,
      lastSeen: options.timestamp,
      status: 'active',
    };
  }

  return buildManifestFromRoutes(
    routes,
    { basePath, trailingSlash: options.trailingSlash },
    options.timestamp,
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

  return compareManifests(baselineManifest, candidateManifest, {
    baselineLabel: options.baselineLabel,
    candidateLabel: options.candidateLabel,
    config,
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
