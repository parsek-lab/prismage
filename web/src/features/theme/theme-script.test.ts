// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { THEME_INIT_SCRIPT } from './theme-script';

describe('theme bootstrap script', () => {
  it('keeps the inline script of index.html identical to the shared rule', () => {
    const html = readFileSync(
      fileURLToPath(new URL('../../../index.html', import.meta.url)),
      'utf8',
    );
    const inline = /<script id="theme-init">([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(inline?.trim()).toBe(THEME_INIT_SCRIPT.trim());
  });

  it('encodes the documented fallback rule', () => {
    expect(THEME_INIT_SCRIPT).toContain("localStorage.getItem('prismage-theme')");
    expect(THEME_INIT_SCRIPT).toContain("matchMedia('(prefers-color-scheme: light)')");
    expect(THEME_INIT_SCRIPT).toContain(
      "theme === 'light' ? 'light' : theme === 'dark' || theme === 'sgajo' ? 'dark' : prefersLight ? 'light' : 'dark'",
    );
    expect(THEME_INIT_SCRIPT).toContain("root.dataset.theme = 'sgajo'");
  });
});
