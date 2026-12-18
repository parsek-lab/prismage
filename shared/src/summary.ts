import { z } from 'zod';

const countSchema = z.number().int().nonnegative();

/** Caller's counts behind `GET /api/summary`; never marks anything read. */
export const summarySchema = z.strictObject({
  unreadNotifications: countSchema,
  /** Assigned to the caller, not done/archived, due before today (server UTC). */
  overdue: countSchema,
  /** Assigned to the caller, not done/archived, due today to today + 2 days. */
  dueSoon: countSchema,
  todo: countSchema,
  doing: countSchema,
});
export type Summary = z.infer<typeof summarySchema>;
