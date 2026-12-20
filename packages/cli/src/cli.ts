import {
  DEFAULT_CONFIG,
  EXIT_CODES,
  OperationalError,
  SeveritySchema,
  TOOL_VERSION,
  TrailingSlashModeSchema,
  assertDistinctOutputPath,
  assertRegularWritableDestination,
  compareManifests,
  createSnapshot,
  isManifestFile,
  mergeManifest,
  normalizeBasePath,
  readManifest,
  restoreTargetInManifest,
  retireTargetInManifest,
  writeFileAtomic,
  writeManifest,
  type Config,
  type ManifestSite,
  type Severity,
  type TrailingSlashMode,
} from '@openaccess-guard/core';
import { formatJsonReport, formatTerminalReport } from '@openaccess-guard/reporters';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  isTTY?: boolean;
  env?: Record<string, string | undefined>;
}

const HELP_TEXT = `OpenAccess Guard v${TOOL_VERSION}
Keep public knowledge reachable through every release.

Usage:
  openaccess-guard snapshot <dir> [--merge <manifest>] --out <manifest> [options]
  openaccess-guard compare <baseline> <candidate> [--format terminal|json] [--out <file>] [options]
  openaccess-guard retire <target> --manifest <file> --reason "<text>" [--by <user>] [--replaced-by <target>]
  openaccess-guard restore <target> --manifest <file> --reason "<text>" [--by <user>]

Options:
  --base-path <path>          Site base path prefix (default: "/", or inherited from manifest)
  --trailing-slash <mode>     preserve | always | never | ignore (default: "preserve", or inherited)
  --allow-config-mismatch     Allow explicit flags that differ from a saved manifest's site config
  --fail-on <severities>      Comma-separated severities that exit 1 (default: "critical,high")
  --strict                    Report legacy accessibility barriers as well as new regressions
  --format <fmt>              Output format for compare: terminal | json (default: "terminal")
  --out <file>                Output file path
  --merge <manifest>          Merge snapshot into an existing manifest (keeps V1->V2->V3 history)
  --manifest <file>           Manifest file path for retire/restore commands
  --reason <text>             Explanation for retiring or restoring a target
  --replaced-by <target>      Active replacement route/anchor/resource for retire (marks redirected)
  --status <gone|redirected>  Retirement status when --replaced-by is omitted (default: "gone")
  --by <name>                 Approver name for retire/restore history
  -h, --help                  Show this help text
  -v, --version               Show CLI version

Exit codes:
  0  Passed (no blocking regressions)
  1  Blocking regressions detected
  2  Operational or input error
`;

interface ParsedFlags {
  positionals: string[];
  flags: Map<string, string>;
}

const KNOWN_BOOLEAN_FLAGS = new Set([
  'help',
  'version',
  'strict',
  'allow-config-mismatch',
]);

const KNOWN_VALUE_FLAGS = new Set([
  'out',
  'merge',
  'manifest',
  'reason',
  'by',
  'format',
  'base-path',
  'trailing-slash',
  'status',
  'replaced-by',
  'fail-on',
]);

const COMMAND_ALLOWED_FLAGS: Record<string, ReadonlySet<string>> = {
  snapshot: new Set(['out', 'merge', 'base-path', 'trailing-slash', 'allow-config-mismatch', 'help', 'version']),
  compare: new Set(['format', 'out', 'base-path', 'trailing-slash', 'allow-config-mismatch', 'fail-on', 'strict', 'help', 'version']),
  retire: new Set(['manifest', 'reason', 'by', 'replaced-by', 'status', 'help', 'version']),
  restore: new Set(['manifest', 'reason', 'by', 'help', 'version']),
};

const COMMAND_POSITIONAL_COUNTS: Record<string, number> = {
  snapshot: 2,
  compare: 3,
  retire: 2,
  restore: 2,
};

function parseBooleanLiteral(flagName: string, raw: string): 'true' | 'false' {
  const lower = raw.toLowerCase();
  if (lower === 'true' || lower === 'false') {
    return lower;
  }
  throw new OperationalError({
    code: 'INVALID_ARGS',
    whatFailed: `Invalid boolean value "${raw}" for "--${flagName}".`,
    where: `--${flagName}`,
    nextStep: `Pass "--${flagName}" alone, "--${flagName}=true", or "--${flagName}=false".`,
  });
}

function getBooleanFlag(flags: Map<string, string>, key: string): boolean {
  return flags.get(key) === 'true';
}

function validateNonBlankFlagValue(flagName: string, value: string): string {
  if (value.trim().length === 0) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: `Flag "--${flagName}" cannot be empty or whitespace-only.`,
      where: `--${flagName}`,
      nextStep: `Provide a non-empty value for --${flagName}.`,
    });
  }
  return value;
}

function parseArgv(argv: readonly string[]): ParsedFlags {
  const positionals: string[] = [];
  const flags = new Map<string, string>();

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token === '-h' || token === '--help') {
      flags.set('help', 'true');
      continue;
    }
    if (token === '-v' || token === '--version') {
      flags.set('version', 'true');
      continue;
    }

    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const value = token.slice(eqIdx + 1);
        if (!key) {
          throw new OperationalError({
            code: 'INVALID_ARGS',
            whatFailed: `Malformed flag "${token}".`,
            where: 'CLI arguments',
            nextStep: 'Run `openaccess-guard --help` to see supported options.',
          });
        }
        if (KNOWN_BOOLEAN_FLAGS.has(key)) {
          flags.set(key, parseBooleanLiteral(key, value));
          continue;
        }
        if (!KNOWN_VALUE_FLAGS.has(key)) {
          throw new OperationalError({
            code: 'INVALID_ARGS',
            whatFailed: `Unknown flag "--${key}".`,
            where: 'CLI arguments',
            nextStep: 'Run `openaccess-guard --help` to see supported options.',
          });
        }
        flags.set(key, validateNonBlankFlagValue(key, value));
        continue;
      }

      const key = token.slice(2);
      if (!key) {
        throw new OperationalError({
          code: 'INVALID_ARGS',
          whatFailed: 'Malformed empty flag "--".',
          where: 'CLI arguments',
          nextStep: 'Run `openaccess-guard --help` to see supported options.',
        });
      }
      if (KNOWN_BOOLEAN_FLAGS.has(key)) {
        const next = argv[i + 1];
        if (next !== undefined && (next.toLowerCase() === 'true' || next.toLowerCase() === 'false')) {
          flags.set(key, next.toLowerCase());
          i += 1;
        } else {
          flags.set(key, 'true');
        }
        continue;
      }
      if (!KNOWN_VALUE_FLAGS.has(key)) {
        throw new OperationalError({
          code: 'INVALID_ARGS',
          whatFailed: `Unknown flag "--${key}".`,
          where: 'CLI arguments',
          nextStep: 'Run `openaccess-guard --help` to see supported options.',
        });
      }

      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new OperationalError({
          code: 'INVALID_ARGS',
          whatFailed: `Flag "--${key}" requires a value.`,
          where: 'CLI arguments',
          nextStep: `Provide a value after --${key}, or run \`openaccess-guard --help\`.`,
        });
      }
      flags.set(key, validateNonBlankFlagValue(key, next));
      i += 1;
      continue;
    }

    if (token.startsWith('-') && token.length > 1) {
      throw new OperationalError({
        code: 'INVALID_ARGS',
        whatFailed: `Unknown short flag "${token}".`,
        where: 'CLI arguments',
        nextStep: 'Use full flags (or -h / -v). Run `openaccess-guard --help` for usage.',
      });
    }

    positionals.push(token);
  }

  return { positionals, flags };
}

function validateCommandInvocation(
  command: string,
  positionals: string[],
  flags: Map<string, string>,
): void {
  const allowed = COMMAND_ALLOWED_FLAGS[command];
  if (!allowed) return;

  for (const key of flags.keys()) {
    if (!allowed.has(key)) {
      throw new OperationalError({
        code: 'INVALID_ARGS',
        whatFailed: `Flag "--${key}" is not supported by the "${command}" command.`,
        where: `openaccess-guard ${command}`,
        nextStep: 'Run `openaccess-guard --help` to see which flags belong to each command.',
      });
    }
  }

  const expectedCount = COMMAND_POSITIONAL_COUNTS[command];
  if (expectedCount !== undefined && positionals.length > expectedCount) {
    const extras = positionals.slice(expectedCount).join(' ');
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: `Unexpected extra positional argument(s) for "${command}": ${extras}.`,
      where: `openaccess-guard ${command}`,
      nextStep: 'Run `openaccess-guard --help` to check the expected arguments.',
    });
  }
}

function parseTrailingSlashFlag(raw: string | undefined): TrailingSlashMode {
  if (!raw) return 'preserve';
  const parsed = TrailingSlashModeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: `Invalid --trailing-slash mode "${raw}".`,
      where: '--trailing-slash',
      nextStep: 'Use one of: preserve, always, never, ignore.',
    });
  }
  return parsed.data;
}

function parseFailOnFlag(raw: string | undefined): Severity[] {
  if (!raw) return [...DEFAULT_CONFIG.policy.failOn];
  const parts = raw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Flag --fail-on cannot be empty.',
      where: '--fail-on',
      nextStep: 'Pass one or more of: critical, high, medium, low (comma-separated).',
    });
  }
  const severities: Severity[] = [];
  for (const part of parts) {
    const parsed = SeveritySchema.safeParse(part);
    if (!parsed.success) {
      throw new OperationalError({
        code: 'INVALID_ARGS',
        whatFailed: `Invalid severity "${part}" in --fail-on.`,
        where: '--fail-on',
        nextStep: 'Use comma-separated values from: critical, high, medium, low.',
      });
    }
    if (!severities.includes(parsed.data)) {
      severities.push(parsed.data);
    }
  }
  return severities;
}

/**
 * Resolves effective site config by inheriting basePath/trailingSlash from a saved manifest
 * unless explicitly supplied. Explicit conflicts fail with exit code 2 unless overridden.
 */
function resolveEffectiveSiteConfig(
  manifestSite: ManifestSite | undefined,
  manifestLabel: string | undefined,
  flags: Map<string, string>,
): ManifestSite {
  const hasExplicitBasePath = flags.has('base-path');
  const hasExplicitTrailingSlash = flags.has('trailing-slash');
  const allowMismatch = getBooleanFlag(flags, 'allow-config-mismatch');

  const explicitBasePath = hasExplicitBasePath
    ? normalizeBasePath(flags.get('base-path') ?? '/')
    : undefined;
  const explicitTrailingSlash = hasExplicitTrailingSlash
    ? parseTrailingSlashFlag(flags.get('trailing-slash'))
    : undefined;

  if (!manifestSite) {
    return {
      basePath: explicitBasePath ?? '/',
      trailingSlash: explicitTrailingSlash ?? 'preserve',
    };
  }

  const savedBasePath = normalizeBasePath(manifestSite.basePath);
  const savedTrailingSlash = manifestSite.trailingSlash;

  if (!allowMismatch) {
    if (explicitBasePath !== undefined && explicitBasePath !== savedBasePath) {
      throw new OperationalError({
        code: 'CONFIG_MISMATCH',
        whatFailed: `Explicit --base-path "${explicitBasePath}" conflicts with saved manifest basePath "${savedBasePath}".`,
        where: manifestLabel ?? 'manifest.json',
        nextStep: `Omit --base-path to inherit "${savedBasePath}", regenerate the manifest with "${explicitBasePath}", or pass --allow-config-mismatch.`,
      });
    }
    if (explicitTrailingSlash !== undefined && explicitTrailingSlash !== savedTrailingSlash) {
      throw new OperationalError({
        code: 'CONFIG_MISMATCH',
        whatFailed: `Explicit --trailing-slash "${explicitTrailingSlash}" conflicts with saved manifest trailingSlash "${savedTrailingSlash}".`,
        where: manifestLabel ?? 'manifest.json',
        nextStep: `Omit --trailing-slash to inherit "${savedTrailingSlash}", regenerate the manifest with "${explicitTrailingSlash}", or pass --allow-config-mismatch.`,
      });
    }
  }

  return {
    basePath: explicitBasePath ?? savedBasePath,
    trailingSlash: explicitTrailingSlash ?? savedTrailingSlash,
  };
}

function buildConfig(
  site: ManifestSite,
  options: { failOn?: Severity[]; strict?: boolean } = {},
): Config {
  return {
    ...DEFAULT_CONFIG,
    site: {
      ...DEFAULT_CONFIG.site,
      basePath: site.basePath,
      trailingSlash: site.trailingSlash,
    },
    policy: {
      ...DEFAULT_CONFIG.policy,
      mode: options.strict ? 'strict' : DEFAULT_CONFIG.policy.mode,
      failOn: options.failOn ?? [...DEFAULT_CONFIG.policy.failOn],
    },
  };
}

async function handleSnapshot(positionals: string[], flags: Map<string, string>, io: CliIo): Promise<number> {
  const buildDir = positionals[1];
  const outFile = flags.get('out');

  if (!buildDir) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing build directory argument for snapshot command.',
      where: 'openaccess-guard snapshot <dir> --out <manifest>',
      nextStep: 'Pass the static build directory, e.g. `openaccess-guard snapshot ./dist --out .openaccess-guard/manifest.json`.',
    });
  }

  if (!outFile) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing required --out <manifest> flag.',
      where: 'openaccess-guard snapshot',
      nextStep: 'Add `--out .openaccess-guard/manifest.json` to specify where to write the manifest.',
    });
  }

  await assertDistinctOutputPath(buildDir, outFile, 'build directory');
  await assertRegularWritableDestination(outFile);

  const mergePath = flags.get('merge');
  const previousManifest = mergePath ? await readManifest(mergePath) : undefined;
  const site = resolveEffectiveSiteConfig(previousManifest?.site, mergePath, flags);
  const config = buildConfig(site);

  const { manifest: freshSnapshot, stats } = await createSnapshot(buildDir, {
    basePath: site.basePath,
    trailingSlash: site.trailingSlash,
    config,
    ...(previousManifest ? { previousManifest } : {}),
  });

  const finalManifest = previousManifest
    ? mergeManifest(previousManifest, freshSnapshot)
    : freshSnapshot;

  await writeManifest(outFile, finalManifest);

  const totalRoutes = Object.keys(finalManifest.routes).length;
  const activeRoutes = Object.values(finalManifest.routes).filter((r) => r.status === 'active').length;
  const activeResources = Object.values(finalManifest.resources).filter((r) => r.status === 'active').length;
  const retiredCount = Object.values(finalManifest.retirements).filter((r) => r.active).length;
  const collisionNote =
    stats.collisionCount > 0 ? `, ${stats.collisionCount} route collision warning(s)` : '';

  io.stdout(
    `Saved manifest to ${outFile} (${activeRoutes} active / ${totalRoutes} tracked routes, ${activeResources} resources, ${retiredCount} retired${collisionNote}; parsed ${stats.parsedFiles}, cached ${stats.reusedFromCache}).\n`,
  );
  return EXIT_CODES.PASS;
}

async function handleCompare(positionals: string[], flags: Map<string, string>, io: CliIo): Promise<number> {
  const baselineArg = positionals[1];
  const candidateArg = positionals[2];

  if (!baselineArg || !candidateArg) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Compare requires both a baseline (folder or manifest.json) and a candidate folder.',
      where: 'openaccess-guard compare <baseline> <candidate>',
      nextStep: 'Example: `openaccess-guard compare ./before ./after` or `openaccess-guard compare .openaccess-guard/manifest.json ./dist`.',
    });
  }

  const format = flags.get('format') ?? 'terminal';
  if (format !== 'terminal' && format !== 'json') {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: `Unsupported output format "${format}".`,
      where: '--format',
      nextStep: 'Use `--format terminal` or `--format json`.',
    });
  }

  const outFile = flags.get('out');
  if (outFile) {
    // Reject path/symlink/hard-link collisions and non-regular destinations before reading or writing.
    await assertDistinctOutputPath(baselineArg, outFile, 'baseline');
    await assertDistinctOutputPath(candidateArg, outFile, 'candidate');
    await assertRegularWritableDestination(outFile);
  }

  const failOn = parseFailOnFlag(flags.get('fail-on'));
  const strict = getBooleanFlag(flags, 'strict');

  const baselineIsManifest = await isManifestFile(baselineArg);
  const baselineLoaded = baselineIsManifest ? await readManifest(baselineArg) : undefined;
  const site = resolveEffectiveSiteConfig(baselineLoaded?.site, baselineArg, flags);
  const config = buildConfig(site, { failOn, strict });

  const baselineManifest = baselineLoaded
    ? baselineLoaded
    : (await createSnapshot(baselineArg, { basePath: site.basePath, trailingSlash: site.trailingSlash, config })).manifest;

  const { manifest: candidateManifest } = await createSnapshot(candidateArg, {
    basePath: site.basePath,
    trailingSlash: site.trailingSlash,
    config,
    previousManifest: baselineManifest,
  });

  const result = compareManifests(baselineManifest, candidateManifest, {
    baselineLabel: baselineArg,
    candidateLabel: candidateArg,
    config,
  });

  const env = io.env ?? process.env;
  const allowColor = Boolean(io.isTTY) && !env['NO_COLOR'];
  const rendered =
    format === 'json'
      ? formatJsonReport(result)
      : formatTerminalReport(result, { color: allowColor });

  if (outFile) {
    await writeFileAtomic(outFile, rendered);
  }

  // Always write clean report directly to stdout (zero noise in --format json mode).
  io.stdout(rendered);
  return result.summary.exitCode;
}

async function handleRetire(positionals: string[], flags: Map<string, string>, io: CliIo): Promise<number> {
  const target = positionals[1];
  const manifestPath = flags.get('manifest');
  const reason = flags.get('reason');
  const approvedBy = flags.get('by');
  const replacedBy = flags.get('replaced-by');
  const statusRaw = flags.get('status') ?? (replacedBy ? 'redirected' : 'gone');

  if (!target) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing target argument for retire command.',
      where: 'openaccess-guard retire <target> --manifest <file> --reason "<text>"',
      nextStep: 'Pass the route, anchor, or resource to retire, e.g. `/events/2024-summit/`.',
    });
  }

  if (!manifestPath) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing required --manifest <file> flag.',
      where: 'openaccess-guard retire',
      nextStep: 'Specify the manifest file with `--manifest .openaccess-guard/manifest.json`.',
    });
  }

  if (reason === undefined) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing required --reason "<text>" flag.',
      where: 'openaccess-guard retire',
      nextStep: 'Provide a clear reason, e.g. `--reason "Archived 2024 summit page"`.',
    });
  }

  if (statusRaw !== 'gone' && statusRaw !== 'redirected') {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: `Invalid --status "${statusRaw}".`,
      where: '--status',
      nextStep: 'Use `--status gone` or `--status redirected`.',
    });
  }

  const manifest = await readManifest(manifestPath);
  const updated = retireTargetInManifest(manifest, target, {
    reason,
    status: statusRaw,
    ...(approvedBy ? { approvedBy } : {}),
    ...(replacedBy ? { replacedBy } : {}),
  });
  await writeManifest(manifestPath, updated);

  const suffix = replacedBy ? ` -> ${replacedBy}` : '';
  io.stdout(`Retired "${target}" in ${manifestPath} (${statusRaw}${suffix}).\n`);
  return EXIT_CODES.PASS;
}

async function handleRestore(positionals: string[], flags: Map<string, string>, io: CliIo): Promise<number> {
  const target = positionals[1];
  const manifestPath = flags.get('manifest');
  const reason = flags.get('reason');
  const approvedBy = flags.get('by');

  if (!target) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing target argument for restore command.',
      where: 'openaccess-guard restore <target> --manifest <file> --reason "<text>"',
      nextStep: 'Pass the retired route, anchor, or resource to restore.',
    });
  }

  if (!manifestPath) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing required --manifest <file> flag.',
      where: 'openaccess-guard restore',
      nextStep: 'Specify the manifest file with `--manifest .openaccess-guard/manifest.json`.',
    });
  }

  if (reason === undefined) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing required --reason "<text>" flag.',
      where: 'openaccess-guard restore',
      nextStep: 'Provide a clear reason, e.g. `--reason "Re-published historical guide"`.',
    });
  }

  const manifest = await readManifest(manifestPath);
  const updated = restoreTargetInManifest(manifest, target, {
    reason,
    ...(approvedBy ? { approvedBy } : {}),
  });
  await writeManifest(manifestPath, updated);

  io.stdout(`Restored "${target}" to historical protection in ${manifestPath}.\n`);
  return EXIT_CODES.PASS;
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    const { positionals, flags } = parseArgv(argv);

    if (getBooleanFlag(flags, 'version')) {
      io.stdout(`${TOOL_VERSION}\n`);
      return EXIT_CODES.PASS;
    }

    if (getBooleanFlag(flags, 'help') || positionals.length === 0) {
      io.stdout(HELP_TEXT);
      return EXIT_CODES.PASS;
    }

    const command = positionals[0] ?? '';
    if (!COMMAND_ALLOWED_FLAGS[command]) {
      throw new OperationalError({
        code: 'INVALID_ARGS',
        whatFailed: `Unknown command "${command}".`,
        where: 'CLI arguments',
        nextStep: 'Use one of: snapshot, compare, retire, restore. Run `openaccess-guard --help` for usage.',
      });
    }

    validateCommandInvocation(command, positionals, flags);

    if (command === 'snapshot') {
      return await handleSnapshot(positionals, flags, io);
    }
    if (command === 'compare') {
      return await handleCompare(positionals, flags, io);
    }
    if (command === 'retire') {
      return await handleRetire(positionals, flags, io);
    }
    return await handleRestore(positionals, flags, io);
  } catch (err) {
    if (err instanceof OperationalError) {
      io.stderr(`${err.formatPlain()}\n`);
      return err.exitCode;
    }

    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`Error: Unexpected failure — ${message}\nFix:   Verify your input paths and retry.\n`);
    return EXIT_CODES.OPERATIONAL_ERROR;
  }
}
