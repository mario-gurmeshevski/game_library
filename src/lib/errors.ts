/**
 * Stringify an unknown thrown value for error messages and reports.
 * Thrown values are `unknown` in modern TypeScript, so every catch site needs this - one shared copy instead of one per module.
**/
export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
