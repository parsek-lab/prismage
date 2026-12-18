import { z } from 'zod';
import { idSchema, publicUserSchema } from './auth';

export const RESOURCE_TYPES = ['project', 'property', 'note', 'task', 'asset_link'] as const;
export const ITEM_RESOURCE_TYPES = ['property', 'note', 'task', 'asset_link'] as const;
export const resourceTypeSchema = z.enum(RESOURCE_TYPES);
export type ResourceType = z.infer<typeof resourceTypeSchema>;
export type ItemResourceType = (typeof ITEM_RESOURCE_TYPES)[number];

export const PROJECT_LEVELS = ['read', 'write'] as const;
export const projectLevelSchema = z.enum(PROJECT_LEVELS);
export type ProjectLevel = z.infer<typeof projectLevelSchema>;

export const TEAM_NAME_MAX = 100;
// Stored name of every private team; the web shows a translated label instead.
export const PRIVATE_TEAM_NAME = '__private__';
const teamNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(TEAM_NAME_MAX)
  .refine((name) => name.toLowerCase() !== PRIVATE_TEAM_NAME);

// Display name of a private team's owner, never an identity: `name` stays the stored value.
// Optional with a null default, so a new client still parses a server that omits the field.
const ownerNameSchema = z.string().nullable().optional().default(null);

// Picker directory: readable by every user, so it carries id, name and a display-only owner name.
export const teamSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  ownerName: ownerNameSchema,
});
export const teamsSchema = z.strictObject({ items: z.array(teamSchema) });
export type Team = z.infer<typeof teamSchema>;
export const teamListQuerySchema = z.strictObject({ mine: z.enum(['true', 'false']).optional() });

export const adminTeamSchema = teamSchema.extend({
  createdAt: z.iso.datetime(),
  // Set on a user's private team, which cannot be renamed, deleted or given other members.
  owner: publicUserSchema.nullable(),
  members: z.array(publicUserSchema),
});
export const adminTeamsSchema = z.strictObject({ items: z.array(adminTeamSchema) });
export type AdminTeam = z.infer<typeof adminTeamSchema>;
export const teamInputSchema = z.strictObject({ name: teamNameSchema });
export const replaceTeamMembersSchema = z.strictObject({
  userIds: z
    .array(idSchema)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, { path: ['userIds'] }),
});

export const teamGrantInputSchema = z.strictObject({
  teamId: idSchema,
  level: projectLevelSchema.optional(),
});
export type TeamGrantInput = z.infer<typeof teamGrantInputSchema>;
export const teamGrantsInputSchema = z
  .array(teamGrantInputSchema)
  .max(200)
  .refine((teams) => new Set(teams.map((team) => team.teamId)).size === teams.length, {
    path: ['teams'],
  });
export const teamGrantSchema = z.strictObject({ teamId: idSchema, level: projectLevelSchema });
export type TeamGrant = z.infer<typeof teamGrantSchema>;

// A project always keeps at least one team.
export const projectTeamsInputSchema = teamGrantsInputSchema.refine((teams) => teams.length > 0, {
  path: ['teams'],
});
export const replaceProjectTeamsSchema = z.strictObject({ teams: projectTeamsInputSchema });
export const projectTeamSchema = teamSchema.extend({ level: projectLevelSchema });
export const projectTeamsSchema = z.strictObject({ items: z.array(projectTeamSchema) });
export type ProjectTeam = z.infer<typeof projectTeamSchema>;

/** `null` inherits from the project; a list, even an empty one, overrides it. */
export const itemTeamsInputSchema = teamGrantsInputSchema.nullable();
export type ItemTeamsInput = z.infer<typeof itemTeamsInputSchema>;
export const itemAccessShape = { teamOverride: z.boolean(), teams: z.array(teamGrantSchema) };
