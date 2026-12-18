/** Router state key holding the location the CLI guide was opened from. */
export const CLI_GUIDE_ORIGIN_KEY = 'cliGuideOrigin';

/** Where the guide closes to when no trusted internal origin is recorded. */
export const CLI_GUIDE_FALLBACK_PATH = '/';

type GuideOrigin = { pathname?: unknown; search?: unknown; hash?: unknown };

/** True only for same-app absolute paths; rejects protocol-relative, absolute URLs and backslashes. */
function isInternalPath(pathname: string) {
  if (!pathname.startsWith('/')) return false;
  if (pathname.startsWith('//')) return false;
  if (pathname.includes('\\')) return false;
  return true;
}

/**
 * Path to restore when closing the CLI guide: the location it was opened from,
 * or the app root. Never returns an external URL and never relies on history length.
 */
export function resolveGuideReturnPath(state: unknown): string {
  if (!state || typeof state !== 'object') return CLI_GUIDE_FALLBACK_PATH;
  const origin = (state as Record<string, unknown>)[CLI_GUIDE_ORIGIN_KEY] as
    GuideOrigin | undefined;
  if (!origin || typeof origin !== 'object') return CLI_GUIDE_FALLBACK_PATH;
  if (typeof origin.pathname !== 'string' || !isInternalPath(origin.pathname))
    return CLI_GUIDE_FALLBACK_PATH;
  const search =
    typeof origin.search === 'string' && origin.search.startsWith('?') ? origin.search : '';
  const hash = typeof origin.hash === 'string' && origin.hash.startsWith('#') ? origin.hash : '';
  return `${origin.pathname}${search}${hash}`;
}
