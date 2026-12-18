import {
  cliMeSchema,
  cliTaskSchema,
  createProjectAssetSchema,
  createTaskSchema,
  idSchema,
  moveItemSchema,
  moveTaskRankSchema,
  projectAssetV2Schema,
  projectAssetsV2Schema,
  projectTaskListQuerySchema,
  taskDeleteSchema,
  taskDeletionPreviewSchema,
  taskListQuerySchema,
  taskFilterOptionsQuerySchema,
  taskMovePreviewSchema,
  taskMoveSchema,
  taskParentOptionsQuerySchema,
  tagSchema,
  updateTaskSchema,
} from 'shared';
import { uploadFile } from './assets';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';
import { inventoryLine } from '../lifecycle-display';
import { childScope, querySuffix } from '../query';
import { ITEM_TEAM_FLAGS, itemTeams } from './teams';

function checkedTagsFilter(tags: string[]) {
  // The API uses comma-separated tags; one CLI flag must represent exactly one tag.
  if (tags.some((tag) => tag.includes(',')))
    throw new CliError('A --tag filter cannot contain commas.');
  return tags.map((tag) => checked(tagSchema, tag)).join(',');
}

/**
 * Lifecycle inventories are never truncated: every full name and full id is listed, with the name
 * rendered through the terminal-safe codec so an untrusted name cannot inject terminal controls.
 */
function assetLines(assets: { name: string; id: string }[]) {
  return assets.map((asset) => inventoryLine(asset)).join('\n');
}

function fields(v: Args['values']) {
  if (v['clear-tags'] && v.tag !== undefined)
    throw new CliError('Provide either --tag or --clear-tags, not both.');
  if (v['clear-description'] && v.description !== undefined)
    throw new CliError('Provide either --description or --clear-description, not both.');
  return {
    ...(v['clear-description'] ? { description: null } : {}),
    ...(v['clear-tags'] ? { tags: [] } : v.tag !== undefined ? { tags: v.tag } : {}),
    ...(v.description !== undefined ? { description: v.description } : {}),
    ...(v.status !== undefined ? { status: v.status } : {}),
    ...(v.assignee !== undefined
      ? { assigneeId: v.assignee === 'none' ? null : checked(idSchema, v.assignee) }
      : {}),
    ...(v.due !== undefined ? { dueDate: v.due === 'none' ? null : v.due } : {}),
    ...(v.duration !== undefined
      ? { durationMinutes: v.duration === 'none' ? null : Math.round(Number(v.duration) * 60) }
      : {}),
    ...(v.parent !== undefined
      ? { parentId: v.parent === 'none' ? null : checked(idSchema, v.parent) }
      : {}),
  };
}

export async function tasks(client: Client, args: Args) {
  const [, action, id, ...extra] = args.positionals;
  const v = args.values;
  if (extra.length > (action === 'attach' ? 1 : 0)) throw new CliError('Too many arguments.');
  if (action === 'list') {
    allowFlags(args, [
      'project',
      'due-soon',
      'mine',
      'archived',
      'include-archived',
      'q',
      'status',
      'statuses',
      'hide-done',
      'assignee',
      'tag',
      'include-children',
      'task-project',
    ]);
    if (id) throw new CliError('Expected tasks list [--project <project-id>].');
    if (v.archived && v['include-archived'])
      throw new CliError('Provide at most one of --archived and --include-archived.');
    if (v.archived && v.status !== undefined)
      throw new CliError('Provide either --status or --archived, not both.');
    if (v.mine && v.assignee !== undefined)
      throw new CliError('Provide either --mine or --assignee, not both.');
    if (v['due-soon'] && (v.archived || v['include-archived']))
      throw new CliError(
        '--due-soon never lists archived tasks: drop --archived or --include-archived.',
      );
    if (
      (v.project === undefined || v['due-soon']) &&
      (v['include-children'] !== undefined || v['task-project'] !== undefined)
    )
      throw new CliError(
        '--include-children and --task-project require --project without --due-soon.',
      );
    const filter = {
      ...(v.q === undefined ? {} : { q: v.q }),
      ...(v.status === undefined ? {} : { status: v.status }),
      ...(v.archived ? { status: 'archived' } : {}),
      ...(v.statuses === undefined ? {} : { statuses: v.statuses }),
      ...(v['hide-done'] === undefined ? {} : { hideDone: String(v['hide-done']) }),
      ...(v['include-archived'] ? { includeArchived: 'true' } : {}),
      ...(v.assignee === undefined ? {} : { assigneeId: v.assignee }),
      ...(v.tag === undefined ? {} : { tags: checkedTagsFilter(v.tag) }),
    };
    if (v.project !== undefined && !v['due-soon']) {
      const projectId = checked(idSchema, v.project);
      return client.request(
        `/projects/${projectId}/tasks${querySuffix(projectTaskListQuerySchema, {
          ...(v.mine ? { assignee: 'me' } : v.assignee !== undefined ? { assignee: 'all' } : {}),
          ...filter,
          ...childScope(v['include-children']),
          ...(v['task-project'] === undefined ? {} : { taskProjectId: v['task-project'] }),
        })}`,
      );
    }
    return client.request(
      `/tasks${querySuffix(taskListQuerySchema, {
        assignee: v.mine ? 'me' : 'all',
        ...(v['due-soon'] ? { dueSoon: 'true' } : {}),
        ...(v.project === undefined ? {} : { projectId: v.project }),
        ...filter,
      })}`,
    );
  }
  if (action === 'filter-options' || action === 'parent-options') {
    if (id) throw new CliError('Unexpected arguments.');
    allowFlags(
      args,
      action === 'filter-options' ? ['project', 'include-children'] : ['task', 'project'],
    );
    return client.request(
      `/tasks/${action}${
        action === 'filter-options'
          ? querySuffix(taskFilterOptionsQuerySchema, {
              ...(v.project === undefined ? {} : { projectId: v.project }),
              ...childScope(v['include-children']),
            })
          : querySuffix(taskParentOptionsQuerySchema, {
              ...(v.task === undefined ? {} : { taskId: v.task }),
              ...(v.project === undefined ? {} : { projectId: v.project }),
            })
      }`,
    );
  }
  if (!id) throw new CliError('Expected tasks list|show|create|update|delete|subtasks|schedule.');
  checked(idSchema, id);
  if (action === 'subscribe' || action === 'unsubscribe') {
    allowFlags(args, ['user']);
    if ((v.user?.length ?? 0) > 1) throw new CliError('Provide at most one --user.');
    const userId =
      v.user?.[0] === undefined
        ? cliMeSchema.parse(await client.request('/auth/me')).id
        : checked(idSchema, v.user[0]);
    return client.request(
      `/tasks/${id}/subscribers/${userId}`,
      action === 'subscribe' ? 'PUT' : 'DELETE',
    );
  }
  if (['notes', 'assets', 'subscribers', 'assignees'].includes(action!)) {
    allowFlags(args, []);
    if (action === 'assignees') return client.request(`/projects/${id}/tasks/assignees`);
    const data = await client.request(`/tasks/${id}/${action}`);
    return action === 'assets' ? projectAssetsV2Schema.parse(data) : data;
  }
  if (action === 'rank') {
    allowFlags(args, ['before', 'last']);
    if ((v.before !== undefined) === (v.last === true))
      throw new CliError('Pass exactly one of --before <task-id> or --last.');
    return client.request(
      `/tasks/${id}/rank`,
      'PUT',
      checked(moveTaskRankSchema, { beforeId: v.last ? null : v.before }),
    );
  }
  if (action === 'attach') {
    if (v.link !== undefined)
      throw new CliError(
        'tasks attach --link is no longer supported. Use --file <path> or <http-url> --name <name> to create a task-owned asset.',
      );
    const url = extra[0];
    allowFlags(args, url ? ['name'] : ['file']);
    if (!url === !v.file) throw new CliError('Provide exactly one of <http-url> or --file <path>.');
    const input = url
      ? checked(createProjectAssetSchema, { kind: 'link', name: v.name, url, taskId: id })
      : undefined;
    const task = cliTaskSchema.parse(await client.request(`/tasks/${id}`));
    return input
      ? projectAssetV2Schema.parse(
          await client.request(`/projects/${task.projectId}/assets`, 'POST', input),
        )
      : uploadFile(client, task.projectId, v.file!, undefined, id);
  }
  if (action === 'move') {
    allowFlags(args, ['project', 'yes']);
    const input = checked(moveItemSchema, { projectId: v.project });
    // A read-only preview decides the branch: no body-less legacy call is ever sent instead.
    const preview = taskMovePreviewSchema.parse(
      await client.request(`/tasks/${id}/move-preview?projectId=${input.projectId}`),
    );
    if (!preview.assets.length) return client.request(`/tasks/${id}/move`, 'POST', input);
    client.io.err(
      `Move task and assets to project ${input.projectId}? Assets will inherit its permissions.\n${assetLines(preview.assets)}`,
    );
    await client.confirm(
      'Move the task and its assets? Assets will inherit destination permissions.',
    );
    return client.request(
      `/tasks/${id}/move`,
      'POST',
      checked(taskMoveSchema, { projectId: input.projectId, fingerprint: preview.fingerprint }),
    );
  }
  if (action === 'show') {
    allowFlags(args, []);
    return client.request(`/tasks/${id}`);
  }
  if (action === 'subtasks') {
    allowFlags(args, []);
    return client.request(`/tasks/${id}/subtasks`);
  }
  if (action === 'schedule') {
    allowFlags(args, []);
    return client.request(`/tasks/${id}/schedule`);
  }
  if (action === 'create') {
    allowFlags(args, [
      'title',
      'description',
      'status',
      'assignee',
      'due',
      'duration',
      'parent',
      'tag',
    ]);
    return answeringAccess(
      client,
      `/projects/${id}/tasks`,
      'POST',
      checked(createTaskSchema, { title: v.title, ...fields(v) }),
    );
  }
  if (action === 'update') {
    allowFlags(args, [
      'title',
      'description',
      'status',
      'assignee',
      'due',
      'duration',
      'parent',
      'complete-subtasks',
      'archive-subtasks',
      'tag',
      'clear-tags',
      'clear-description',
      ...ITEM_TEAM_FLAGS,
    ]);
    return answeringAccess(
      client,
      `/tasks/${id}`,
      'PATCH',
      checked(updateTaskSchema, {
        ...(v.title !== undefined ? { title: v.title } : {}),
        ...fields(v),
        ...(v['complete-subtasks'] ? { completeSubtasks: true } : {}),
        ...(v['archive-subtasks'] ? { archiveSubtasks: true } : {}),
        ...itemTeams(v),
      }),
    );
  }
  if (action === 'delete') {
    allowFlags(args, ['assets', 'yes']);
    const choice = v.assets;
    if (choice !== undefined && choice !== 'delete' && choice !== 'leave')
      throw new CliError('Expected --assets delete|leave.');
    const preview = taskDeletionPreviewSchema.parse(
      await client.request(`/tasks/${id}/deletion-preview`),
    );
    if (!preview.assets.length) {
      await client.confirm(
        'Delete this task and its notes? Its direct subtasks are kept and become top-level tasks; no asset is affected.',
      );
      return client.request(`/tasks/${id}`, 'DELETE');
    }
    if (choice === undefined)
      throw new CliError(
        `This task has assets:\n${assetLines(preview.assets)}\nPass --assets delete or --assets leave.`,
      );
    client.io.err(
      choice === 'delete'
        ? `Deleting these assets with the task:\n${assetLines(preview.assets)}`
        : `Leaving these assets in their project:\n${assetLines(preview.assets)}`,
    );
    await client.confirm(
      choice === 'delete'
        ? 'Delete this task, its notes and these assets, including their stored files?'
        : 'Delete this task and leave these assets in the project?',
    );
    return client.request(
      `/tasks/${id}`,
      'DELETE',
      checked(taskDeleteSchema, { assets: choice, fingerprint: preview.fingerprint }),
    );
  }
  throw new CliError('Unknown tasks command.');
}

const READ_ONLY = 'ASSIGNEE_READ_ONLY: The assignee would only be able to read this task.';
const NO_TERMINAL = {
  POST: `${READ_ONLY} Answering requires an interactive terminal. Without one, create the task unassigned, then run tasks update <id> --assignee <user-id> --teams <teamId>:write ...`,
  PATCH: `${READ_ONLY} Answering requires an interactive terminal; to give write without a prompt, pass --teams <teamId>:write for the teams that should write.`,
};
const UNAVAILABLE = {
  NO_ASSOCIATED_TEAMS: 'Yes is not available: no team is associated with this task.',
  ASSIGNEE_NOT_IN_ASSOCIATED_TEAMS:
    'Yes is not available: the assignee is not in any team associated with this task.',
};

/**
 * Sends a task create or update; on ASSIGNEE_READ_ONLY asks once in a terminal (never through
 * --yes) and resends the same body with the answer. Without a terminal it fails without reading
 * stdin. Errors of the resend, including a second ASSIGNEE_READ_ONLY, are reported as they are.
 */
async function answeringAccess(
  client: Client,
  path: string,
  method: 'POST' | 'PATCH',
  body: Record<string, unknown>,
) {
  try {
    return await client.request(path, method, body);
  } catch (error) {
    const access =
      error instanceof CliError && error.details?.code === 'ASSIGNEE_READ_ONLY'
        ? error.details.assigneeAccess
        : undefined;
    if (!access) throw error;
    if (!client.io.isTTY) throw new CliError(NO_TERMINAL[method], 6, (error as CliError).envelope);
    const unavailable = access.reason && UNAVAILABLE[access.reason];
    client.io.err(unavailable ? `${READ_ONLY} ${unavailable}` : READ_ONLY);
    const answer = await client.io.choose(
      unavailable
        ? 'Keep the assignee read-only? n = no, save read-only; c = cancel [n/C] '
        : 'Make the task editable? y = yes, the associated teams get write; n = no, save read-only; c = cancel [y/n/C] ',
    );
    if (answer === 'yes' && unavailable) client.io.err(unavailable);
    if (answer === 'cancel' || (answer === 'yes' && unavailable)) throw new CliError('Cancelled.');
    return client.request(path, method, {
      ...body,
      assigneeAccess: answer === 'yes' ? 'make-editable' : 'read-only',
      accessPrecondition: access.precondition,
    });
  }
}
