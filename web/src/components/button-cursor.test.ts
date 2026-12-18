// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');

it('applies the pointer cursor globally to native buttons, not only shared Button components', () => {
  expect(css).toMatch(/^button\s*\{\s*cursor:\s*pointer;\s*\}/m);
});
