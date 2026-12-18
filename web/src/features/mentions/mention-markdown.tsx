import { MarkdownContent } from '@/components/markdown-content';
import { MENTION_PATTERN } from 'shared';
import { useMentionable } from './use-mentionable';
import { useMe } from '@/features/auth/use-me';

type Node = { type: string; value?: string; children?: Node[]; data?: unknown };

/** Splits `@email` text into highlighted spans for known users; unknown emails stay plain text. */
function markMentions(node: Node, names: Map<string, string>) {
  node.children = node.children?.flatMap((child): Node[] => {
    if (child.type !== 'text') {
      if (child.type !== 'link' && child.type !== 'linkReference') markMentions(child, names);
      return [child];
    }
    const parts: Node[] = [];
    let last = 0;
    for (const match of child.value!.matchAll(MENTION_PATTERN)) {
      const email = match[1]!.toLowerCase();
      if (!names.has(email)) continue;
      parts.push({ type: 'text', value: child.value!.slice(last, match.index) });
      parts.push({
        type: 'mention',
        data: { hName: 'span', hProperties: { className: 'mention', title: email } },
        children: [{ type: 'text', value: `@${names.get(email)}` }],
      });
      last = match.index + match[0].length;
    }
    return parts.length ? [...parts, { type: 'text', value: child.value!.slice(last) }] : [child];
  });
}

export function MentionMarkdown({ children }: { children: string }) {
  const names = new Map(
    useMentionable().data?.items.map((user) => [user.email.toLowerCase(), user.name ?? user.email]),
  );
  const me = useMe().data;
  if (me) names.set(me.email.toLowerCase(), me.name ?? me.email);
  return (
    <MarkdownContent remarkPlugins={[() => (tree: Node) => markMentions(tree, names)]}>
      {children}
    </MarkdownContent>
  );
}
