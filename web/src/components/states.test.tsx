import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import '@/i18n';
import { ApiClientError } from '@/lib/api';
import { EmptyState, LoadingState, PageError } from './states';

afterEach(cleanup);

it('renders an empty state with its single action', () => {
  render(
    <EmptyState
      title="No notes yet"
      description="Write the first one."
      action={<button type="button" aria-label="Add" />}
    />,
  );
  expect(screen.getByText('No notes yet')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
});

it('announces loading at once and keeps the skeleton for later', () => {
  render(<LoadingState shape="table" />);
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByText('Loading…')).toBeInTheDocument();
  expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
});

it('titles a missing record and links back through the breadcrumb', () => {
  render(
    <MemoryRouter>
      <PageError
        error={new ApiClientError('NOT_FOUND', 404)}
        breadcrumb={[{ label: 'Projects', to: '/projects' }]}
        notFoundTitle="Project not found"
      />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { level: 1, name: 'Project not found' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects');
  expect(screen.getByRole('alert')).toHaveTextContent('This resource was not found.');
});
