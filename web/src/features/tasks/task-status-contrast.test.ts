// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { contrast, rgb, tokenThemes } from '../../../../scripts/check-contrast';

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
const STATUSES = ['todo', 'doing', 'blocked', 'done', 'archived'] as const;

/**
 * Task statuses are read as coloured badges and selects on every theme: todo red, doing yellow,
 * blocked purple, done green, archived blue. Each name must stay legible on its own tinted surface
 * in light, dark and sgajo, and the five fills must remain distinguishable from each other.
 */
it('keeps every task status legible and distinct in every theme', () => {
  const themes = tokenThemes(css);
  expect(themes).toHaveLength(3);
  for (const tokens of themes) {
    for (const status of STATUSES) {
      const text = rgb(tokens[`task-status-${status}`]!);
      const surface = rgb(tokens[`task-status-${status}-bg`]!);
      expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
    }
    // Five different hues, not one tint reused: every status has its own token pair.
    expect(new Set(STATUSES.map((status) => tokens[`task-status-${status}`])).size).toBe(5);
  }
});
