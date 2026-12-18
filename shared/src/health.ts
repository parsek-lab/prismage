import { z } from 'zod';

/** Payload returned by `GET /api/health`. */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  db: z.boolean(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
