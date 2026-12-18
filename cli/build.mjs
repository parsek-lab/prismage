import { build } from 'esbuild';
import { chmod, copyFile, mkdir, readFile, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('.', import.meta.url));
const destination = fileURLToPath(new URL('../web/public/cli/', import.meta.url));
await build({
  entryPoints: [`${cwd}src/index.ts`],
  outfile: `${cwd}dist/index.js`,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  banner: { js: '#!/usr/bin/env node' },
  loader: { '.md': 'text' },
});
const manifest = JSON.parse(await readFile(`${cwd}package.json`, 'utf8'));
const version = execFileSync(process.execPath, [`${cwd}dist/index.js`, '--version'], {
  encoding: 'utf8',
}).trim();
if (version !== manifest.version)
  throw new Error('CLI package version and shared CLI_VERSION must match before publishing.');
await chmod(`${cwd}dist/index.js`, 0o755);
await mkdir(destination, { recursive: true });
await copyFile(new URL('../docs/cli/INSTALL.md', import.meta.url), `${destination}INSTALL.md`);
await copyFile(
  new URL('../docs/cli/API-COVERAGE.md', import.meta.url),
  `${destination}API-COVERAGE.md`,
);
await copyFile(
  new URL('../docs/cli/SKILL-INSTALL.md', import.meta.url),
  `${destination}SKILL-INSTALL.md`,
);
await copyFile(
  new URL('../skills/prismage-cli/SKILL.md', import.meta.url),
  `${destination}prismage-cli-SKILL.md`,
);
const packed = JSON.parse(
  execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', destination], {
    cwd,
    encoding: 'utf8',
  }),
);
await rename(`${destination}${packed[0].filename}`, `${destination}prismage-cli.tgz`);
console.log('CLI bundled and packed: web/public/cli/prismage-cli.tgz');
