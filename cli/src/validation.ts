import { z } from 'zod';
import { meSchema, taskSchema } from 'shared';
import { CliError } from './config';

// Only trusted schema field names may appear in diagnostics, never response keys or values.
const responseFields = new Set([
  'items',
  ...Object.keys(meSchema.shape),
  ...Object.keys(taskSchema.shape),
]);

export function responseError(error: unknown, verbose: boolean): CliError | undefined {
  if (!(error instanceof z.ZodError)) return;
  const message =
    'Server response does not match this CLI version. Install the matching CLI from <APP_URL>/cli/prismage-cli.tgz.';
  const issues = error.issues.slice(0, 5).map((issue) => ({
    code: issue.code,
    path:
      issue.path
        .slice(0, 6)
        .map((part) =>
          typeof part === 'number'
            ? '[]'
            : responseFields.has(String(part))
              ? String(part)
              : '<field>',
        )
        .join('.') || '<root>',
  }));
  const details = verbose
    ? ` Schema issues: ${issues.map((issue) => `${issue.code} at ${issue.path}`).join('; ')}.`
    : '';
  return new CliError(`INVALID_RESPONSE: ${message}${details}`, 1, {
    error: { code: 'INVALID_RESPONSE', message, ...(verbose ? { issues } : {}) },
  });
}

export function checked<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new CliError('Invalid or missing arguments. Run prismage --help.');
  return result.data;
}
