import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { MentionMarkdown } from './mention-markdown';
import { MentionTextarea } from './mention-textarea';

const users = [
  { id: '00000000-0000-4000-8000-000000000001', name: 'Alice Rossi', email: 'alice@example.com' },
  { id: '00000000-0000-4000-8000-000000000002', name: null, email: 'bob@example.com' },
].map((user) => ({ ...user, avatarUrl: null }));

function Field() {
  const [value, setValue] = useState('');
  return <MentionTextarea aria-label="Body" value={value} onValueChange={setValue} />;
}
// jsdom lacks what cmdk uses to track and scroll its list.
const renderWith = (ui: React.ReactNode) => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  const fetcher = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify({ items: users }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetcher);
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  return fetcher;
};
const type = (box: HTMLElement, text: string) =>
  fireEvent.change(box, { target: { value: text, selectionStart: text.length } });

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it('offers the mentionable users on @ and inserts the email with the keyboard', async () => {
  const fetcher = renderWith(<Field />);
  const box = screen.getByRole('combobox', { name: 'Body' });
  type(box, 'Hi @');
  expect(await screen.findByRole('listbox', { name: 'Mention a user' })).toBeTruthy();
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/users/mentionable');
  expect(screen.getAllByRole('option')).toHaveLength(2);
  fireEvent.keyDown(box, { key: 'ArrowDown' });
  expect(box.getAttribute('aria-activedescendant')).toBe(
    screen.getAllByRole('option')[1]!.getAttribute('id'),
  );
  fireEvent.keyDown(box, { key: 'Enter' });
  expect((box as HTMLTextAreaElement).value).toBe('Hi @bob@example.com ');
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('filters by name, closes on Escape and ignores an @ inside a word', async () => {
  renderWith(<Field />);
  const box = screen.getByRole('combobox', { name: 'Body' });
  type(box, 'ping @ali');
  const options = await screen.findAllByRole('option');
  expect(options).toHaveLength(1);
  expect(options[0]!.textContent).toContain('Alice Rossi');
  fireEvent.keyDown(box, { key: 'Escape' });
  expect(screen.queryByRole('listbox')).toBeNull();
  type(box, 'mail me at ali@');
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('renders a mention of a known user as a highlighted name and leaves others as text', async () => {
  renderWith(<MentionMarkdown>{'Hi @alice@example.com and @zed@example.com'}</MentionMarkdown>);
  const mention = await screen.findByTitle('alice@example.com');
  expect(mention.textContent).toBe('@Alice Rossi');
  expect(mention.className).toBe('mention');
  expect(screen.getByText(/@zed@example.com/)).toBeTruthy();
});
