/**
 * Web prebuild step: turns the CLI guides copied into `public/cli/` into
 * readable HTML next to the original Markdown. Runs after `cli/build.mjs`,
 * which copies `docs/cli/*.md`, and never modifies the Markdown or the CLI
 * package itself.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderGuideHtml } from './cli-docs-html.mjs';

const DOCS = [
  {
    markdown: 'INSTALL.md',
    html: 'INSTALL.html',
    title: 'Prismage CLI — installation and usage guide',
  },
  {
    markdown: 'API-COVERAGE.md',
    html: 'API-COVERAGE.html',
    title: 'Prismage CLI — API coverage',
  },
];

const directory = fileURLToPath(new URL('../public/cli/', import.meta.url));

for (const doc of DOCS) {
  let markdown;
  try {
    markdown = await readFile(`${directory}${doc.markdown}`, 'utf8');
  } catch (error) {
    throw new Error(
      `${doc.markdown} is missing from web/public/cli; run the CLI build before this step.`,
      { cause: error },
    );
  }
  await writeFile(`${directory}${doc.html}`, renderGuideHtml({ title: doc.title, markdown }));
  console.log(`CLI guide rendered: web/public/cli/${doc.html}`);
}
