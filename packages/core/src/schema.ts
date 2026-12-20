import { z } from 'zod';

export const SCHEMA_VERSION = 3 as const;
export const TOOL_VERSION = '0.2.1';

export const TrailingSlashModeSchema = z.enum([
  'preserve',
  'always',
  'never',
  'ignore',
]);
export type TrailingSlashMode = z.infer<typeof TrailingSlashModeSchema>;

export const SeveritySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type Severity = z.infer<typeof SeveritySchema>;

export const CategorySchema = z.enum([
  'preservation',
  'accessibility',
  'documentation',
  'discoverability',
]);
export type Category = z.infer<typeof CategorySchema>;

export const FindingStateSchema = z.enum([
  'new',
  'persisting-missing',
  'resolved',
  'legacy',
]);
export type FindingState = z.infer<typeof FindingStateSchema>;

export const ItemStatusSchema = z.enum(['active', 'missing', 'retired']);
export type ItemStatus = z.infer<typeof ItemStatusSchema>;

export const HistoricalAnchorRecordSchema = z.object({
  firstSeen: z.string().min(1),
  lastSeen: z.string().min(1),
  status: ItemStatusSchema,
  missingSince: z.string().min(1).optional(),
  retiredAt: z.string().min(1).optional(),
  retiredReason: z.string().min(1).optional(),
  aliasedTo: z.string().min(1).optional(),
});
export type HistoricalAnchorRecord = z.infer<typeof HistoricalAnchorRecordSchema>;

export const RetirementHistoryEntrySchema = z.object({
  action: z.enum(['retired', 'restored']),
  at: z.string().min(1),
  reason: z.string().min(1),
  by: z.string().min(1).optional(),
});
export type RetirementHistoryEntry = z.infer<typeof RetirementHistoryEntrySchema>;

export const RetirementRecordSchema = z.object({
  target: z.string().min(1),
  kind: z.enum(['route', 'anchor', 'resource']),
  status: z.enum(['gone', 'redirected']),
  reason: z.string().min(1),
  retiredAt: z.string().min(1),
  approvedBy: z.string().min(1).optional(),
  replacedBy: z.string().min(1).optional(),
  active: z.boolean().default(true),
  history: z.array(RetirementHistoryEntrySchema).default([]),
});
export type RetirementEntry = z.infer<typeof RetirementRecordSchema>;

export const RouteCollisionSchema = z.object({
  route: z.string().min(1),
  kind: z.enum(['exact', 'case-insensitive']),
  sourceFiles: z.array(z.string().min(1)),
});
export type RouteCollision = z.infer<typeof RouteCollisionSchema>;

export const ResourceEntrySchema = z.object({
  sourceFile: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  firstSeen: z.string().min(1),
  lastSeen: z.string().min(1),
  status: ItemStatusSchema,
  missingSince: z.string().min(1).optional(),
  retiredAt: z.string().min(1).optional(),
  retiredReason: z.string().min(1).optional(),
});
export type ResourceEntry = z.infer<typeof ResourceEntrySchema>;

export const RouteEntrySchema = z.object({
  firstSeen: z.string().min(1),
  lastSeen: z.string().min(1),
  status: ItemStatusSchema,
  missingSince: z.string().min(1).optional(),
  sourceFile: z.string().min(1),
  contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  simHash: z.string().regex(/^[a-f0-9]{16}$/),
  title: z.string(),
  h1: z.string(),
  lang: z.string().nullable(),
  canonical: z.string().nullable(),
  robotsNoIndex: z.boolean(),
  currentAnchors: z.array(z.string()),
  historicalAnchors: z.record(z.string(), HistoricalAnchorRecordSchema),
  referencedAssets: z.array(z.string()),
  referencedRoutes: z.array(z.string()).default([]),
  traversalReferences: z.array(z.string()).default([]),
  a11yFingerprints: z.record(z.string(), z.number().int().nonnegative()),
});
export type RouteEntry = z.infer<typeof RouteEntrySchema>;

export const HistoricalRedirectSchema = z.object({
  target: z.string().min(1),
  statusCode: z.number().int().min(300).max(399),
  firstSeen: z.string().min(1),
});
export type HistoricalRedirect = z.infer<typeof HistoricalRedirectSchema>;

export const ManifestSiteSchema = z.object({
  basePath: z.string().default('/'),
  trailingSlash: TrailingSlashModeSchema.default('preserve'),
});
export type ManifestSite = z.infer<typeof ManifestSiteSchema>;

export const ManifestSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  generatedAt: z.string().min(1),
  toolVersion: z.string().min(1),
  site: ManifestSiteSchema,
  routes: z.record(z.string(), RouteEntrySchema),
  resources: z.record(z.string(), ResourceEntrySchema).default({}),
  collisions: z.array(RouteCollisionSchema).default([]),
  historicalRedirects: z.record(z.string(), HistoricalRedirectSchema),
  retirements: z.record(z.string(), RetirementRecordSchema),
});
export type Manifest = z.infer<typeof ManifestSchema>;

// Legacy schemaVersion 2 schema retained strictly for read-time migration.
export const LegacyManifestV2Schema = z.object({
  schemaVersion: z.literal(2),
  generatedAt: z.string().min(1),
  toolVersion: z.string().min(1),
  site: ManifestSiteSchema,
  routes: z.record(
    z.string(),
    z.object({
      firstSeen: z.string().min(1),
      lastSeen: z.string().min(1),
      status: z.enum(['active', 'removed', 'retired']),
      sourceFile: z.string().min(1),
      contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      simHash: z.string().regex(/^[a-f0-9]{16}$/),
      title: z.string(),
      h1: z.string(),
      lang: z.string().nullable().default(null),
      canonical: z.string().nullable().default(null),
      robotsNoIndex: z.boolean().default(false),
      anchors: z.array(z.string()),
      duplicateIds: z.array(z.string()).default([]),
      assets: z.array(z.string()),
      a11yFingerprints: z.record(z.string(), z.number().int().nonnegative()),
    }),
  ),
  historicalRedirects: z.record(z.string(), HistoricalRedirectSchema).default({}),
  retirements: z
    .record(
      z.string(),
      z.object({
        status: z.enum(['gone', 'redirected']),
        reason: z.string().min(1),
        approvedBy: z.string().min(1).optional(),
        approvedAt: z.string().min(1),
        replacementRoute: z.string().min(1).optional(),
      }),
    )
    .default({}),
});
export type LegacyManifestV2 = z.infer<typeof LegacyManifestV2Schema>;

export const FindingLocationSchema = z.object({
  file: z.string().nullable(),
  selector: z.string().nullable(),
  line: z.number().int().positive().nullable(),
});
export type FindingLocation = z.infer<typeof FindingLocationSchema>;

export const FindingSuggestionSchema = z.object({
  confidence: z.enum(['high', 'medium', 'manual']),
  score: z.number().min(0).max(1).nullable(),
  matchReason: z.enum(['exact-content-hash', 'fuzzy-similarity', 'manual']).default('manual'),
  candidateRoute: z.string().nullable(),
  candidateAnchor: z.string().nullable(),
  action: z.string().min(1),
  snippetFormat: z.enum(['netlify-redirects', 'html', 'cli']).nullable(),
  snippet: z.string().nullable(),
});
export type FindingSuggestion = z.infer<typeof FindingSuggestionSchema>;

export const FindingSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  category: CategorySchema,
  severity: SeveritySchema,
  state: FindingStateSchema,
  route: z.string().min(1),
  location: FindingLocationSchema,
  summary: z.string().min(1),
  affectedUsers: z.array(z.string()),
  evidence: z.record(z.string(), z.unknown()),
  suggestion: FindingSuggestionSchema,
  validationStep: z.string().min(1),
});
export type Finding = z.infer<typeof FindingSchema>;

export const DEFAULT_DOWNLOAD_EXTENSIONS = [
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
] as const;

export const DEFAULT_RESOURCE_EXTENSIONS = [
  ...DEFAULT_DOWNLOAD_EXTENSIONS,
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

export const ConfigSchema = z.object({
  site: z
    .object({
      basePath: z.string().default('/'),
      trailingSlash: TrailingSlashModeSchema.default('preserve'),
      ignoreRoutes: z.array(z.string()).default(['/404*']),
    })
    .default({
      basePath: '/',
      trailingSlash: 'preserve',
      ignoreRoutes: ['/404*'],
    }),
  modules: z
    .object({
      preservation: z
        .object({
          enabled: z.boolean().default(true),
          trackAnchors: z.boolean().default(true),
          trackDownloads: z
            .array(z.string())
            .default([...DEFAULT_RESOURCE_EXTENSIONS]),
          fuzzyMatchThreshold: z.number().min(0).max(1).default(0.65),
        })
        .default({
          enabled: true,
          trackAnchors: true,
          trackDownloads: [...DEFAULT_RESOURCE_EXTENSIONS],
          fuzzyMatchThreshold: 0.65,
        }),
      accessibility: z
        .object({
          tier1Static: z.boolean().default(true),
        })
        .default({
          tier1Static: true,
        }),
    })
    .default({
      preservation: {
        enabled: true,
        trackAnchors: true,
        trackDownloads: [...DEFAULT_RESOURCE_EXTENSIONS],
        fuzzyMatchThreshold: 0.65,
      },
      accessibility: {
        tier1Static: true,
      },
    }),
  policy: z
    .object({
      mode: z.enum(['regressions-only', 'strict']).default('regressions-only'),
      failOn: z.array(SeveritySchema).default(['critical', 'high']),
      warnOn: z.array(SeveritySchema).default(['medium', 'low']),
    })
    .default({
      mode: 'regressions-only',
      failOn: ['critical', 'high'],
      warnOn: ['medium', 'low'],
    }),
});
export type Config = z.infer<typeof ConfigSchema>;

export const DEFAULT_CONFIG: Config = ConfigSchema.parse({});

export interface CompareSummary {
  baselineRoutes: number;
  baselineAnchors: number;
  baselineResources: number;
  candidateRoutes: number;
  candidateAnchors: number;
  candidateResources: number;
  totalNew: number;
  blockingCount: number;
  warningCount: number;
  persistingMissingCount: number;
  resolvedCount: number;
  legacyIgnoredCount: number;
  retiredCount: number;
  collisionCount: number;
  bySeverity: Record<Severity, number>;
  byRule: Record<string, number>;
  byCategory: Record<Category, number>;
  exitCode: 0 | 1;
  passed: boolean;
}

export interface CompareResult {
  toolVersion: string;
  generatedAt: string;
  baselineLabel: string;
  candidateLabel: string;
  site: ManifestSite;
  policy: Config['policy'];
  findings: Finding[];
  summary: CompareSummary;
}
