import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import remarkGfm from 'remark-gfm';
import { MarkdownContent } from './markdown-content';

// English equivalent of the handoff table that exposed missing GFM rendering (item 3).
const handoffTable = `| ID | Decision / requirement | Status |
|---|---|---|
| D01 | Platform for **multimedia** applications, not just audio | Confirmed |
| D02 | Preference for an **open source** model | Direction confirmed; license to choose |
| D03 | Modules also created by external developers | Confirmed |
| D04 | Develop only essential modules internally | Confirmed |
| D05 | GUI as a replaceable module | Confirmed |
| D06 | User-selected modules and **automatic** routing | Confirmed |
| D07 | Avoid incompatible connections that make the system unusable | Confirmed |
| D08 | Adding VST during playback is allowed | Confirmed |
| D09 | Selectively protect critical recording operations | Principle confirmed; policy to define |
| D10 | Audio Engine always present in the initial audio workflows, **not** required for every multimedia application | Architectural evolution |
| D11 | Distribution across multiple LAN computers | Future opportunity, **not an MVP requirement** |
| D12 | Core independent of the GUI and able to run headless | Proposed architectural consequence |`;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('renders the real handoff GFM table with header, body and a scrolling container', () => {
  const { container } = render(<MarkdownContent>{handoffTable}</MarkdownContent>);
  const table = container.querySelector('table')!;
  expect(table).toBeInTheDocument();
  expect(container.querySelector('.markdown-table')).toContainElement(table);
  expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
    'ID',
    'Decision / requirement',
    'Status',
  ]);
  expect(screen.getAllByRole('row')).toHaveLength(13);
  expect(screen.getByRole('row', { name: /D10/ })).toHaveTextContent(
    'Audio Engine always present in the initial audio workflows, not required for every multimedia application',
  );
  // GFM inline syntax inside cells keeps working, and no raw pipe row leaks into the text.
  expect(
    screen.getAllByRole('row', { name: /D02/ }).at(0)?.querySelector('strong'),
  ).toHaveTextContent('open source');
  expect(container.textContent).not.toContain('|---|');
});

it('does not duplicate remark-gfm when a caller passes it explicitly', () => {
  const { container } = render(
    <MarkdownContent remarkPlugins={[remarkGfm]}>{handoffTable}</MarkdownContent>,
  );
  expect(container.querySelectorAll('table')).toHaveLength(1);
  expect(container.querySelectorAll('.markdown-table')).toHaveLength(1);
  expect(screen.getAllByRole('row')).toHaveLength(13);
});

it('composes caller remark plugins with GFM parsing and keeps caller components', () => {
  const visited: string[] = [];
  const components = {
    a: ({ children }: { children?: ReactNode }) => (
      <span data-testid="custom-link">{children}</span>
    ),
  };
  render(
    <MarkdownContent
      remarkPlugins={[
        () => (tree: { type: string; children?: unknown[] }) => {
          const walk = (node: { type: string; children?: unknown[] }) => {
            visited.push(node.type);
            for (const child of (node.children ?? []) as { type: string; children?: unknown[] }[])
              walk(child);
          };
          walk(tree);
        },
      ]}
      components={components}
    >
      {`${handoffTable}\n\n[link](https://example.com)`}
    </MarkdownContent>,
  );
  // The caller plugin still receives the parsed tree, including the GFM table nodes.
  expect(visited).toEqual(expect.arrayContaining(['table', 'tableRow', 'tableCell']));
  expect(screen.getByTestId('custom-link')).toHaveTextContent('link');
  expect(screen.queryByRole('link')).toBeNull();
});

it('keeps GFM autolinks and external links safe', () => {
  render(
    <MarkdownContent>
      {`[ok](https://example.com) [bad](javascript:alert(1)) and https://example.org\n\n![shot](https://example.com/a.png) ![bad](javascript:alert(2))`}
    </MarkdownContent>,
  );
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(2);
  for (const link of links) {
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  }
  const hrefs = links.map((link) => link.getAttribute('href'));
  expect(hrefs).toEqual(['https://example.com', 'https://example.org']);
  // The default URL transform strips unsafe protocols; the text stays, the URL does not.
  const unsafeLink = screen.getByText('bad').closest('a')!;
  expect(unsafeLink.getAttribute('href')).toBe('');
  expect(unsafeLink.getAttribute('href') ?? '').not.toMatch(/javascript:/);
  const images = screen.getAllByRole('img');
  expect(images[0]).toHaveAttribute('src', 'https://example.com/a.png');
  expect(images[1]?.getAttribute('src') ?? '').not.toMatch(/javascript:/);
});

it('keeps email autolinks as literal text so `@email` mentions still resolve', () => {
  const { container } = render(
    <MarkdownContent>
      {
        '@member@example.com\n\n[write to member](mailto:member@example.com)\n\n[explicit@example.com](mailto:explicit@example.com)\n\n<angle@example.com>'
      }
    </MarkdownContent>,
  );
  // GFM would otherwise split the mention into "@" plus a mailto link.
  expect(screen.getAllByRole('link')).toHaveLength(3);
  expect(screen.queryByRole('link', { name: 'member@example.com' })).toBeNull();
  expect(container.textContent).toContain('@member@example.com');
  // A deliberate mailto link is still a link.
  expect(screen.getByRole('link', { name: 'write to member' })).toHaveAttribute(
    'href',
    'mailto:member@example.com',
  );
  expect(screen.getByRole('link', { name: 'explicit@example.com' })).toHaveAttribute(
    'href',
    'mailto:explicit@example.com',
  );
  expect(screen.getByRole('link', { name: 'angle@example.com' })).toHaveAttribute(
    'href',
    'mailto:angle@example.com',
  );
});

it('drops raw HTML and never renders unsafe markup', () => {
  const { container } = render(
    <MarkdownContent>
      {'# Safe heading\n<script>alert(1)</script> <b>raw</b> <img src=x onerror=alert(1)>'}
    </MarkdownContent>,
  );
  expect(screen.getByRole('heading', { name: 'Safe heading' })).toBeInTheDocument();
  expect(container.querySelector('script')).toBeNull();
  expect(container.querySelector('b')).toBeNull();
  expect(container.querySelector('img')).toBeNull();
});
