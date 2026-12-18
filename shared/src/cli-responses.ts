import { z } from 'zod';
import { meSchema, publicUserSchema } from './auth';
import { deviceStartedSchema, deviceTokenSchema } from './cli';
import { summarySchema } from './summary';
import { taskRefSchema, taskSchema } from './tasks';
import { teamGrantSchema } from './teams';

/**
 * Response schemas parsed by an installed CLI.
 *
 * An installed CLI keeps talking to newer servers, so additive response fields
 * and a different device-code interval must not fail the parse: every object
 * here tolerates unknown keys and the device timings accept any positive value.
 * The server keeps the strict schemas for its own output and for request bodies;
 * these variants are the client-side compatibility layer only.
 */
const positiveSeconds = z.number().int().positive();

const cliPublicUserSchema = z.looseObject(publicUserSchema.shape);

export const cliMeSchema = z.looseObject(meSchema.shape);

const cliTaskRefSchema = z.looseObject(taskRefSchema.shape);

const cliTeamGrantSchema = z.looseObject(teamGrantSchema.shape);

export const cliTaskSchema = z.looseObject({
  ...taskSchema.shape,
  assignee: cliPublicUserSchema.nullable(),
  parent: cliTaskRefSchema.nullable(),
  // Missing on servers older than the task grid effort.
  effort: z.looseObject(taskSchema.shape.effort.shape).optional(),
  teams: z.array(cliTeamGrantSchema),
  createdBy: cliPublicUserSchema,
});

export const cliDeviceStartedSchema = z.looseObject({
  ...deviceStartedSchema.shape,
  interval: positiveSeconds,
  expiresIn: positiveSeconds,
});

export const cliDeviceTokenSchema = z.looseObject({
  ...deviceTokenSchema.shape,
  user: z.looseObject(deviceTokenSchema.shape.user.shape),
});

export const cliSummarySchema = z.looseObject(summarySchema.shape);
