import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import '@/i18n';
import { ChangelogHeaderAlert } from './changelog-header-alert';
import { ChangelogPage } from './changelog-page';
import { readSeenWeek, writeSeenWeek } from './changelog';

const state = vi.hoisted(() => ({ isAdmin: false }));
vi.mock('@/features/auth/use-me', () => ({
  useMe: () => ({ data: { id: 'user-1', isAdmin: state.isAdmin } }),
}));
vi.mock('./entries', async (original) => {
  const actual = await original<typeof import('./entries')>();
  return {
    ...actual,
    CHANGELOG: [
      {
        week: '2026-W47',
        commit: 'c',
        items: [{ type: 'feat', area: 'admin', text: 'Admin week item', adminOnly: true }],
      },
      {
        week: '2026-W46',
        commit: 'b',
        items: [
          { type: 'fix', area: 'tasks', text: 'Rows wrap' },
          { type: 'feat', area: 'tasks', text: 'Subtasks' },
          { type: 'feat', area: 'projects', text: 'Admin delete', adminOnly: true },
        ],
      },
      {
        week: '2026-W45',
        commit: 'a',
        items: [{ type: 'feat', area: 'general', text: 'First release' }],
      },
    ],
  };
});

function mount(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ChangelogHeaderAlert />
      <Routes>
        <Route path="/changelog" element={<ChangelogPage />} />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  state.isAdmin = false;
  localStorage.clear();
});
afterEach(cleanup);

it('renders visible weeks newest first, grouped by area, without admin items', () => {
  mount('/changelog');
  const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
  expect(titles).toEqual([
    expect.stringContaining('(2026-W46)'),
    expect.stringContaining('(2026-W45)'),
  ]);
  expect(titles[0]).toContain('Nov');
  const w46 = screen.getAllByRole('region')[0]!;
  expect(within(w46).getByRole('heading', { level: 3, name: 'Tasks' })).toBeInTheDocument();
  expect(within(w46).getByText('Subtasks').closest('li')).toHaveTextContent('New');
  expect(within(w46).getByText('Rows wrap').closest('li')).toHaveTextContent('Fix');
  expect(screen.queryByText('Admin delete')).not.toBeInTheDocument();
  expect(screen.queryByText('Admin week item')).not.toBeInTheDocument();
});

it('shows admin items and weeks to admins', () => {
  state.isAdmin = true;
  mount('/changelog');
  expect(screen.getByText('Admin week item')).toBeInTheDocument();
  expect(screen.getByText('Admin delete')).toBeInTheDocument();
});

it('alerts on an unseen week and marks it seen when the page opens', () => {
  mount('/');
  fireEvent.click(screen.getByRole('link', { name: "What's new in Prismage" }));
  expect(screen.queryByRole('link', { name: "What's new in Prismage" })).not.toBeInTheDocument();
  expect(readSeenWeek()).toBe('2026-W46');
});

it('hides the alert once dismissed', () => {
  mount('/');
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss the changelog notice' }));
  expect(screen.queryByRole('link', { name: "What's new in Prismage" })).not.toBeInTheDocument();
  expect(readSeenWeek()).toBe('2026-W46');
});

it('does not alert non-admins for an admin-only week they cannot see', () => {
  writeSeenWeek('2026-W46');
  mount('/');
  expect(screen.queryByRole('link', { name: "What's new in Prismage" })).not.toBeInTheDocument();
});

it('alerts admins for the admin-only week', () => {
  state.isAdmin = true;
  writeSeenWeek('2026-W46');
  mount('/');
  expect(screen.getByRole('link', { name: "What's new in Prismage" })).toBeInTheDocument();
});
