const FNV_OFFSET_BASIS_64 = 0xcbf29ce484222325n;
const FNV_PRIME_64 = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function fnv1a64(token: string): bigint {
  let hash = FNV_OFFSET_BASIS_64;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= BigInt(token.charCodeAt(i));
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash;
}

function tokenizeBodyText(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return [];
  const words = normalized.split(' ').filter((w) => w.length >= 2);
  const shingles: string[] = [...words];

  // Add word bigrams so phrase reordering is captured more faithfully.
  for (let i = 0; i < words.length - 1; i += 1) {
    const first = words[i];
    const second = words[i + 1];
    if (first && second) {
      shingles.push(`${first} ${second}`);
    }
  }
  return shingles;
}

/**
 * Computes a deterministic 64-bit SimHash as a 16-character lowercase hex string.
 * Stored per route in manifest.json to power zero-AI fuzzy page-move matching.
 */
export function computeSimHash(bodyText: string): string {
  const tokens = tokenizeBodyText(bodyText);
  if (tokens.length === 0) {
    return '0000000000000000';
  }

  const weights = new Int32Array(64);
  for (const token of tokens) {
    const tokenHash = fnv1a64(token);
    for (let bit = 0; bit < 64; bit += 1) {
      const isSet = ((tokenHash >> BigInt(bit)) & 1n) === 1n;
      weights[bit] = (weights[bit] ?? 0) + (isSet ? 1 : -1);
    }
  }

  let fingerprint = 0n;
  for (let bit = 0; bit < 64; bit += 1) {
    if ((weights[bit] ?? 0) > 0) {
      fingerprint |= 1n << BigInt(bit);
    }
  }

  return fingerprint.toString(16).padStart(16, '0');
}
