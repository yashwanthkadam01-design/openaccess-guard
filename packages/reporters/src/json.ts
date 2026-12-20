import type { CompareResult } from '@openaccess-guard/core';

export function formatJsonReport(result: CompareResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}
