// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { measure, tokenThemes, rgb, contrast } from '../../../../scripts/check-contrast';
const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
const docs = readFileSync(
  new URL('../../../../docs/design-system/tokens.css', import.meta.url),
  'utf8',
);
const preview = readFileSync(
  new URL('../../../../docs/design-system/preview.html', import.meta.url),
  'utf8',
);
it('defines eight distinct location tokens without clients and tint strengths in both themes, with Tailwind mappings', () => {
  const themes = tokenThemes(css);
  const reference = tokenThemes(docs);
  expect(css).not.toContain('--area-clients');
  expect(css).not.toContain('--color-area-clients');
  expect(css).not.toContain("[data-area='clients']");
  for (const [index, tokens] of themes.entries()) {
    const names = Object.keys(tokens).filter((name) => /^(area|section)-/.test(name));
    expect(names.sort()).toEqual([
      'area-admin',
      'area-dashboard',
      'area-projects',
      'area-tasks',
      'section-assets',
      'section-notes',
      'section-properties',
      'section-tasks',
    ]);
    expect(tokens.tint).toMatch(/^\d+%$/);
    expect(tokens['tint-active']).toMatch(/^\d+%$/);
    expect(Number.parseFloat(tokens['tint-active']!)).toBeGreaterThan(
      Number.parseFloat(tokens.tint!),
    );
    expect(tokens.tint).toBe(reference[index]!.tint);
    expect(tokens['tint-active']).toBe(reference[index]!['tint-active']);
    expect(new Set(names.map((name) => tokens[name])).size).toBe(8);
    for (const name of names) {
      expect(tokens[name]).toBe(reference[index]![name]);
      expect(preview).toContain(`--${name}: ${tokens[name]};`);
      expect(css).toContain(`--color-${name}: var(--${name});`);
      expect(docs).toContain(`--color-${name}: var(--${name});`);
      const semantic = Object.keys(tokens).filter((name) =>
        /^(status-|destructive$|primary$|ring$|success$|warning$)/.test(name),
      );
      for (const other of semantic)
        expect(contrast(rgb(tokens[name]!), rgb(tokens[other]!))).toBeGreaterThan(1.01);
    }
  }
});
it('measures all location borders >=3:1 and primary text/links >=4.5:1, including hover', () => {
  for (const theme of measure(css)) {
    for (const border of theme.borders) {
      expect(
        border.background,
        `${theme.theme} ${border.token} / background`,
      ).toBeGreaterThanOrEqual(3);
      expect(border.card, `${theme.theme} ${border.token} / card`).toBeGreaterThanOrEqual(3);
    }
    for (const [name, ratio] of Object.entries(theme.primary))
      expect(ratio, `${theme.theme} primary ${name}`).toBeGreaterThanOrEqual(
        name.startsWith('ring') ? 3 : 4.5,
      );
  }
});
it('uses the exact dark blue and navy button text, with unchanged AA focus ring', () => {
  const dark = tokenThemes(css)[1]!;
  expect(dark.primary).toBe('#4b8fff');
  expect(dark['sidebar-primary']).toBe('#4b8fff');
  expect(dark['primary-foreground']).toBe(dark.background);
  expect(dark.ring).toBe('oklch(0.75 0.14 225)');
  expect(css).toContain(".dark [data-slot='button'][data-variant='default']:hover");
});
it('keeps all text on tinted headers, panels and active tabs at AA (4.5:1), the ring at 3:1', () => {
  for (const theme of measure(css)) {
    for (const [name, ratio] of Object.entries(theme.tints.panel))
      expect(ratio, `${theme.theme} ${name} on panel tint`).toBeGreaterThanOrEqual(
        name === 'ring' ? 3 : 4.5,
      );
    for (const [name, ratio] of Object.entries(theme.tints.active))
      expect(ratio, `${theme.theme} ${name} on active tab tint`).toBeGreaterThanOrEqual(
        name === 'ring' ? 3 : 4.5,
      );
  }
  expect(css).toContain('color-mix(in srgb, var(--location) var(--tint)');
  expect(css).toContain('color-mix(in srgb, var(--location) var(--tint-active)');
});
