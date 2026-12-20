import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { sha256Hex } from './hash.js';
import { computeSimHash } from './simhash.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
type TextNode = DefaultTreeAdapterMap['textNode'];

const IGNORED_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'template']);
const CHROME_TAGS = new Set(['nav', 'header', 'footer', 'script', 'style', 'noscript', 'template']);
const LANDMARK_TAGS = new Set(['main', 'article', 'section', 'header', 'footer', 'nav', 'aside', 'form']);

const DEFAULT_RESOURCE_EXTENSIONS = [
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.csv',
  '.tsv',
  '.zip',
  '.tar.gz',
  '.gz',
  '.epub',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.gif',
  '.json',
  '.xml',
] as const;

export interface ParseHtmlOptions {
  route: string;
  sourceFile: string;
  basePath?: string;
  trackDownloads?: readonly string[];
  computeHash?: (html: string) => string;
  timestamp?: string;
}

export interface HistoricalAnchorInit {
  firstSeen: string;
  lastSeen: string;
  status: 'active';
}

export interface ParsedPageData {
  sourceFile: string;
  contentHash: string;
  simHash: string;
  title: string;
  h1: string;
  lang: string | null;
  canonical: string | null;
  robotsNoIndex: boolean;
  /** Latest snapshot anchors (case-sensitive). */
  anchors: string[];
  currentAnchors: string[];
  historicalAnchors: Record<string, HistoricalAnchorInit>;
  duplicateIds: string[];
  assets: string[];
  referencedAssets: string[];
  referencedRoutes: string[];
  traversalReferences: string[];
  a11yFingerprints: Record<string, number>;
  firstSeen: string;
  lastSeen: string;
  status: 'active';
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isElement(node: Node): node is Element {
  return 'tagName' in node && typeof node.tagName === 'string';
}

function isTextNode(node: Node): node is TextNode {
  return node.nodeName === '#text' && 'value' in node;
}

function getAttr(el: Element, name: string): string | null {
  const lower = name.toLowerCase();
  const match = el.attrs.find((attr) => attr.name.toLowerCase() === lower);
  return match ? match.value : null;
}

function hasAttr(el: Element, name: string): boolean {
  const lower = name.toLowerCase();
  return el.attrs.some((attr) => attr.name.toLowerCase() === lower);
}

function getChildNodes(node: Node): Node[] {
  if ('childNodes' in node && Array.isArray(node.childNodes)) {
    return node.childNodes;
  }
  return [];
}

function extractText(node: Node): string {
  if (isTextNode(node)) return node.value;
  if (!isElement(node)) return '';
  if (IGNORED_CONTENT_TAGS.has(node.tagName.toLowerCase())) return '';
  let out = '';
  for (const child of getChildNodes(node)) {
    out += extractText(child);
  }
  return out;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function normalizeBasePathLocal(raw = '/'): string {
  const trimmed = raw.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed === '/') return '/';
  const lead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return lead.replace(/\/+$/, '') || '/';
}

function isExternalOrSpecialHref(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('//') ||
    /^(https?:|mailto:|tel:|data:|javascript:|blob:)/i.test(trimmed)
  );
}

function encodeSegment(segment: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(segment));
  } catch {
    return encodeURIComponent(segment);
  }
}

function hasBasePathPrefixLocal(urlPath: string, basePath: string): boolean {
  if (basePath === '/') return true;
  return urlPath === basePath || urlPath.startsWith(`${basePath}/`);
}

interface ResolvedRef {
  path: string;
  escapedRoot: boolean;
  outsideBasePath: boolean;
}

function resolveLocalPath(rawRef: string, route: string, basePath: string): ResolvedRef {
  const cleaned = rawRef
    .trim()
    .replace(/\\/g, '/')
    .split('#')[0]!
    .split('?')[0]!;

  if (cleaned.startsWith('/')) {
    const stack: string[] = [];
    let escapedRoot = false;
    for (const seg of cleaned.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length === 0) escapedRoot = true;
        else stack.pop();
      } else {
        stack.push(encodeSegment(seg));
      }
    }
    const normalized = `/${stack.join('/')}`;
    if (basePath !== '/' && !hasBasePathPrefixLocal(normalized, basePath)) {
      return { path: normalized, escapedRoot, outsideBasePath: true };
    }
    return { path: normalized, escapedRoot, outsideBasePath: false };
  }

  // Relative path resolved against the page's route directory (relative to basePath).
  const routeWithoutBase =
    basePath !== '/' && hasBasePathPrefixLocal(route, basePath)
      ? route.slice(basePath.length) || '/'
      : route;

  const baseDir = routeWithoutBase.endsWith('/')
    ? routeWithoutBase
    : routeWithoutBase.slice(0, routeWithoutBase.lastIndexOf('/') + 1) || '/';

  const combined = `${baseDir}${cleaned}`.replace(/\/{2,}/g, '/');
  const stack: string[] = [];
  let escapedRoot = false;

  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) {
        escapedRoot = true;
      } else {
        stack.pop();
      }
    } else {
      stack.push(encodeSegment(seg));
    }
  }

  const resolved = `/${stack.join('/')}`;
  const withBase =
    basePath !== '/' ? `${basePath}${resolved === '/' ? '/' : resolved}` : resolved;
  return { path: withBase, escapedRoot, outsideBasePath: false };
}

function isResourceExt(rawPath: string, extensions: readonly string[]): boolean {
  const lower = rawPath.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext.toLowerCase()));
}

function hasOtherAccessibleName(interactiveEl: Element, targetImg: Element): boolean {
  const ariaLabel = getAttr(interactiveEl, 'aria-label');
  if (ariaLabel && ariaLabel.trim().length > 0) return true;
  const ariaLabelledBy = getAttr(interactiveEl, 'aria-labelledby');
  if (ariaLabelledBy && ariaLabelledBy.trim().length > 0) return true;
  const titleAttr = getAttr(interactiveEl, 'title');
  if (titleAttr && titleAttr.trim().length > 0) return true;

  let foundOtherLabel = false;

  function inspect(node: Node): void {
    if (foundOtherLabel || node === targetImg) return;
    if (isTextNode(node) && node.value.trim().length > 0) {
      foundOtherLabel = true;
      return;
    }
    if (!isElement(node)) return;
    const tag = node.tagName.toLowerCase();
    if (IGNORED_CONTENT_TAGS.has(tag)) return;
    if (tag === 'img') {
      const alt = getAttr(node, 'alt');
      if (alt && alt.trim().length > 0) {
        foundOtherLabel = true;
      }
      return;
    }
    if (tag === 'svg') {
      const svgAria = getAttr(node, 'aria-label');
      if (svgAria && svgAria.trim().length > 0) {
        foundOtherLabel = true;
        return;
      }
      for (const child of getChildNodes(node)) {
        if (isElement(child) && child.tagName.toLowerCase() === 'title') {
          if (collapseWhitespace(extractText(child)).length > 0) {
            foundOtherLabel = true;
            return;
          }
        }
      }
      return;
    }
    for (const child of getChildNodes(node)) {
      inspect(child);
    }
  }

  inspect(interactiveEl);
  return foundOtherLabel;
}

function detectLandmarkRole(el: Element): string | null {
  const explicitRole = getAttr(el, 'role')?.trim().toLowerCase();
  if (
    explicitRole === 'main' ||
    explicitRole === 'navigation' ||
    explicitRole === 'banner' ||
    explicitRole === 'contentinfo' ||
    explicitRole === 'complementary' ||
    explicitRole === 'region' ||
    explicitRole === 'form'
  ) {
    return explicitRole;
  }
  const tag = el.tagName.toLowerCase();
  if (LANDMARK_TAGS.has(tag)) {
    return tag;
  }
  return null;
}

function incrementFingerprint(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

/**
 * Parses HTML with parse5 (HTML5 spec-compliant) and extracts anchors,
 * local resource & route references (with traversal detection), metadata,
 * 64-bit SimHash, and Tier 1 accessibility fingerprints.
 */
export function parseStaticHtml(html: string, options: ParseHtmlOptions): ParsedPageData {
  const doc = parse(html);
  const trackDownloads = options.trackDownloads ?? DEFAULT_RESOURCE_EXTENSIONS;
  const basePath = normalizeBasePathLocal(options.basePath ?? '/');
  const hashFn = options.computeHash ?? sha256Hex;
  const timestamp = options.timestamp ?? new Date().toISOString();

  const normalizedHash = hashFn(html);

  let title = '';
  let h1 = '';
  let lang: string | null = null;
  let canonical: string | null = null;
  let robotsNoIndex = false;

  const anchorSet = new Set<string>();
  const idCounts = new Map<string, number>();
  const assetSet = new Set<string>();
  const routeRefSet = new Set<string>();
  const traversalSet = new Set<string>();
  const a11yFingerprints: Record<string, number> = {};
  const bodyChunks: string[] = [];

  function walk(
    node: Node,
    inIgnoredSubtree: boolean,
    inChromeSubtree: boolean,
    currentLandmark: string,
    interactiveParent: Element | null,
    inBody: boolean,
  ): void {
    if (isTextNode(node)) {
      if (inBody && !inIgnoredSubtree && !inChromeSubtree) {
        const cleaned = node.value.trim();
        if (cleaned) bodyChunks.push(cleaned);
      }
      return;
    }

    if (!isElement(node)) {
      for (const child of getChildNodes(node)) {
        walk(child, inIgnoredSubtree, inChromeSubtree, currentLandmark, interactiveParent, inBody);
      }
      return;
    }

    const tag = node.tagName.toLowerCase();
    if (inIgnoredSubtree || IGNORED_CONTENT_TAGS.has(tag)) {
      return;
    }

    if (tag === 'html' && lang === null) {
      const htmlLang = getAttr(node, 'lang')?.trim();
      lang = htmlLang && htmlLang.length > 0 ? htmlLang : null;
    }

    if (tag === 'title' && !title) {
      title = collapseWhitespace(extractText(node));
    }

    if (tag === 'meta') {
      const metaName = getAttr(node, 'name')?.trim().toLowerCase();
      if (metaName === 'robots' || metaName === 'googlebot') {
        const content = (getAttr(node, 'content') ?? '').toLowerCase();
        if (content.split(/[,\s]+/).includes('noindex')) {
          robotsNoIndex = true;
        }
      }
    }

    if (tag === 'link' && canonical === null) {
      const rel = (getAttr(node, 'rel') ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('canonical')) {
        const href = getAttr(node, 'href')?.trim();
        if (href) canonical = href;
      }
    }

    if (tag === 'h1' && !h1 && inBody) {
      h1 = collapseWhitespace(extractText(node));
    }

    const nextLandmark = detectLandmarkRole(node) ?? currentLandmark;
    const nextInBody = inBody || tag === 'body';
    const nextInChrome = inChromeSubtree || CHROME_TAGS.has(tag);
    const nextInteractive = tag === 'a' || tag === 'button' ? node : interactiveParent;

    const idVal = getAttr(node, 'id');
    if (idVal !== null && idVal.trim().length > 0) {
      const cleanId = idVal.trim();
      anchorSet.add(cleanId);
      idCounts.set(cleanId, (idCounts.get(cleanId) ?? 0) + 1);
    }

    if (tag === 'a') {
      const nameAttr = getAttr(node, 'name');
      if (nameAttr !== null && nameAttr.trim().length > 0) {
        anchorSet.add(nameAttr.trim());
      }

      const hrefAttr = getAttr(node, 'href');
      if (hrefAttr && !isExternalOrSpecialHref(hrefAttr)) {
        const resolved = resolveLocalPath(hrefAttr, options.route, basePath);
        if (resolved.escapedRoot) {
          traversalSet.add(hrefAttr.trim());
        } else if (resolved.outsideBasePath) {
          // Root-relative links outside a non-root basePath (e.g. /pricing from /docs) are out-of-mount.
        } else if (hasAttr(node, 'download') || isResourceExt(resolved.path, trackDownloads)) {
          assetSet.add(resolved.path);
        } else {
          // Strip .html/index.html for internal route reference tracking.
          let routeTarget = resolved.path;
          routeTarget = routeTarget.replace(/\/index\.html?$/i, '/').replace(/\.html?$/i, '');
          routeRefSet.add(routeTarget || '/');
        }
      }
    }

    if (tag === 'img') {
      const rawSrc = getAttr(node, 'src');
      let normalizedSrc = '(missing-src)';
      if (rawSrc && rawSrc.trim().length > 0) {
        if (rawSrc.trim().startsWith('data:')) {
          normalizedSrc = 'data:inline';
        } else if (/^(https?:)?\/\//i.test(rawSrc.trim())) {
          normalizedSrc = rawSrc.trim();
        } else {
          const resolved = resolveLocalPath(rawSrc, options.route, basePath);
          normalizedSrc = resolved.path;
          if (resolved.escapedRoot) {
            traversalSet.add(rawSrc.trim());
          } else if (!resolved.outsideBasePath) {
            assetSet.add(resolved.path);
          }
        }
      }

      const hasAltAttr = hasAttr(node, 'alt');
      const altValue = getAttr(node, 'alt');

      if (!hasAltAttr) {
        const fp = `a11y/img-alt-absent::${nextLandmark}::img::${normalizedSrc}`;
        incrementFingerprint(a11yFingerprints, fp);
      } else if (altValue !== null && altValue.trim() === '' && interactiveParent) {
        if (!hasOtherAccessibleName(interactiveParent, node)) {
          const fp = `a11y/img-alt-absent::${nextLandmark}::img::${normalizedSrc}`;
          incrementFingerprint(a11yFingerprints, fp);
        }
      }
    }

    for (const child of getChildNodes(node)) {
      walk(child, false, nextInChrome, nextLandmark, nextInteractive, nextInBody);
    }
  }

  walk(doc, false, false, 'document', null, false);

  const duplicateIds: string[] = [];
  for (const [id, count] of idCounts.entries()) {
    if (count > 1) {
      duplicateIds.push(id);
      for (let i = 1; i < count; i += 1) {
        incrementFingerprint(a11yFingerprints, `a11y/duplicate-id::document::element::${id}`);
      }
    }
  }

  const currentAnchors = [...anchorSet].sort(compareCodeUnits);
  const historicalAnchors: Record<string, HistoricalAnchorInit> = {};
  for (const anchor of currentAnchors) {
    historicalAnchors[anchor] = {
      firstSeen: timestamp,
      lastSeen: timestamp,
      status: 'active',
    };
  }

  const referencedAssets = [...assetSet].sort(compareCodeUnits);
  const referencedRoutes = [...routeRefSet].sort(compareCodeUnits);
  const traversalReferences = [...traversalSet].sort(compareCodeUnits);
  duplicateIds.sort(compareCodeUnits);

  const simHash = computeSimHash(bodyChunks.join(' '));

  return {
    sourceFile: options.sourceFile,
    contentHash: `sha256:${normalizedHash}`,
    simHash,
    title,
    h1,
    lang,
    canonical,
    robotsNoIndex,
    anchors: currentAnchors,
    currentAnchors,
    historicalAnchors,
    duplicateIds,
    assets: referencedAssets,
    referencedAssets,
    referencedRoutes,
    traversalReferences,
    a11yFingerprints,
    firstSeen: timestamp,
    lastSeen: timestamp,
    status: 'active',
  };
}
