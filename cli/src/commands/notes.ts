import {
  cliTaskSchema,
  createNoteSchema,
  idSchema,
  moveItemSchema,
  projectNoteListQuerySchema,
  projectNoteFilterOptionsQuerySchema,
  updateNoteSchema,
} from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';
import { childScope, querySuffix, taskItemScope } from '../query';
import { ITEM_TEAM_FLAGS, itemTeams } from './teams';

export async function notes(client: Client, args: Args) {
  const [, action, id, ...extra] = args.positionals;
  const v = args.values;
  if (extra.length) throw new CliError('Too many arguments.');
  if (action === 'list' || action === 'filter-options') {
    allowFlags(
      args,
      action === 'list'
        ? ['q', 'author', 'include-children', 'hide-task-items']
        : ['include-children', 'hide-task-items'],
    );
    if (!id) throw new CliError('Expected a project id.');
    checked(idSchema, id);
    return client.request(
      `/projects/${id}/notes${action === 'filter-options' ? '/filter-options' : ''}${querySuffix(
        action === 'list' ? projectNoteListQuerySchema : projectNoteFilterOptionsQuerySchema,
        {
          ...(v.q === undefined ? {} : { q: v.q }),
          ...(v.author === undefined ? {} : { author: v.author }),
          ...childScope(v['include-children']),
          ...taskItemScope(v['hide-task-items']),
        },
      )}`,
    );
  }
  if (!id && !(action === 'create' && v.task))
    throw new CliError('Expected notes list|show|create|update|delete.');
  if (id) checked(idSchema, id);
  if (action === 'move') {
    allowFlags(args, ['project']);
    const input = checked(moveItemSchema, { projectId: v.project });
    return client.request(`/notes/${id}/move`, 'POST', input);
  }
  if (action === 'show') {
    allowFlags(args, []);
    return client.request(`/notes/${id}`);
  }
  if (action === 'create') {
    allowFlags(args, ['body', 'task']);
    const input = checked(createNoteSchema, {
      body: v.body,
      ...(v.task === undefined ? {} : { taskId: v.task }),
    });
    const projectId =
      id ?? cliTaskSchema.parse(await client.request(`/tasks/${input.taskId}`)).projectId;
    return client.request(`/projects/${projectId}/notes`, 'POST', input);
  }
  if (action === 'update') {
    allowFlags(args, ['body', ...ITEM_TEAM_FLAGS]);
    return client.request(
      `/notes/${id}`,
      'PATCH',
      checked(updateNoteSchema, {
        ...(v.body !== undefined ? { body: v.body } : {}),
        ...itemTeams(v),
      }),
    );
  }
  if (action === 'delete') {
    allowFlags(args, ['yes']);
    await client.confirm('Delete this note?');
    return client.request(`/notes/${id}`, 'DELETE');
  }
  throw new CliError('Unknown notes command.');
}
