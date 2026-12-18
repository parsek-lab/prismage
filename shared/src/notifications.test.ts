import { expect, it } from 'vitest';
import { notificationSchema } from './notifications';
import { defaultPushPreferences, pushPreferencePatchSchema } from './push';

const id = '00000000-0000-4000-8000-000000000001';
const event = {
  id,
  type: 'task_note_added',
  resourceType: 'note',
  resourceId: id,
  projectId: id,
  actor: null,
  context: { projectName: 'Project', taskTitle: null, projectLevel: 'read' },
  payload: null,
  readAt: null,
  createdAt: '2026-11-13T00:00:00.000Z',
};

it('accepts task note events without body/title payload and defaults their push consent off', () => {
  expect(notificationSchema.parse(event)).toEqual(event);
  expect(
    notificationSchema.safeParse({ ...event, payload: { body: 'Content must not be copied' } })
      .success,
  ).toBe(false);
  expect(defaultPushPreferences().types.task_note_added).toBe(false);
  expect(
    pushPreferencePatchSchema.parse({ revision: 2, types: { task_note_added: true } }),
  ).toEqual({ revision: 2, types: { task_note_added: true } });
  expect(
    pushPreferencePatchSchema.safeParse({ revision: 2, types: { unknown_future_event: true } })
      .success,
  ).toBe(false);
});
