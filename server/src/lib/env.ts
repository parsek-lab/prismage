import { z } from 'zod';

const baseSchema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_URL: z.url(),
  // Temporary password login: only the exact value `true` enables it.
  PASSWORD_LOGIN_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
});
const envSchema = baseSchema.extend({
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  INITIAL_ADMIN_EMAIL: z.string().trim().toLowerCase().pipe(z.email()),
});
export type Env = z.infer<typeof envSchema>;

function parse<T extends z.ZodType>(schema: T): z.infer<T> {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid environment configuration for: ${fields.join(', ')}`);
  }
  return parsed.data;
}

// Database tools and health checks do not require OAuth credentials.
export function getBaseEnv() {
  return parse(baseSchema);
}
export function getEnv(): Env {
  return parse(envSchema);
}
/** Interface the Node API binds to: loopback unless `API_HOST` says otherwise. */
export function apiHost(env: NodeJS.ProcessEnv = process.env): string {
  return env.API_HOST?.trim() || '127.0.0.1';
}
export function appOrigin(): string {
  return new URL(getBaseEnv().APP_URL).origin;
}
