import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PROJECT_STATUSES } from 'shared';
import '@/i18n';
import { ProjectStatusBadge } from './project-status-badge';

describe('ProjectStatusBadge', () => {
  it('uses a distinct status token class and translated label per status', () => {
    const classes = new Set<string>();
    for (const status of PROJECT_STATUSES) {
      const { unmount } = render(<ProjectStatusBadge status={status} />);
      const badge = screen.getByText(/\w/);
      expect(badge.className).toContain(`text-status-${status.replace('_', '-')}`);
      expect(badge.textContent).not.toContain('status.');
      classes.add(badge.className);
      unmount();
    }
    expect(classes.size).toBe(PROJECT_STATUSES.length);
  });
});
