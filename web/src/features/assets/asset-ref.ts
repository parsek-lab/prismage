import type { Asset } from 'shared';

export type AssetRef = { asset: Asset } | { asset: null };

/** Safe path segments of a relative reference, or `null` when it is malformed or unsafe. */
function segments(ref: string): string[] | null {
  const path = ref.split(/[?#]/, 1)[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f]/.test(decoded)) return null;
  const parts = decoded.replace(/^(\.\/)+/, '').split('/');
  return parts.every((part) => part && part !== '.' && part !== '..') ? parts : null;
}

/**
 * Resolves a relative Markdown reference against the readable assets of one project.
 * `null`: not a local reference (scheme, absolute, network-path or anchor), left to Markdown.
 * `{ asset: null }`: local but unusable (malformed, traversal, missing or ambiguous).
 * Uploads flatten directories, so an exact name match wins and otherwise the basename must be unique.
 */
export function resolveAssetRef(
  ref: string | undefined,
  assets: readonly Asset[],
): AssetRef | null {
  if (!ref || /^([a-z][a-z0-9+.-]*:|[/\\#?])/i.test(ref)) return null;
  const parts = segments(ref);
  if (!parts) return { asset: null };
  const files = [
    ...new Map(assets.filter((a) => a.kind === 'file').map((a) => [a.id, a])).values(),
  ];
  const exact = files.filter((a) => a.name === parts.join('/'));
  const found = exact.length
    ? exact
    : files.filter((a) => a.name.split('/').at(-1) === parts.at(-1));
  return { asset: found.length === 1 ? found[0]! : null };
}
