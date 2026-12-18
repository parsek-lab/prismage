import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { responseError } from './validation';

const secret = `pmg_${'x'.repeat(43)}`;

describe('safe response-schema diagnostics', () => {
  it('redacts dynamic field paths, unexpected keys and custom messages', () => {
    const schema = z.record(
      z.string(),
      z.string().refine(() => false, secret),
    );
    const parsed = schema.safeParse({ [secret]: secret });
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error('Expected invalid response');
    const error = responseError(parsed.error, true)!;
    expect(error.message).toContain('custom at <field>');
    expect(error.message + JSON.stringify(error.envelope)).not.toContain(secret);
    const extra = z.strictObject({}).safeParse({ [secret]: secret });
    if (extra.success) throw new Error('Expected unexpected key');
    const unexpected = responseError(extra.error, true)!;
    expect(unexpected.message).toContain('unrecognized_keys at <root>');
    expect(unexpected.message + JSON.stringify(unexpected.envelope)).not.toContain(secret);
  });
  it('retains only trusted schema names, hides array indexes and bounds diagnostics', () => {
    const schema = z.object({ items: z.array(z.object({ title: z.string() })) });
    const parsed = schema.safeParse({ items: Array.from({ length: 20 }, () => ({ title: 42 })) });
    if (parsed.success) throw new Error('Expected invalid title');
    const error = responseError(parsed.error, true)!;
    const envelope = error.envelope as { error: { issues: { code: string; path: string }[] } };
    expect(envelope.error.issues).toHaveLength(5);
    expect(envelope.error.issues[0]).toEqual({ code: 'invalid_type', path: 'items.[].title' });
    expect(error.exitCode).toBe(1);
  });
  it('does not disclose unknown exceptions', () => {
    expect(responseError(new Error(secret), true)).toBeUndefined();
  });
});
