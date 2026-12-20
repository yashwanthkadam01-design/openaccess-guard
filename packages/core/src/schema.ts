import { z } from 'zod';

export const SCHEMA_VERSION = 2 as const;
export const TOOL_VERSION = '0.2.0';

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

export const FindingStateSchema = z.enum(['new', 'resolved', 'legacy']);
export type FindingState = z.infer<typeof FindingStateSchema>;

export const RouteStatusSchema = z.enum(['active', 'removed', 'retired']);
export type RouteStatus = z.infer<typeof RouteStatusSchema>;

export const RetirementSchema = z.object({
  status: z.enum(['gone', 'redirected']),
  reason: z.string().min(1, 'Retirement reason cannot be empty.'),
  approvedBy: z.string().min(1).optional(),
  approvedAt: z.string().min(1),
  replacementRoute: z.string().min(1).optional(),
});
export type RetirementEntry = z.infer<typeof RetirementSchema>;

export const RouteEntrySchema = z.object({
  firstSeen: z.string().min(1),
  lastSeen: z.string().min(1),
  status: RouteStatusSchema,
  sourceFile: z.string().min(1),
  contentHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  simHash: z.string().regex(/^[a-f0-9]{16}$/),
  title: z.string(),
  h1: z.string(),
  lang: z.string().nullable(),
  canonical: z.string().nullable(),
  robotsNoIndex: z.boolean(),
  anchors: z.array(z.string()),
  duplicateIds: z.array(z.string()),
  assets: z.array(z.string()),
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
  historicalRedirects: z.record(z.string(), HistoricalRedirectSchema),
  retirements: z.record(z.string(), RetirementSchema),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export const FindingLocationSchema = z.object({
  file: z.string().nullable(),
  selector: z.string().nullable(),
  line: z.number().int().positive().nullable(),
});
export type FindingLocation = z.infer<typeof FindingLocationSchema>;

export const FindingSuggestionSchema = z.object({
  confidence: z.enum(['high', 'medium', 'manual']),
  score: z.number().min(0).max(1).nullable(),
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
  '.zip',
  '.csv',
  '.docx',
  '.xlsx',
  '.epub',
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
            .default([...DEFAULT_DOWNLOAD_EXTENSIONS]),
          fuzzyMatchThreshold: z.number().min(0).max(1).default(0.65),
        })
        .default({
          enabled: true,
          trackAnchors: true,
          trackDownloads: [...DEFAULT_DOWNLOAD_EXTENSIONS],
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
        trackDownloads: [...DEFAULT_DOWNLOAD_EXTENSIONS],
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
  candidateRoutes: number;
  candidateAnchors: number;
  totalNew: number;
  blockingCount: number;
  warningCount: number;
  resolvedCount: number;
  legacyIgnoredCount: number;
  retiredCount: number;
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
