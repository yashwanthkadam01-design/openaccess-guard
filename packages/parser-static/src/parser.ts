import { parse, type DefaultTreeAdapterMap } from 'parse5';
import { sha256Hex } from './hash.js';
import { computeSimHash } from './simhash.js';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
type TextNode = DefaultTreeAdapterMap['textNode'];

/**
 * Tags whose descendants must NEVER be scanned for real anchors, links, images, or body text.
 * (HTML5 template content lives in an inert document fragment; script/style/noscript are non-rendered.)
 */
const IGNORED_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'template']);

/** Layout chrome excluded from SimHash so navbar/footer edits don't hurt page-move similarity. */
const CHROME_TAGS = new Set(['nav', 'header', 'footer', 'script', 'style', 'noscript', 'template']);

const LANDMARK_TAGS = new Set(['main', 'article', 'section', 'header', 'footer', 'nav', 'aside', 'form']);

const DEFAULT_DOWNLOAD_EXTENSIONS = [
  '.pdf',
  '.zip',
  '.csv',
  '.docx',
  '.xlsx',
  '.epub',
] as const;

export interface ParseHtmlOptions {
  route: string;
  sourceFile: string;
  trackDownloads?: readonly string[];
  computeHash?: (html: string) => string;
  timestamp?: string;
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
  anchors: string[];
  duplicateIds: string[];
  assets: string[];
  a11yFingerprints: Record<string, number>;
  firstSeen: string;
  lastSeen: string;
  status: 'active';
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

function normalizeAssetSrc(rawSrc: string, route: string): string {
  const trimmed = rawSrc.trim();
  if (!trimmed) return '(empty-src)';
  if (trimmed.startsWith('data:')) return 'data:inline';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return trimmed;

  const withoutHash = trimmed.split('#')[0] ?? trimmed;
  const withoutQuery = withoutHash.split('?')[0] ?? withoutHash;

  if (withoutQuery.startsWith('/')) {
    return withoutQuery.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  }

  // Resolve relative asset path against the page's route directory.
  const baseDir = route.endsWith('/')
    ? route
    : route.slice(0, route.lastIndexOf('/') + 1) || '/';
  const combined = `${baseDir}${withoutQuery}`.replace(/\\/g, '/');
  const stack: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return `/${stack.join('/')}`;
}

function isDownloadHref(rawHref: string, extensions: readonly string[]): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('mailto:') || trimmed.startsWith('tel:') || trimmed.startsWith('javascript:')) {
    return false;
  }
  const clean = (trimmed.split('#')[0]?.split('?')[0] ?? '').toLowerCase();
  return extensions.some((ext) => clean.endsWith(ext.toLowerCase()));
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
        return;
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
 * Parses HTML with parse5 (HTML5 spec-compliant) and extracts preservation anchors,
 * discoverability metadata, download references, 64-bit SimHash, and Tier 1 a11y fingerprints.
 */
export function parseStaticHtml(html: string, options: ParseHtmlOptions): ParsedPageData {
  const doc = parse(html);
  const trackDownloads = options.trackDownloads ?? DEFAULT_DOWNLOAD_EXTENSIONS;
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

    // Never descend into inert <template> content or raw <script>/<style>/<noscript>.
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
    const nextInteractive =
      tag === 'a' || tag === 'button' ? node : interactiveParent;

    // Collect HTML5 case-sensitive `id` attributes (and track duplicate IDs).
    const idVal = getAttr(node, 'id');
    if (idVal !== null && idVal.trim().length > 0) {
      const cleanId = idVal.trim();
      anchorSet.add(cleanId);
      idCounts.set(cleanId, (idCounts.get(cleanId) ?? 0) + 1);
    }

    // Legacy `<a name="...">` named anchors (case-sensitive).
    if (tag === 'a') {
      const nameAttr = getAttr(node, 'name');
      if (nameAttr !== null && nameAttr.trim().length > 0) {
        anchorSet.add(nameAttr.trim());
      }

      const hrefAttr = getAttr(node, 'href');
      if (hrefAttr && (hasAttr(node, 'download') || isDownloadHref(hrefAttr, trackDownloads))) {
        if (!/^data:/i.test(hrefAttr.trim())) {
          assetSet.add(normalizeAssetSrc(hrefAttr, options.route));
        }
      }
    }

    if (tag === 'img') {
      const rawSrc = getAttr(node, 'src');
      const normalizedSrc = rawSrc ? normalizeAssetSrc(rawSrc, options.route) : '(missing-src)';
      if (rawSrc && !rawSrc.trim().startsWith('data:')) {
        assetSet.add(normalizedSrc);
      }

      const hasAltAttr = hasAttr(node, 'alt');
      const altValue = getAttr(node, 'alt');

      if (!hasAltAttr) {
        // Missing alt attribute is always flagged.
        const fp = `a11y/img-alt-absent::${nextLandmark}::img::${normalizedSrc}`;
        incrementFingerprint(a11yFingerprints, fp);
      } else if (altValue !== null && altValue.trim() === '' && interactiveParent) {
        // Decorative alt="" is valid EXCEPT when the image is the sole content of an interactive link/button.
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

  const compareStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const anchors = [...anchorSet].sort(compareStr);
  const assets = [...assetSet].sort(compareStr);
  duplicateIds.sort(compareStr);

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
    anchors,
    duplicateIds,
    assets,
    a11yFingerprints,
    firstSeen: timestamp,
    lastSeen: timestamp,
    status: 'active',
  };
}
