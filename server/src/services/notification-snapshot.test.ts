import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Me } from 'shared';
import { notifications } from '../db/schema';

const mocks = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock('../db/client', async (original) => ({
  ...(await original<typeof import('../db/client')>()),
  getDb: () => ({ select: mocks.select }),
}));
import { listNotifications } from './notifications';

/** A thenable query chain lets page/context statements observe different committed snapshots. */
function queryResult(value: unknown) {
  const result = {
    from: () => result,
    where: () => result,
    innerJoin: () => result,
    leftJoin: () => result,
    orderBy: () => result,
    limit: () => result,
    then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve(value).then(resolve, reject),
  };
  return result;
}

beforeEach(() => mocks.select.mockReset());

it('uses the rechecked destination for task and note notifications moved after page selection', async () => {
  const reader = { id: randomUUID(), isAdmin: false } as Me;
  const source = randomUUID();
  const destination = randomUUID();
  const rows = (['task', 'note'] as const).map((resourceType) => ({
    id: randomUUID(),
    userId: reader.id,
    type: resourceType === 'task' ? 'task_assigned' : 'note_mentioned',
    resourceType,
    resourceId: randomUUID(),
    projectId: source,
    actorId: null,
    payload: null,
    readAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  }));
  const contexts = rows.map((row) => ({
    id: row.id,
    projectId: destination,
    projectName: 'Authorized destination',
    taskTitle: row.resourceType === 'task' ? 'Moved task' : null,
    projectLevel: 'read',
  }));
  mocks.select
    .mockImplementationOnce(() => queryResult(rows))
    .mockImplementationOnce(() => queryResult(contexts))
    .mockImplementationOnce(() => queryResult([{ value: 2 }]));

  const result = await listNotifications(reader, { unread: false });

  expect(mocks.select.mock.calls[1]?.[0]).toHaveProperty('projectId', notifications.projectId);
  expect(result.unreadCount).toBe(2);
  expect(result.items).toHaveLength(2);
  for (const item of result.items) {
    expect(item.projectId).toBe(destination);
    expect(item.context.projectName).toBe('Authorized destination');
    expect(item.context).not.toHaveProperty('projectId');
  }
});
