import { expect, it } from 'vitest';
import { help, run } from './run';
import { guideTopics } from './guide';

async function call(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(
    argv,
    { out: (s: string) => out.push(s), err: (s: string) => err.push(s) } as never,
    {
      path: '/nonexistent/prismage-config.json',
      fetcher: (() => {
        throw new Error('guide must not use the network');
      }) as never,
    },
  );
  return { code, out: out.join('\n'), err: err.join('\n') };
}

it('prints the index by default and each topic offline', async () => {
  const index = await call(['guide']);
  expect(index.code).toBe(0);
  expect(index.out).toBe(guideTopics.index);
  for (const topic of Object.keys(guideTopics)) {
    expect(index.out).toContain(topic === 'index' ? 'prismage guide <topic>' : `\`${topic}\``);
    const result = await call(['guide', topic]);
    expect(result.code, topic).toBe(0);
    expect(result.out).toBe(guideTopics[topic]);
  }
  const json = JSON.parse((await call(['guide', 'tasks', '--json'])).out);
  expect(json).toEqual({
    topic: 'tasks',
    topics: Object.keys(guideTopics),
    content: guideTopics.tasks,
  });
});

it('rejects unknown topics and extra arguments as usage errors', async () => {
  const unknown = await call(['guide', 'nope', '--json']);
  expect(unknown.code).toBe(2);
  expect(JSON.parse(unknown.err).error.code).toBe('USAGE_ERROR');
  expect((await call(['guide', 'tasks', 'extra'])).code).toBe(2);
});

it('documents the blocked task status and the open-task filter in the bundled guide', () => {
  const tasks = guideTopics.tasks;
  expect(tasks).toContain('todo|doing|blocked|done|archived');
  expect(tasks).toContain('`--statuses todo,doing,blocked`');
  expect(tasks).toContain('`--has-open-tasks` means any status other than done/archived');
  expect(help).toContain('--status todo|doing|blocked|done|archived');
});

it('only references commands that exist in this CLI help', () => {
  const top = new Set(
    [...help.matchAll(/^([a-z-]+)(?: |$)/gm)].map((m) => m[1]!).concat(['prismage']),
  );
  const pairs = new Set([...help.matchAll(/^([a-z-]+) ([a-z-]+)/gm)].map((m) => `${m[1]} ${m[2]}`));
  const missing: string[] = [];
  for (const [topic, content] of Object.entries(guideTopics))
    for (const [, span] of content.matchAll(/`([^`\n]+)`/g)) {
      const words = span!.replace(/^prismage /, '').split(' ');
      if (!top.has(words[0]!) || words[0] === 'prismage') continue;
      // Two-word spans name a subcommand; help lists it as "<command> <sub>" or "| <sub>".
      if (
        words[1] &&
        /^[a-z][a-z-]*$/.test(words[1]) &&
        !pairs.has(`${words[0]} ${words[1]}`) &&
        !help.includes(`| ${words[1]}`)
      )
        missing.push(`${topic}: ${span}`);
    }
  expect(missing).toEqual([]);
});
