import { randomUUID } from 'node:crypto';
import {
  createPropertySchema,
  idSchema,
  movePropertySchema,
  propertyListQuerySchema,
  suggestionQuerySchema,
  tagSuggestionQuerySchema,
  filterOptionsQuerySchema,
  updatePropertySchema,
} from 'shared';
import { CliError } from '../config';
import { allowFlags, type Args, type Client } from '../context';
import { checked } from '../validation';
import { childScope, querySuffix } from '../query';
import { ITEM_TEAM_FLAGS, itemTeams } from './teams';
import { decryptProperties, propertyInputValue } from '../property-crypto';

const VALUE_FLAGS = ['value', 'value-file', 'encrypt', 'encryption-key'];
const READ_FLAGS = ['decrypt', 'encryption-key'];

function checkReadFlags(args: Args) {
  if (!!args.values.decrypt !== (args.values['encryption-key'] !== undefined))
    throw new CliError('Use --decrypt and --encryption-key <path> together.');
}

export async function properties(client: Client, args: Args) {
  const [, action, id, ...extra] = args.positionals;
  const v = args.values;
  if (extra.length) throw new CliError('Too many arguments.');
  if (action === 'keys' || action === 'tags') {
    if (id) throw new CliError('Unexpected arguments.');
    allowFlags(args, action === 'tags' ? ['q', 'project', 'include-children'] : ['q']);
    return client.request(
      `/suggestions/${action}${querySuffix(
        action === 'tags' ? tagSuggestionQuerySchema : suggestionQuerySchema,
        {
          ...(v.q === undefined ? {} : { q: v.q }),
          ...(v.project === undefined ? {} : { projectId: v.project }),
          ...childScope(v['include-children']),
        },
      )}`,
    );
  }
  if (action === 'filter-options') {
    allowFlags(args, ['include-children']);
    checked(idSchema, id);
    return client.request(
      `/projects/${id}/properties/filter-options${querySuffix(filterOptionsQuerySchema, childScope(v['include-children']))}`,
    );
  }
  if (action === 'show') {
    allowFlags(args, READ_FLAGS);
    checked(idSchema, id);
    checkReadFlags(args);
    return decryptProperties(client, await client.request(`/properties/${id}`), false);
  }
  if (action === 'list') {
    if (!id) throw new CliError('Expected a project id.');
    allowFlags(args, ['key', 'tag', 'q', 'include-children', ...READ_FLAGS]);
    checkReadFlags(args);
    if ((v.tag ?? []).length > 1) throw new CliError('Choose at most one --tag filter.');
    checked(idSchema, id);
    return decryptProperties(
      client,
      await client.request(
        `/projects/${id}/properties${querySuffix(propertyListQuerySchema, {
          ...(v.key === undefined ? {} : { key: v.key }),
          ...(v.tag?.[0] === undefined ? {} : { tag: v.tag[0] }),
          ...(v.q === undefined ? {} : { q: v.q }),
          ...childScope(v['include-children']),
        })}`,
      ),
      true,
    );
  }
  if (v['clear-tags'] && v.tag !== undefined)
    throw new CliError('Provide either --tag or --clear-tags, not both.');
  const input = {
    ...(v['clear-tags'] ? { tags: [] } : {}),
    ...(v.key === undefined ? {} : { key: v.key }),
    ...(v.tag === undefined ? {} : { tags: v.tag }),
  };
  if (action === 'create') {
    if (!id) throw new CliError('Expected a project id.');
    allowFlags(args, ['key', 'tag', ...VALUE_FLAGS]);
    checked(idSchema, id);
    const value = await propertyInputValue(client, randomUUID());
    return client.request(
      `/projects/${id}/properties`,
      'POST',
      checked(createPropertySchema, { ...input, value, ...(v.encrypt ? { encrypted: true } : {}) }),
    );
  }
  if (!id)
    throw new CliError(
      'Expected properties list|show|create|update|delete|keys|tags|keygen|key-export.',
    );
  checked(idSchema, id);
  if (action === 'update') {
    allowFlags(args, ['key', 'tag', 'clear-tags', ...VALUE_FLAGS, ...ITEM_TEAM_FLAGS]);
    const value = await propertyInputValue(client, id);
    return client.request(
      `/properties/${id}`,
      'PATCH',
      checked(updatePropertySchema, {
        ...input,
        ...(value === undefined ? {} : { value }),
        ...(v.encrypt ? { encrypted: true } : {}),
        ...itemTeams(v),
      }),
    );
  }
  if (action === 'move') {
    allowFlags(args, ['project', 'allow-duplicate-key']);
    const input = checked(movePropertySchema, {
      projectId: v.project,
      ...(v['allow-duplicate-key'] && { allowDuplicateKey: true }),
    });
    try {
      return await client.request(`/properties/${id}/move`, 'POST', input);
    } catch (error) {
      if (error instanceof CliError && error.message.startsWith('CONFLICT:'))
        throw new CliError(
          'CONFLICT: This key already exists in the destination project. Pass --allow-duplicate-key to repeat it there.',
          error.exitCode,
          error.envelope,
        );
      throw error;
    }
  }
  if (action === 'delete') {
    allowFlags(args, ['yes']);
    await client.confirm('Delete this property?');
    return client.request(`/properties/${id}`, 'DELETE');
  }
  throw new CliError('Unknown properties command.');
}
