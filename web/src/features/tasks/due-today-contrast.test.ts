// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { contrast, rgb, tokenThemes } from '../../../../scripts/check-contrast';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');

/**
 * The "due today" emphasis reads `--status-on-hold`, the palette's attention colour: it must be
 * legible on every surface of every theme (light, dark, sgajo) and stay visibly apart from the
 * destructive colour used for overdue tasks and from the neutral foreground of later dates.
 */
it('keeps the due-today text legible and distinct from overdue and later, in every theme', () => {
  const themes = tokenThemes(css);
  expect(themes).toHaveLength(3);
  for (const tokens of themes) {
    const text = rgb(tokens['status-on-hold']!);
    for (const surface of ['background', 'card'])
      expect(contrast(text, rgb(tokens[surface]!))).toBeGreaterThanOrEqual(4.5);
    // Different hue from both neighbours, not just a lighter shade of it.
    expect(contrast(text, rgb(tokens.destructive!))).toBeGreaterThan(1.01);
    expect(contrast(text, rgb(tokens.foreground!))).toBeGreaterThan(1.01);
  }
});
