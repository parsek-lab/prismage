// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** Declaration block of the rule whose selector list contains `selector` exactly. */
function ruleBlock(selector: string): string {
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)];
  for (const rule of rules) {
    const selectors = rule[1]!.split(',').map((part) => part.trim());
    if (selectors.includes(selector)) return rule[2]!;
  }
  throw new Error(`No CSS rule found for ${selector}`);
}

/**
 * Rendered GFM tables used to inherit `overflow-wrap: anywhere` from their Markdown container,
 * which split ordinary words ("Environment" -> "Environ/ment") in every 320-390 px surface and
 * left the local table wrapper unable to scroll. The cells must keep whole words; the table then
 * scrolls inside `.markdown-table`.
 */
it('keeps whole words in rendered table cells and scrolls the local wrapper', () => {
  for (const selector of ['.markdown th', '.markdown td', '.md-preview th', '.md-preview td']) {
    const cells = ruleBlock(selector);
    expect(cells).toMatch(/overflow-wrap:\s*break-word/);
    // The mid-word behaviour came from `anywhere`, which also shrinks min-content width.
    expect(cells).not.toMatch(/overflow-wrap:\s*anywhere/);
    expect(cells).not.toMatch(/word-break:\s*break-all/);
    expect(cells).not.toMatch(/white-space:\s*nowrap/);
  }
  expect(ruleBlock('.markdown-table')).toMatch(/overflow-x:\s*auto/);
  // Surrounding prose keeps wrapping long unbroken tokens/URLs as before.
  expect(ruleBlock('.markdown')).toMatch(/overflow-wrap:\s*anywhere/);
  expect(ruleBlock('.md-preview')).toMatch(/overflow-wrap:\s*anywhere/);
});

/**
 * The shared Markdown preview is a grid item inside dialogs. Without `min-width: 0` the table's
 * intrinsic width widened the whole dialog (content 288 px, child 1288 px) and the dialog
 * scrolled sideways instead of the table wrapper.
 */
it('lets the shared Markdown preview shrink to its dialog column', () => {
  expect(ruleBlock('.md-preview')).toMatch(/min-width:\s*0/);
});
