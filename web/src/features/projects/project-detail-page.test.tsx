import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project, ProjectDetail } from 'shared';
import '@/i18n';
import { ProjectDetailPage } from './project-detail-page';
import { uid } from '@/test/http';

const date = '2026-01-01T00:00:00.000Z';

const parent: ProjectDetail = {
  id: uid(1),
  name: 'Parent',
  description: null,
  status: 'active',
  cover: null,
  parent: null,
  todoCount: 0,
  childCount: 2,
  myLevel: 'write',
  createdAt: date,
  updatedAt: date,
};

const project = (id: string, name: string, parentId: string | null): Project => ({
  id,
  name,
  status: 'active',
  cover: null,
  parent: parentId ? { id: parentId, name: 'Parent' } : null,
  todoCount: 0,
  description: null,
  createdAt: date,
  updatedAt: date,
});

function Location() {
  const location = useLocation();
  return <output aria-label="Location">{location.pathname + location.search}</output>;
}

function mount(list: Project[]) {
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input), 'http://localhost');
    let body: unknown = { items: [] };
    if (url.pathname === `/api/projects/${parent.id}`) body = parent;
    else if (url.pathname === '/api/projects') body = { items: list };
    else {
      const child = list.find((entry) => url.pathname === `/api/projects/${entry.id}`);
      if (child) body = { ...child, myLevel: 'read', childCount: 0 };
    }
    return new Response(JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/projects/${parent.id}`]}>
        <Routes>
          <Route path="/projects/:id" element={<ProjectDetailPage />} />
        </Routes>
        <Location />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetcher;
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

it('lists the child project names after the include-child-projects label', async () => {
  mount([
    project(uid(1), 'Parent', null),
    project(uid(3), 'Beta child', uid(1)),
    project(uid(2), 'Alpha child', uid(1)),
    project(uid(4), 'Other', null),
  ]);
  const alpha = await screen.findByRole('link', { name: 'Alpha child' });
  expect(alpha).toHaveAttribute('href', `/projects/${uid(2)}`);
  expect(screen.getByRole('link', { name: 'Beta child' })).toHaveAttribute(
    'href',
    `/projects/${uid(3)}`,
  );
  expect(screen.getByText('Include child projects').parentElement).toHaveTextContent(
    'Include child projects (Alpha child, Beta child)',
  );
  expect(screen.queryByRole('link', { name: 'Other' })).not.toBeInTheDocument();

  // Only the label toggles the switch; the child links navigate independently.
  fireEvent.click(screen.getByText('Include child projects'));
  expect(screen.getByRole('switch', { name: 'Include child projects' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  fireEvent.click(alpha);
  expect(screen.getByLabelText('Location')).toHaveTextContent(`/projects/${uid(2)}`);
  expect(screen.getByLabelText('Location')).not.toHaveTextContent('children=off');
});

it('shows the plain label when the child names are not available', async () => {
  mount([project(uid(1), 'Parent', null)]);
  const label = await screen.findByText('Include child projects');
  expect(label).toBeInTheDocument();
  expect(label.textContent).toBe('Include child projects');
});
