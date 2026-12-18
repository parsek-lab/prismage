import ReactMarkdown, { type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { PluggableList } from 'unified';

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/** Decodes the address of a `mailto:` autolink without throwing on malformed input. */
function mailtoAddress(url: string): string | null {
  if (!url.toLowerCase().startsWith('mailto:')) return null;
  const address = url.slice('mailto:'.length);
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/**
 * GFM autolinks email addresses, which splits the app's `@email` mentions into a plain "@" text
 * node plus a `mailto:` link, so the mention plugin no longer sees them. Restore those autolinks
 * as literal text: emails in previews stay plain text, and explicit mention spans keep working.
 * Explicit Markdown links and angle-bracket autolinks retain their existing link behavior.
 */
function literalEmailAutolinks() {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const source = String(file.value);
    const walk = (node: MarkdownNode) => {
      if (!node.children) return;
      const children: MarkdownNode[] = [];
      for (const child of node.children) {
        const address = child.type === 'link' ? mailtoAddress(child.url ?? '') : null;
        const text = child.children?.length === 1 ? child.children[0] : undefined;
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        // Only bare GFM literals have source text equal to the address: [...] and <...> do not.
        const bare =
          start !== undefined && end !== undefined && source.slice(start, end) === text?.value;
        if (
          bare &&
          address &&
          text?.type === 'text' &&
          text.value?.toLowerCase() === address.toLowerCase()
        ) {
          // GFM leaves the leading "@" as its own text node: rejoin the mention before its plugin.
          const previous = children.at(-1);
          if (previous?.type === 'text' && previous.value?.endsWith('@'))
            previous.value = `${previous.value}${text.value}`;
          else children.push({ type: 'text', value: text.value });
          continue;
        }
        walk(child);
        children.push(child);
      }
      node.children = children;
    };
    walk(tree);
  };
}

/** GFM is shared policy for every Markdown preview: tables and the rest must render everywhere. */
const SHARED_PLUGINS: PluggableList = [literalEmailAutolinks];

/**
 * Shared Markdown policy: ignore raw HTML, always enable GFM, and keep the caller's remark
 * plugins (e.g. mentions) and components. remark-gfm is added at most once, even when a caller
 * passes it explicitly.
 */
export function MarkdownContent({
  children,
  remarkPlugins,
  components,
}: Pick<Options, 'children' | 'remarkPlugins' | 'components'>) {
  const plugins = [
    ...SHARED_PLUGINS,
    ...(remarkPlugins?.includes(remarkGfm) ? [] : [remarkGfm]),
    ...(remarkPlugins ?? []),
  ];
  return (
    <ReactMarkdown
      skipHtml
      remarkPlugins={plugins}
      components={{
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noopener noreferrer nofollow">
            {children}
          </a>
        ),
        // Wide tables scroll inside their own block instead of widening the page or dialog.
        table: ({ node, children, ...props }) => {
          // `node` is react-markdown's AST handle, not a DOM attribute.
          void node;
          return (
            // Focusable so a wide table can be scrolled with the keyboard as well as the wheel.
            <div className="markdown-table" tabIndex={0}>
              <table {...props}>{children}</table>
            </div>
          );
        },
        ...components,
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
