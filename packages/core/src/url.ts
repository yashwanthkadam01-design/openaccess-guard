import type { TrailingSlashMode } from './schema.js';

export interface NormalizeRouteOptions {
  trailingSlash?: TrailingSlashMode;
  basePath?: string;
  /** Set true for raw physical filesystem paths so literal #, ?, and % are preserved and encoded. */
  literalPath?: boolean;
}

/**
 * Converts Windows and POSIX relative file paths into canonical URL-encoded routes.
 * Handles index.html collapsing, basePath prefixing, and trailing-slash modes.
 */
export function normalizeBasePath(rawBasePath = '/'): string {
  const trimmed = rawBasePath.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const withoutTrailing = withLeading.replace(/\/+$/, '');
  return withoutTrailing === '' ? '/' : withoutTrailing;
}

function encodeSegment(segment: string, literalPath = false): string {
  if (literalPath) {
    return encodeURIComponent(segment);
  }
  try {
    // Decode first to avoid double-encoding already percent-encoded URL inputs.
    return encodeURIComponent(decodeURIComponent(segment));
  } catch {
    return encodeURIComponent(segment);
  }
}

export function hasBasePathPrefix(urlPath: string, basePath: string): boolean {
  if (basePath === '/') return true;
  return urlPath === basePath || urlPath.startsWith(`${basePath}/`);
}

export function normalizeRoute(
  filePath: string,
  rootDir = '',
  options: NormalizeRouteOptions = {},
): string {
  const trailingSlash = options.trailingSlash ?? 'preserve';
  const basePath = normalizeBasePath(options.basePath ?? '/');
  const literalPath = options.literalPath ?? false;

  let rel = filePath.replace(/\\/g, '/');
  const normRoot = rootDir.replace(/\\/g, '/').replace(/\/+$/, '');

  if (normRoot.length > 0) {
    if (rel === normRoot) {
      rel = '';
    } else if (rel.startsWith(`${normRoot}/`)) {
      rel = rel.slice(normRoot.length + 1);
    }
  }

  rel = rel.replace(/^\.?\//, '').replace(/\/{2,}/g, '/');

  if (!literalPath) {
    const hashIdx = rel.indexOf('#');
    if (hashIdx !== -1) rel = rel.slice(0, hashIdx);
    const queryIdx = rel.indexOf('?');
    if (queryIdx !== -1) rel = rel.slice(0, queryIdx);
  }

  const rawSegments = rel.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  const resolvedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '..') {
      resolvedSegments.pop();
    } else {
      resolvedSegments.push(seg);
    }
  }

  let isIndexCollapsed = false;
  const lastSegment = resolvedSegments[resolvedSegments.length - 1];
  if (lastSegment && (lastSegment.toLowerCase() === 'index.html' || lastSegment.toLowerCase() === 'index.htm')) {
    resolvedSegments.pop();
    isIndexCollapsed = true;
  } else if (lastSegment && /\.html?$/i.test(lastSegment)) {
    const stem = lastSegment.replace(/\.html?$/i, '');
    if (stem.length > 0) {
      resolvedSegments[resolvedSegments.length - 1] = stem;
    }
  }

  const encodedSegments = resolvedSegments.map((seg) => encodeSegment(seg, literalPath));
  let routePath = encodedSegments.length === 0 ? '/' : `/${encodedSegments.join('/')}`;

  if (routePath === '/') {
    return basePath === '/' ? '/' : `${basePath}/`;
  }

  if (isIndexCollapsed && trailingSlash === 'preserve') {
    routePath = `${routePath}/`;
  } else if (trailingSlash === 'always') {
    routePath = routePath.endsWith('/') ? routePath : `${routePath}/`;
  } else if (trailingSlash === 'never' || trailingSlash === 'ignore') {
    routePath = routePath.replace(/\/+$/, '') || '/';
  }

  if (basePath !== '/') {
    return routePath === '/' ? `${basePath}/` : `${basePath}${routePath}`;
  }
  return routePath;
}

/**
 * Normalizes a non-HTML asset path into its canonical URL path, respecting basePath.
 * When `literalPath` is true (default for physical files), literal #, ?, and % are encoded
 * and repeated mount-named subdirectories (e.g. docs/guide.pdf under basePath /docs) are preserved.
 */
export function normalizeResourcePath(
  filePath: string,
  options: { basePath?: string; literalPath?: boolean } = {},
): string {
  const basePath = normalizeBasePath(options.basePath ?? '/');
  const literalPath = options.literalPath ?? true;
  let rel = filePath.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/{2,}/g, '/');

  if (!literalPath) {
    const hashIdx = rel.indexOf('#');
    if (hashIdx !== -1) rel = rel.slice(0, hashIdx);
    const queryIdx = rel.indexOf('?');
    if (queryIdx !== -1) rel = rel.slice(0, queryIdx);
  }

  const segments = rel.split('/').filter((s) => s.length > 0 && s !== '.');
  const encoded = segments.map((seg) => encodeSegment(seg, literalPath));
  const resourcePath = `/${encoded.join('/')}`;

  if (basePath !== '/') {
    if (!literalPath && hasBasePathPrefix(resourcePath, basePath)) {
      return resourcePath;
    }
    return `${basePath}${resourcePath}`;
  }
  return resourcePath;
}

/**
 * Canonicalizes an already-route-like string (e.g. from manifest or CLI input)
 * under the same trailingSlash and basePath rules.
 */
export function canonicalizeRouteString(
  rawRoute: string,
  options: NormalizeRouteOptions = {},
): string {
  const trailingSlash = options.trailingSlash ?? 'preserve';
  const basePath = normalizeBasePath(options.basePath ?? '/');
  let route = rawRoute.trim().replace(/\\/g, '/');

  if (!route.startsWith('/')) {
    route = `/${route}`;
  }

  route = route.replace(/\/{2,}/g, '/');
  const hashIdx = route.indexOf('#');
  if (hashIdx !== -1) route = route.slice(0, hashIdx);
  const queryIdx = route.indexOf('?');
  if (queryIdx !== -1) route = route.slice(0, queryIdx);

  if (basePath !== '/' && hasBasePathPrefix(route, basePath)) {
    route = route.slice(basePath.length) || '/';
  }

  const segments = route.split('/').filter(Boolean);
  const last = segments[segments.length - 1];
  const hadTrailingSlash = route.endsWith('/') && route !== '/';

  let isIndexCollapsed = false;
  if (last && /^index\.html?$/i.test(last)) {
    segments.pop();
    isIndexCollapsed = true;
  } else if (last && /\.html?$/i.test(last)) {
    segments[segments.length - 1] = last.replace(/\.html?$/i, '');
  }

  const encoded = segments.map((seg) => encodeSegment(seg, false));
  let normalized = encoded.length === 0 ? '/' : `/${encoded.join('/')}`;

  if (normalized === '/') {
    return basePath === '/' ? '/' : `${basePath}/`;
  }

  if (trailingSlash === 'always') {
    normalized = `${normalized}/`;
  } else if (trailingSlash === 'never' || trailingSlash === 'ignore') {
    normalized = normalized.replace(/\/+$/, '') || '/';
  } else if (hadTrailingSlash || isIndexCollapsed) {
    normalized = `${normalized}/`;
  }

  return basePath === '/' ? normalized : `${basePath}${normalized}`;
}

/**
 * Produces a stable matching key for route lookup across baseline/candidate.
 * In `ignore` mode, trailing slashes are folded so `/docs` and `/docs/` match.
 */
export function toComparisonKey(route: string, trailingSlash: TrailingSlashMode): string {
  if (trailingSlash === 'ignore' && route.length > 1) {
    return route.replace(/\/+$/, '') || '/';
  }
  return route;
}

/**
 * Linear-time glob matcher supporting `*` (no regex backtracking risk).
 */
export function matchesRoutePattern(route: string, pattern: string): boolean {
  const normRoute = route.replace(/\\/g, '/');
  const normPattern = pattern.replace(/\\/g, '/');

  if (!normPattern.includes('*')) {
    return normRoute === normPattern;
  }

  const parts = normPattern.split('*');
  let cursor = 0;

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? '';
    if (part.length === 0) continue;

    if (i === 0) {
      if (!normRoute.startsWith(part)) return false;
      cursor = part.length;
      continue;
    }

    if (i === parts.length - 1) {
      return normRoute.endsWith(part) && normRoute.length - part.length >= cursor;
    }

    const found = normRoute.indexOf(part, cursor);
    if (found === -1) return false;
    cursor = found + part.length;
  }

  return true;
}

export function isIgnoredRoute(route: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesRoutePattern(route, pattern));
}

export function hasResourceExtension(
  rawPath: string,
  extensions: readonly string[],
  options: { literalPath?: boolean } = {},
): boolean {
  const base = options.literalPath
    ? rawPath
    : (rawPath.split('#')[0]?.split('?')[0] ?? '');
  const clean = base.toLowerCase();
  return extensions.some((ext) => clean.endsWith(ext.toLowerCase()));
}
