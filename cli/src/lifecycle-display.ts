/**
 * Terminal-safe rendering for lifecycle inventories.
 *
 * Asset display names are user-controlled and may contain terminal control characters. A raw name
 * could clear the screen, move the cursor or forge extra "[transfer]"/"[delete]" lines in the
 * destructive confirmation. Lifecycle output therefore escapes every C0/C1/DEL control and the
 * escape character itself, which keeps the rendering injective: `restoreDisplayName` recovers the
 * exact stored name, no name is truncated, and ordinary text (Unicode, quotes, spaces) is shown
 * unchanged.
 */
export function displayName(name: string): string {
  // Matching control characters is the point: they are replaced by a visible escape.
  // eslint-disable-next-line no-control-regex
  return name.replace(/\\/g, '\\\\').replace(/[\u0000-\u001f\u007f-\u009f]/g, (character) => {
    const code = character.charCodeAt(0).toString(16).padStart(4, '0');
    return `\\u${code}`;
  });
}

/** Inverse of `displayName`; used by the regression tests to prove the rendering is lossless. */
export function restoreDisplayName(rendered: string): string {
  return rendered.replace(/\\(?:\\|u([0-9a-f]{4}))/g, (_match, code?: string) =>
    code ? String.fromCharCode(Number.parseInt(code, 16)) : '\\',
  );
}

/** One inventory entry: full safe name, full id and, when asked, the selected effect. */
export function inventoryLine(
  asset: { id: string; name: string },
  selection?: Set<string> | 'delete',
): string {
  const effect =
    selection === 'delete' ? 'delete' : selection?.has(asset.id) ? 'transfer' : 'delete';
  const suffix = selection === undefined ? '' : ` [${effect}]`;
  return `- ${displayName(asset.name)} (${asset.id})${suffix}`;
}
