import type { RouteEntry } from './schema.js';

export interface ReplacementMatch {
  candidateRoute: string;
  score: number;
  confidence: 'high' | 'medium';
  breakdown: {
    path: number;
    titleH1: number;
    content: number;
  };
}

export interface AnchorMatch {
  candidateAnchor: string;
  score: number;
  confidence: 'high' | 'medium';
}

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'index',
  'html',
  'page',
  'docs',
  'doc',
]);

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function tokenizePath(route: string): Set<string> {
  const decoded = safeDecode(route).toLowerCase();
  const tokens = decoded
    .split(/[/\-_.\s]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t));
  return new Set(tokens);
}

export function pathJaccardSimilarity(a: string, b: string): number {
  const setA = tokenizePath(a);
  const setB = tokenizePath(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function buildBigrams(text: string): Map<string, number> {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const map = new Map<string, number>();
  if (normalized.length === 0) return map;
  if (normalized.length === 1) {
    map.set(normalized, 1);
    return map;
  }

  for (let i = 0; i < normalized.length - 1; i += 1) {
    const gram = normalized.slice(i, i + 2);
    map.set(gram, (map.get(gram) ?? 0) + 1);
  }
  return map;
}

/**
 * Sorensen-Dice coefficient over character bigrams (handles minor renames & punctuation).
 */
export function diceSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA.length === 0 && normB.length === 0) return 0;
  if (normA === normB) return 1;

  const gramsA = buildBigrams(normA);
  const gramsB = buildBigrams(normB);

  let sizeA = 0;
  let sizeB = 0;
  let overlap = 0;

  for (const count of gramsA.values()) sizeA += count;
  for (const count of gramsB.values()) sizeB += count;

  for (const [gram, countA] of gramsA.entries()) {
    const countB = gramsB.get(gram);
    if (countB !== undefined) {
      overlap += Math.min(countA, countB);
    }
  }

  const total = sizeA + sizeB;
  return total === 0 ? 0 : (2 * overlap) / total;
}

function popcountBigInt64(value: bigint): number {
  let count = 0;
  let v = value & 0xffffffffffffffffn;
  while (v !== 0n) {
    v &= v - 1n;
    count += 1;
  }
  return count;
}

export function simHashHammingDistance(hexA: string, hexB: string): number {
  const a = BigInt(`0x${hexA}`);
  const b = BigInt(`0x${hexB}`);
  return popcountBigInt64(a ^ b);
}

export function simHashSimilarity(hexA: string, hexB: string): number {
  if (!/^[a-f0-9]{16}$/i.test(hexA) || !/^[a-f0-9]{16}$/i.test(hexB)) {
    return 0;
  }
  const distance = simHashHammingDistance(hexA, hexB);
  return Math.max(0, Math.min(1, 1 - distance / 64));
}

function combineTitleAndH1(entry: Pick<RouteEntry, 'title' | 'h1'>): string {
  const parts = [entry.title.trim(), entry.h1.trim()].filter(Boolean);
  return parts.join(' ');
}

function roundScore(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Deterministic zero-AI replacement page matcher.
 * Score = 0.35 * pathJaccard + 0.30 * titleH1Dice + 0.35 * simHashSimilarity
 */
export function findBestReplacement(
  removedRoute: string,
  removedEntry: RouteEntry,
  candidates: ReadonlyArray<readonly [string, RouteEntry]>,
  threshold = 0.65,
): ReplacementMatch | null {
  let best: ReplacementMatch | null = null;
  const removedHeading = combineTitleAndH1(removedEntry);

  for (const [candidateRoute, candidateEntry] of candidates) {
    // Do not suggest generic homepage catch-alls as replacements for nested pages.
    if (candidateRoute === '/' && removedRoute.split('/').filter(Boolean).length >= 2) {
      continue;
    }

    const pathScore = pathJaccardSimilarity(removedRoute, candidateRoute);
    const titleScore = diceSimilarity(removedHeading, combineTitleAndH1(candidateEntry));
    const contentScore = simHashSimilarity(removedEntry.simHash, candidateEntry.simHash);

    const combined = 0.35 * pathScore + 0.3 * titleScore + 0.35 * contentScore;
    if (combined < threshold) continue;

    if (!best || combined > best.score || (combined === best.score && candidateRoute < best.candidateRoute)) {
      best = {
        candidateRoute,
        score: roundScore(combined),
        confidence: combined >= 0.82 ? 'high' : 'medium',
        breakdown: {
          path: roundScore(pathScore),
          titleH1: roundScore(titleScore),
          content: roundScore(contentScore),
        },
      };
    }
  }

  return best;
}

export function findBestAnchorReplacement(
  removedAnchor: string,
  candidateAnchors: readonly string[],
  threshold = 0.55,
): AnchorMatch | null {
  let best: AnchorMatch | null = null;
  const normalizedTarget = removedAnchor.toLowerCase().replace(/[-_]+/g, ' ');

  for (const candidateAnchor of candidateAnchors) {
    const normalizedCand = candidateAnchor.toLowerCase().replace(/[-_]+/g, ' ');
    const score = diceSimilarity(normalizedTarget, normalizedCand);
    if (score < threshold) continue;

    if (!best || score > best.score || (score === best.score && candidateAnchor < best.candidateAnchor)) {
      best = {
        candidateAnchor,
        score: roundScore(score),
        confidence: score >= 0.8 ? 'high' : 'medium',
      };
    }
  }

  return best;
}
