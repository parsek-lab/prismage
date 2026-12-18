import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import '@/i18n';
import { AssigneeAvatar } from '@/features/tasks/task-selects';
import { AgentBadge } from './agent-badge';

const person = { id: '1', name: 'Ada', email: 'ada@example.com', avatarUrl: null };
afterEach(cleanup);

it('badges service identities from either marker and nobody else', () => {
  const { container } = render(
    <>
      <AgentBadge user={{ ...person, isService: true }} />
      <AgentBadge user={{ identityKind: 'service' }} />
      <AgentBadge user={{ ...person, isService: false }} />
      <AgentBadge user={person} />
      <AgentBadge user={null} />
    </>,
  );
  expect(screen.getAllByText('Agent')).toHaveLength(2);
  expect(container.textContent).toBe('AgentAgent');
});

it('names agents in the compact avatar used by task rows and notifications', () => {
  render(
    <>
      <AssigneeAvatar user={{ ...person, isService: true }} label="Bot" />
      <AssigneeAvatar user={person} label="Ada" />
    </>,
  );
  expect(screen.getByRole('img', { name: 'Bot (Agent)' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Ada' })).toHaveTextContent('A');
});
