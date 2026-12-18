import { openAsBlob } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createRequire } from 'node:module';
import { z } from 'zod';
import {
  ASSET_CONTRACT_HEADER,
  assetDetailV2Schema,
  assetListQuerySchema,
  assetPathnameSchema,
  assetRenameSchema,
  assetsV2Schema,
  createProjectAssetSchema,
  idSchema,
  moveItemSchema,
  projectAssetListQuerySchema,
  projectAssetFilterOptionsQuerySchema,
  projectAssetV2Schema,
  projectAssetsV2Schema,
  updateProjectAssetSchema,
  uploadSettingsSchema,
} from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';
import { childScope, querySuffix, taskItemScope } from '../query';
import { ITEM_TEAM_FLAGS, itemTeams } from './teams';

export const assetsHelp = `assets list [--q <text>] | show <asset-id>
assets project <project-id> [--tag <tag>] [--q <text>] [--kind file|link] [--include-children] [--hide-task-items]
assets filter-options <project-id> [--include-children] [--hide-task-items]
assets use-as-cover <link-id>
assets add-link <project-id> <http-url> --name <name>
assets link <project-id> <asset-id>
assets rename <asset-id> --name <name>
assets tags <link-id> [--tag <tag>...|--clear-tags] [--teams <teamId>[:level]...|--clear-teams|--inherit-teams]
assets detach <link-id>   (removes the task link only; the asset stays in its project)
assets unlink <link-id> [--yes]   (deprecated alias of detach; never deletes the asset)
assets move <link-id> --project <project-id>   (project links only, no task link anywhere on the asset)
assets delete <asset-id> [--yes]   (deletes the asset, its stored file and every link)
assets upload <project-id> <file-path> [--name <name>]
assets download <asset-id> <new-file-path>`;

export async function assets(client: Client, args: Args) {
  const [, action, id, value, ...extra] = args.positionals;
  if (extra.length) throw new CliError('Too many arguments.');
  if (action === 'list' && !id) {
    allowFlags(args, ['q']);
    const query = checked(
      assetListQuerySchema,
      args.values.q === undefined ? {} : { q: args.values.q },
    );
    return assetsV2Schema.parse(await client.request(`/assets?${new URLSearchParams(query)}`));
  }
  if (!id) throw new CliError(assetsHelp);
  checked(idSchema, id);
  if ((action === 'project' || action === 'filter-options') && !value) {
    allowFlags(
      args,
      action === 'project'
        ? ['tag', 'q', 'kind', 'include-children', 'hide-task-items']
        : ['include-children', 'hide-task-items'],
    );
    const v = args.values;
    if ((v.tag?.length ?? 0) > 1) throw new CliError('Choose at most one --tag filter.');
    const path = `/projects/${id}/assets${
      action === 'filter-options' ? '/filter-options' : ''
    }${querySuffix(
      action === 'project' ? projectAssetListQuerySchema : projectAssetFilterOptionsQuerySchema,
      {
        ...(v.tag?.[0] === undefined ? {} : { tag: v.tag[0] }),
        ...(v.q === undefined ? {} : { q: v.q }),
        ...(v.kind === undefined ? {} : { kind: v.kind }),
        ...childScope(v['include-children']),
        ...taskItemScope(v['hide-task-items']),
      },
    )}`;
    const data = await client.request(path);
    // Facets are not asset links; only the two list shapes are parsed against the V2 contract.
    return action === 'project' ? projectAssetsV2Schema.parse(data) : data;
  }
  if (action === 'use-as-cover' && !value) {
    allowFlags(args, []);
    return projectAssetV2Schema.parse(
      await client.request(`/project-assets/${id}/use-as-cover`, 'POST'),
    );
  }
  if (action === 'show' && !value) {
    allowFlags(args, []);
    return assetDetailV2Schema.parse(await client.request(`/assets/${id}`));
  }
  if (action === 'rename' && !value) {
    allowFlags(args, ['name']);
    if (args.values.name === undefined) throw new CliError('Expected --name <new name>.');
    const input = checked(assetRenameSchema, { name: args.values.name });
    return assetDetailV2Schema.parse(await client.request(`/assets/${id}`, 'PATCH', input));
  }
  if (action === 'add-link' && value) {
    allowFlags(args, ['name']);
    const input = checked(createProjectAssetSchema, {
      kind: 'link',
      name: args.values.name,
      url: value,
    });
    return projectAssetV2Schema.parse(
      await client.request(`/projects/${id}/assets`, 'POST', input),
    );
  }
  if (action === 'link' && value) {
    allowFlags(args, []);
    const input = checked(createProjectAssetSchema, { kind: 'existing', assetId: value });
    return projectAssetV2Schema.parse(
      await client.request(`/projects/${id}/assets`, 'POST', input),
    );
  }
  if (action === 'tags' && !value) {
    allowFlags(args, ['tag', 'clear-tags', ...ITEM_TEAM_FLAGS]);
    if (args.values['clear-tags'] && args.values.tag !== undefined)
      throw new CliError('Provide either --tag or --clear-tags, not both.');
    const access = itemTeams(args.values);
    if (!args.values.tag?.length && !args.values['clear-tags'] && !('teams' in access))
      throw new CliError(
        'Expected at least one --tag, --clear-tags, --teams, --clear-teams or --inherit-teams.',
      );
    return projectAssetV2Schema.parse(
      await client.request(
        `/project-assets/${id}`,
        'PATCH',
        checked(updateProjectAssetSchema, {
          ...(args.values['clear-tags']
            ? { tags: [] }
            : args.values.tag?.length
              ? { tags: args.values.tag }
              : {}),
          ...access,
        }),
      ),
    );
  }
  if (action === 'move' && !value) {
    allowFlags(args, ['project']);
    const input = checked(moveItemSchema, { projectId: args.values.project });
    return projectAssetV2Schema.parse(
      await client.request(`/project-assets/${id}/move`, 'POST', input),
    );
  }
  if ((action === 'detach' || action === 'unlink') && !value) {
    // `unlink` is a deprecated alias of `detach`: both remove a task link and keep the asset.
    allowFlags(args, action === 'unlink' ? ['yes'] : []);
    if (action === 'unlink' && !args.values.json)
      client.io.err(
        'DEPRECATED: assets unlink is now an alias of assets detach; it keeps the asset.',
      );
    return client.request(`/project-assets/${id}`, 'DELETE');
  }
  if (action === 'delete' && !value) {
    allowFlags(args, ['yes']);
    await client.confirm('Permanently delete this asset, its file and all project links?');
    return client.request(`/assets/${id}`, 'DELETE');
  }
  if (action === 'upload' && value) {
    allowFlags(args, ['name']);
    return uploadFile(client, id, value, args.values.name);
  }
  if (action === 'download' && value) {
    allowFlags(args, []);
    return downloadFile(client, id, value);
  }
  throw new CliError(assetsHelp);
}

export async function uploadFile(
  client: Client,
  projectId: string,
  path: string,
  suppliedName?: string,
  taskId?: string,
) {
  const name = suppliedName ?? basename(path);
  const types: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.csv': 'text/csv',
    '.zip': 'application/zip',
    '.mp4': 'video/mp4',
  };
  const contentType = types[extname(name).toLowerCase()] ?? 'application/octet-stream';
  let blob: Blob;
  try {
    blob = await openAsBlob(resolve(path), { type: contentType });
  } catch {
    throw new CliError('Cannot read the upload file.');
  }
  const settings = uploadSettingsSchema.parse(await client.request('/settings/upload'));
  if (blob.size > settings.maxBytes || !settings.allowedTypes.some((type) => type === contentType))
    throw new CliError('File exceeds upload limits or its type is not allowed.', 6);
  const { pathname } = assetPathnameSchema.parse(
    await client.request(`/projects/${projectId}/assets/pathname`, 'POST', { name }),
  );
  // Retrieve the scoped client token through Client: bearer redirects stay disabled.
  const { clientToken } = z.object({ clientToken: z.string() }).parse(
    await client.request('/assets/upload-token', 'POST', {
      type: 'blob.generate-client-token',
      payload: {
        pathname,
        multipart: blob.size > 4 * 1024 * 1024,
        clientPayload: JSON.stringify({ projectId, name, taskId }),
      },
    }),
  );
  // The dependency-free ESM CLI bundles SDK CommonJS internals. Supply their
  // built-in-module require only while loading/using the SDK, then restore it.
  const runtime = globalThis as typeof globalThis & { require?: NodeRequire };
  const previousRequire = runtime.require;
  try {
    runtime.require ??= createRequire(import.meta.url);
    const { put } = await import('@vercel/blob/client');
    await put(pathname, blob, {
      access: 'private',
      token: clientToken,
      contentType,
      multipart: blob.size > 4 * 1024 * 1024,
    });
  } catch {
    throw new CliError('Upload failed. No ready asset was created.');
  } finally {
    if (previousRequire === undefined) Reflect.deleteProperty(runtime, 'require');
  }
  return projectAssetV2Schema.parse(
    await client.request(`/assets/${pathname.split('/')[1]!}/complete`, 'POST', {
      projectId,
      taskId,
    }),
  );
}

async function downloadFile(client: Client, id: string, path: string) {
  const asset = assetDetailV2Schema.parse(await client.request(`/assets/${id}`));
  if (asset.kind !== 'file')
    throw new CliError('External links have no file. Use assets show to read the URL.');
  let response: Response;
  try {
    response = await client.fetcher(`${client.profile.url}/api/assets/${id}/download`, {
      // First-party binary request: opt into the asset contract, then never forward any application
      // credential or marker to the external signed store URL.
      headers: {
        Authorization: `Bearer ${client.profile.token}`,
        [ASSET_CONTRACT_HEADER]: '1',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 302) {
      const location = new URL(response.headers.get('Location') ?? '');
      if (location.protocol !== 'https:') throw new Error('Invalid download redirect');
      // No credentials or diagnostics on the signed-URL request.
      response = await client.fetcher(location, {
        redirect: 'error',
        signal: AbortSignal.timeout(300_000),
      });
    }
  } catch {
    throw new CliError('Download failed. Check connectivity and permissions.');
  }
  if (!response.ok || !response.body)
    throw new CliError('Download failed. Check permissions and retry.');
  const destination = resolve(path);
  let file;
  try {
    file = await open(destination, 'wx', 0o600);
  } catch {
    throw new CliError('Cannot create the destination. Existing files are never overwritten.');
  }
  try {
    await pipeline(Readable.fromWeb(response.body), file.createWriteStream());
  } catch {
    await file.close().catch(() => undefined);
    await unlink(destination).catch(() => undefined);
    throw new CliError('Download interrupted. The partial file was removed.');
  }
  const result = { id, path: destination, sizeBytes: asset.sizeBytes };
  client.lastJson = JSON.stringify(result);
  return result;
}
