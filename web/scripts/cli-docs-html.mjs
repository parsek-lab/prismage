/**
 * Renders the repository CLI guides as safe static HTML for `/cli`.
 *
 * Markdown is parsed by react-markdown (no raw HTML is passed through) and
 * rendered with react-dom/server, so documentation contents are never
 * concatenated into markup. Relative `.md` links are rewritten to the matching
 * generated page; external links open in a new tab without an opener.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** Repository guides that get an HTML twin next to the copied Markdown. */
const HTML_PAGES = new Map([
  ['INSTALL', 'INSTALL.html'],
  ['API-COVERAGE', 'API-COVERAGE.html'],
]);

/** Rewrites `PAGE.md#anchor` links to the generated `PAGE.html#anchor`. */
export function rewriteHref(href) {
  if (!href) return href;
  const match = /^([\w.-]+)\.md(#[^?]*)?$/.exec(href);
  if (!match) return href;
  const page = HTML_PAGES.get(match[1]);
  return page ? `${page}${match[2] ?? ''}` : href;
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const STYLES = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 1.5rem 1rem 3rem;
  background: Canvas;
  color: CanvasText;
  font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}
main { max-width: 46rem; margin: 0 auto; }
h1, h2, h3, h4 { line-height: 1.25; margin: 2rem 0 0.75rem; }
h1 { font-size: 1.75rem; margin-top: 0; }
h2 { font-size: 1.35rem; border-bottom: 1px solid GrayText; padding-bottom: 0.25rem; }
h3 { font-size: 1.1rem; }
p, li { overflow-wrap: anywhere; }
ul, ol { padding-left: 1.5rem; }
li + li { margin-top: 0.25rem; }
a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
:not(pre) > code { background: color-mix(in srgb, CanvasText 12%, Canvas); padding: 0.1rem 0.3rem; border-radius: 0.25rem; }
pre { overflow-x: auto; padding: 0.75rem 1rem; border-radius: 0.5rem; background: color-mix(in srgb, CanvasText 10%, Canvas); }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; display: block; overflow-x: auto; max-width: 100%; }
th, td { border: 1px solid GrayText; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
blockquote { margin: 1rem 0; padding-left: 1rem; border-left: 3px solid GrayText; color: GrayText; }
hr { border: 0; border-top: 1px solid GrayText; margin: 2rem 0; }
`;

/** Renders one guide as a complete, mobile-friendly HTML document. */
export function renderGuideHtml({ title, markdown }) {
  const body = renderToStaticMarkup(
    createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm],
        components: {
          a({ href, children }) {
            const target = rewriteHref(href);
            const external = /^https?:\/\//i.test(target ?? '');
            return createElement(
              'a',
              external
                ? { href: target, rel: 'noopener noreferrer', target: '_blank' }
                : { href: target },
              children,
            );
          },
        },
      },
      markdown,
    ),
  );
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLES}</style>`,
    '</head>',
    '<body>',
    `<main>\n${body}\n</main>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
