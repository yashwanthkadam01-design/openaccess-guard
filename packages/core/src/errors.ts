export const EXIT_CODES = {
  PASS: 0,
  REGRESSIONS: 1,
  OPERATIONAL_ERROR: 2,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export interface OperationalErrorDetails {
  code:
    | 'INVALID_ARGS'
    | 'MISSING_PATH'
    | 'UNREADABLE_PATH'
    | 'UNSAFE_OUTPUT_PATH'
    | 'EMPTY_BUILD'
    | 'SYMLINK_ESCAPE'
    | 'INVALID_MANIFEST'
    | 'INVALID_CONFIG'
    | 'CONFIG_MISMATCH'
    | 'ROUTE_NOT_FOUND'
    | 'ALREADY_RETIRED'
    | 'NOT_RETIRED'
    | 'INVALID_REPLACEMENT';
  whatFailed: string;
  where: string;
  nextStep: string;
}

/**
 * Structured error for operational/input failures that map to CLI exit code 2.
 * Always communicates what failed, where it happened, and how to fix it.
 */
export class OperationalError extends Error {
  public readonly exitCode: ExitCode = EXIT_CODES.OPERATIONAL_ERROR;
  public readonly code: OperationalErrorDetails['code'];
  public readonly whatFailed: string;
  public readonly where: string;
  public readonly nextStep: string;

  constructor(details: OperationalErrorDetails, options?: { cause?: unknown }) {
    super(`${details.whatFailed} (${details.where})`, options);
    this.name = 'OperationalError';
    this.code = details.code;
    this.whatFailed = details.whatFailed;
    this.where = details.where;
    this.nextStep = details.nextStep;
  }

  public formatPlain(): string {
    return [
      `Error: ${this.whatFailed}`,
      `Where: ${this.where}`,
      `Fix:   ${this.nextStep}`,
    ].join('\n');
  }
}
