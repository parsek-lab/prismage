import { z } from 'zod';
import { cliSummarySchema, type Summary } from 'shared';
import { CliError, type Profile } from '../config';
import { Client, human, type Args, type IO } from '../context';

type SummaryEntry = {
  ok: boolean;
  profile: string;
  url: string;
  counts?: Summary;
  error?: { code: string };
};

function errorCode(error: unknown) {
  if (error instanceof z.ZodError) return 'INVALID_RESPONSE';
  if (!(error instanceof CliError)) return 'CLI_ERROR';
  const code = (error.envelope as { error?: { code?: unknown } } | undefined)?.error?.code;
  return typeof code === 'string'
    ? code
    : (error.message.match(/^[A-Z_]+(?=:)/)?.[0] ?? 'CLI_ERROR');
}

/** One read-only `GET /summary` per profile; a failing profile never hides the others. */
export async function summary(
  profiles: [string, Profile][],
  args: Args,
  io: IO,
  fetcher?: typeof fetch,
) {
  const entries = await Promise.all(
    profiles.map(async ([name, profile]): Promise<SummaryEntry> => {
      const entry: SummaryEntry = { ok: false, profile: name, url: profile.url };
      try {
        const { unreadNotifications, overdue, dueSoon, todo, doing } = cliSummarySchema.parse(
          await new Client(profile, args, io, fetcher).request('/summary'),
        );
        entry.counts = { unreadNotifications, overdue, dueSoon, todo, doing };
        entry.ok = true;
      } catch (error) {
        entry.error = { code: errorCode(error) };
      }
      return entry;
    }),
  );
  return { profiles: entries };
}

export function summaryText({ profiles }: { profiles: SummaryEntry[] }) {
  return profiles
    .map((entry) => {
      const head = `${human(entry.profile)}  ${human(entry.url)}`;
      if (!entry.counts) return `${head}\n  error: ${entry.error?.code ?? 'CLI_ERROR'}`;
      const c = entry.counts;
      return `${head}\n  unread notifications: ${c.unreadNotifications}\n  tasks: overdue ${c.overdue} · due soon ${c.dueSoon} · todo ${c.todo} · doing ${c.doing}`;
    })
    .join('\n\n');
}
