/**
 * Which platform's keyboard the hints should speak.
 *
 * The main process reports it (`runtime.platform`), and that is the answer whenever it exists: a
 * renderer guess can be wrong in a way the hints cannot show, because the user agent describes the
 * engine, not the machine. The fallback exists for the first paint and for a runtime read that
 * failed, and it is deliberately narrow — three families, one default, no attempt to be clever.
 */
export function resolvePlatform(reported: string | undefined, userAgent: string): string {
  if (reported !== undefined && reported.length > 0) return reported;
  if (/Mac|iPhone|iPad/.test(userAgent)) return 'darwin';
  if (/Windows/.test(userAgent)) return 'win32';
  return 'linux';
}
