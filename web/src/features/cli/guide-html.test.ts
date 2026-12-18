// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type Generator = {
  renderGuideHtml: (input: { title: string; markdown: string }) => string;
  rewriteHref: (href?: string) => string | undefined;
};

async function loadGenerator(): Promise<Generator> {
  const path = fileURLToPath(new URL('../../../scripts/cli-docs-html.mjs', import.meta.url));
  return (await import(/* @vite-ignore */ path)) as Generator;
}

const INSTALL = fileURLToPath(new URL('../../../../docs/cli/INSTALL.md', import.meta.url));

describe('CLI guide HTML generator', () => {
  it('renders the installation guide as a readable standalone document', async () => {
    const { renderGuideHtml } = await loadGenerator();
    const html = renderGuideHtml({
      title: 'Prismage CLI — installation and usage guide',
      markdown: readFileSync(INSTALL, 'utf8'),
    });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('<title>Prismage CLI — installation and usage guide</title>');
    // Headings, code blocks and lists survive the conversion.
    expect(html).toMatch(/<h1>Prismage CLI<\/h1>/);
    expect(html).toMatch(/<h2>Requirements and installation<\/h2>/);
    expect(html).toContain('<pre><code class="language-sh">');
    expect(html).toContain('<ol>');
    expect(html).toContain('<ul>');
    // Repository links point at the generated twin pages, not at Markdown.
    expect(html).toContain('href="API-COVERAGE.html"');
    expect(html).not.toContain('href="API-COVERAGE.md"');
  });

  it('rewrites only repository Markdown links', async () => {
    const { rewriteHref } = await loadGenerator();
    expect(rewriteHref('INSTALL.md')).toBe('INSTALL.html');
    expect(rewriteHref('API-COVERAGE.md#scopes')).toBe('API-COVERAGE.html#scopes');
    expect(rewriteHref('AGENT-LOGIN.md')).toBe('AGENT-LOGIN.md');
    expect(rewriteHref('https://example.com/guide.md')).toBe('https://example.com/guide.md');
    expect(rewriteHref('#local-anchor')).toBe('#local-anchor');
    expect(rewriteHref(undefined)).toBeUndefined();
  });

  it('never passes raw HTML or script URLs from the Markdown into the page', async () => {
    const { renderGuideHtml } = await loadGenerator();
    const html = renderGuideHtml({
      title: '<script>alert("title")</script>',
      markdown: [
        '# Heading',
        '<script>alert("raw")</script>',
        '<img src=x onerror="alert(1)">',
        '[click](javascript:alert(1))',
        '',
      ].join('\n'),
    });
    // Raw HTML stays inert text, and dangerous URLs never become attributes.
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/href="javascript:/);
    expect(html).toContain('&lt;script&gt;alert(&quot;raw&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).toContain('<title>&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;</title>');
    expect(html).toContain('<h1>Heading</h1>');
  });
});
