import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EXIT_CODES,
  OperationalError,
  TOOL_VERSION,
  TrailingSlashModeSchema,
  compareManifests,
  createSnapshot,
  isManifestFile,
  mergeManifest,
  readManifest,
  retireRouteInManifest,
  writeManifest,
  DEFAULT_CONFIG,
  type Config,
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
  openaccess-guard retire <route> --manifest <file> --reason "<text>" [--by <user>]

Options:
  --base-path <path>          Site base path prefix (default: "/")
  --trailing-slash <mode>     preserve | always | never | ignore (default: "preserve")
  --format <fmt>              Output format for compare: terminal | json (default: "terminal")
  --out <file>                Output file path
  --merge <manifest>          Merge snapshot into an existing manifest (keeps V1->V2->V3 history)
  --manifest <file>           Manifest file path for retire command
  --reason <text>             Explanation for retiring a route
  --by <name>                 Approver name for retire tombstone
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

function parseArgv(argv: readonly string[]): ParsedFlags {
  const positionals: string[] = [];
  const flags = new Map<string, string>();

  const knownValueFlags = new Set([
    'out',
    'merge',
    'manifest',
    'reason',
    'by',
    'format',
    'base-path',
    'trailing-slash',
    'status',
  ]);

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
        flags.set(key, value);
        continue;
      }

      const key = token.slice(2);
      if (!knownValueFlags.has(key)) {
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
      flags.set(key, next);
      i += 1;
      continue;
    }

    positionals.push(token);
  }

  return { positionals, flags };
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

function buildConfig(basePath: string, trailingSlash: TrailingSlashMode): Config {
  return {
    ...DEFAULT_CONFIG,
    site: {
      ...DEFAULT_CONFIG.site,
      basePath,
      trailingSlash,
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

  const basePath = flags.get('base-path') ?? '/';
  const trailingSlash = parseTrailingSlashFlag(flags.get('trailing-slash'));
  const mergePath = flags.get('merge');

  const previousManifest = mergePath ? await readManifest(mergePath) : undefined;
  const { manifest: freshSnapshot, stats } = await createSnapshot(buildDir, {
    basePath,
    trailingSlash,
    ...(previousManifest ? { previousManifest } : {}),
  });

  const finalManifest = previousManifest
    ? mergeManifest(previousManifest, freshSnapshot)
    : freshSnapshot;

  await writeManifest(outFile, finalManifest);

  const totalRoutes = Object.keys(finalManifest.routes).length;
  const activeRoutes = Object.values(finalManifest.routes).filter((r) => r.status === 'active').length;
  const retiredRoutes = Object.keys(finalManifest.retirements).length;

  io.stdout(
    `Saved manifest to ${outFile} (${activeRoutes} active / ${totalRoutes} tracked routes, ${retiredRoutes} retired; parsed ${stats.parsedFiles}, cached ${stats.reusedFromCache}).\n`,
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

  const basePath = flags.get('base-path') ?? '/';
  const trailingSlash = parseTrailingSlashFlag(flags.get('trailing-slash'));
  const config = buildConfig(basePath, trailingSlash);

  const baselineIsManifest = await isManifestFile(baselineArg);
  const baselineManifest = baselineIsManifest
    ? await readManifest(baselineArg)
    : (await createSnapshot(baselineArg, { basePath, trailingSlash, config })).manifest;

  const { manifest: candidateManifest } = await createSnapshot(candidateArg, {
    basePath,
    trailingSlash,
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

  const outFile = flags.get('out');
  if (outFile) {
    const resolvedOut = path.resolve(outFile);
    await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
    await fs.writeFile(resolvedOut, rendered, 'utf8');
  }

  // Always write clean report directly to stdout (zero noise in --format json mode).
  io.stdout(rendered);
  return result.summary.exitCode;
}

async function handleRetire(positionals: string[], flags: Map<string, string>, io: CliIo): Promise<number> {
  const route = positionals[1];
  const manifestPath = flags.get('manifest');
  const reason = flags.get('reason');
  const approvedBy = flags.get('by');
  const statusRaw = flags.get('status') ?? 'gone';

  if (!route) {
    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: 'Missing route argument for retire command.',
      where: 'openaccess-guard retire <route> --manifest <file> --reason "<text>"',
      nextStep: 'Pass the route to retire, e.g. `/events/2024-summit/`.',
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

  if (!reason) {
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
  const updated = retireRouteInManifest(manifest, route, {
    reason,
    status: statusRaw,
    ...(approvedBy ? { approvedBy } : {}),
  });
  await writeManifest(manifestPath, updated);

  io.stdout(`Retired route "${route}" in ${manifestPath} (${statusRaw}).\n`);
  return EXIT_CODES.PASS;
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    const { positionals, flags } = parseArgv(argv);

    if (flags.has('version')) {
      io.stdout(`${TOOL_VERSION}\n`);
      return EXIT_CODES.PASS;
    }

    if (flags.has('help') || positionals.length === 0) {
      io.stdout(HELP_TEXT);
      return EXIT_CODES.PASS;
    }

    const command = positionals[0];
    if (command === 'snapshot') {
      return await handleSnapshot(positionals, flags, io);
    }
    if (command === 'compare') {
      return await handleCompare(positionals, flags, io);
    }
    if (command === 'retire') {
      return await handleRetire(positionals, flags, io);
    }

    throw new OperationalError({
      code: 'INVALID_ARGS',
      whatFailed: `Unknown command "${command}".`,
      where: 'CLI arguments',
      nextStep: 'Use one of: snapshot, compare, retire. Run `openaccess-guard --help` for usage.',
    });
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
