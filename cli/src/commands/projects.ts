import {
  createProjectSchema,
  idSchema,
  projectDeleteSchema,
  projectDeletionPreviewSchema,
  projectListQuerySchema,
  replaceProjectTeamsSchema,
  updateProjectSchema,
} from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { inventoryLine } from '../lifecycle-display';
import { checked } from '../validation';
import { parseTeams } from './teams';

/**
 * Lifecycle inventories are never truncated: every full name and full id is listed, with the name
 * rendered through the terminal-safe codec so an untrusted name cannot inject terminal controls.
 */
function groupLines(
  label: string,
  assets: { name: string; id: string }[],
  selection: Set<string> | 'delete',
) {
  if (!assets.length) return `${label}: none`;
  return `${label} (${assets.length}):\n${assets
    .map((asset) => inventoryLine(asset, selection))
    .join('\n')}`;
}

export async function projects(client: Client, args: Args) {
  const [, action, id, ...extra] = args.positionals;
  const v = args.values;
  if (action === 'teams') {
    const setting = id === 'set';
    const projectId = setting ? extra[0] : id;
    if (!projectId || extra.length !== (setting ? 1 : 0))
      throw new CliError(
        'Expected projects teams <id> or projects teams set <id> --team <teamId>[:level]...',
      );
    checked(idSchema, projectId);
    allowFlags(args, setting ? ['team'] : []);
    if (!setting) return client.request(`/projects/${projectId}/teams`);
    if (!v.team?.length) throw new CliError('Pass at least one --team.');
    return client.request(
      `/projects/${projectId}/teams`,
      'PUT',
      checked(replaceProjectTeamsSchema, { teams: parseTeams(v.team) }),
    );
  }
  if (extra.length) throw new CliError('Too many arguments.');
  if (action === 'list' && !id) {
    allowFlags(args, ['status', 'q', 'has-open-tasks', 'has-todo-tasks', 'has-my-todo-tasks']);
    const query = checked(projectListQuerySchema, {
      ...(v.status !== undefined ? { status: v.status } : {}),
      ...(v.q !== undefined ? { q: v.q } : {}),
      ...(v['has-open-tasks'] ? { hasOpenTasks: 'true' } : {}),
      ...(v['has-todo-tasks'] ? { hasTodoTasks: 'true' } : {}),
      ...(v['has-my-todo-tasks'] ? { hasMyTodoTasks: 'true' } : {}),
    });
    return client.request(`/projects?${new URLSearchParams(query)}`);
  }
  if (action === 'create' && !id) {
    allowFlags(args, ['name', 'description', 'status', 'team']);
    const input = checked(createProjectSchema, {
      name: v.name,
      ...fields(v),
      ...(v.team ? { teams: parseTeams(v.team) } : {}),
    });
    return client.request('/projects', 'POST', input);
  }
  if (!id) throw new CliError('Expected projects list|show|create|update|teams|cover|delete.');
  checked(idSchema, id);
  if (action === 'show') {
    allowFlags(args, []);
    return client.request(`/projects/${id}`);
  }
  if (action === 'update') {
    allowFlags(args, ['name', 'description', 'clear-description', 'status']);
    const input = checked(updateProjectSchema, {
      ...(v.name !== undefined ? { name: v.name } : {}),
      ...fields(v),
    });
    return client.request(`/projects/${id}`, 'PATCH', input);
  }
  if (action === 'cover') {
    allowFlags(args, ['link', 'clear']);
    if ((v.link !== undefined) === (v.clear === true))
      throw new CliError('Pass exactly one of --link <link-id> or --clear.');
    const input = checked(updateProjectSchema, { coverLinkId: v.clear ? null : v.link });
    return client.request(`/projects/${id}`, 'PATCH', input);
  }
  if (action === 'parent') {
    allowFlags(args, ['project', 'clear']);
    if ((v.project !== undefined) === (v.clear === true))
      throw new CliError('Pass exactly one of --project <parent-id> or --clear.');
    const input = checked(updateProjectSchema, { parentId: v.clear ? null : v.project });
    return client.request(`/projects/${id}`, 'PATCH', input);
  }
  if (action === 'delete') {
    allowFlags(args, ['assets', 'project', 'transfer', 'yes']);
    const choice = v.assets;
    if (choice !== undefined && choice !== 'delete' && choice !== 'reassign')
      throw new CliError('Expected --assets delete|reassign.');
    const transfers = (v.transfer ?? []).map((assetId) => checked(idSchema, assetId));
    if (new Set(transfers).size !== transfers.length)
      throw new CliError('Each --transfer <asset-id> must appear only once.');
    const destination = v.project === undefined ? undefined : checked(idSchema, v.project);
    if (choice !== 'reassign' && (destination !== undefined || transfers.length))
      throw new CliError('--project and --transfer require --assets reassign.');
    if (choice === 'reassign' && destination === undefined)
      throw new CliError('Pass --project <destination-id> with --assets reassign.');
    if (destination === id)
      throw new CliError('The destination project must differ from the project being deleted.');
    // A read-only preview decides the branch: no body-less legacy call is ever sent instead.
    const preview = projectDeletionPreviewSchema.parse(
      await client.request(`/projects/${id}/deletion-preview`),
    );
    const inventory = [...preview.freeAssets, ...preview.taskLinkedAssets];
    // An explicit selection is validated before any branch can mutate: an empty inventory never
    // excuses an unknown --transfer, and --yes never bypasses it.
    const inventoryIds = new Set(inventory.map((asset) => asset.id));
    for (const assetId of transfers)
      if (!inventoryIds.has(assetId))
        throw new CliError(`Asset ${assetId} is not in the assets of this project.`);
    if (!inventory.length) {
      await client.confirm(
        'Delete this project? Its child projects become independent projects; no asset is affected.',
      );
      return client.request(`/projects/${id}`, 'DELETE');
    }
    if (choice === undefined)
      throw new CliError(
        `This project has assets.\n${groupLines('Free assets', preview.freeAssets, new Set())}\n${groupLines(
          'Task-linked assets',
          preview.taskLinkedAssets,
          new Set(),
        )}\nPass --assets delete or --assets reassign --project <destination-id>.`,
      );
    if (choice === 'delete') {
      client.io.err(
        `Deleting these assets with the project:\n${groupLines(
          'Free assets',
          preview.freeAssets,
          'delete',
        )}\n${groupLines('Task-linked assets', preview.taskLinkedAssets, 'delete')}`,
      );
      await client.confirm(
        'Delete this project and these assets, including their stored files? Child projects become independent projects.',
      );
      return client.request(
        `/projects/${id}`,
        'DELETE',
        checked(projectDeleteSchema, { assets: 'delete', fingerprint: preview.fingerprint }),
      );
    }
    // Without --transfer the selection mirrors the web defaults: every free asset transfers and
    // every task-linked asset is deleted. --transfer replaces it explicitly; an empty explicit
    // selection is not expressible with the current argument parser and is not invented here.
    const selected = new Set(
      transfers.length ? transfers : preview.freeAssets.map((asset) => asset.id),
    );
    const deleted = inventory.filter((asset) => !selected.has(asset.id));
    client.io.err(
      [
        `Destination project: ${destination}`,
        groupLines('Free assets', preview.freeAssets, selected),
        groupLines('Task-linked assets', preview.taskLinkedAssets, selected),
        `Transferring ${selected.size} asset(s); deleting ${deleted.length} asset(s) with the project.`,
        "Transferred assets inherit the destination project's permissions; source overrides are replaced.",
        'Task-linked assets left unselected are deleted with the project.',
      ].join('\n'),
    );
    await client.confirm('Reassign the selected assets and delete the others with the project?');
    return client.request(
      `/projects/${id}`,
      'DELETE',
      checked(projectDeleteSchema, {
        assets: 'reassign',
        fingerprint: preview.fingerprint,
        projectId: destination!,
        transferAssetIds: [...selected],
      }),
    );
  }
  throw new CliError('Unknown projects command.');
}
function fields(v: Args['values']) {
  if (v['clear-description'] && v.description !== undefined)
    throw new CliError('Provide either --description or --clear-description, not both.');
  return {
    ...(v['clear-description'] ? { description: null } : {}),
    ...(v.description !== undefined ? { description: v.description } : {}),
    ...(v.status !== undefined ? { status: v.status } : {}),
  };
}
