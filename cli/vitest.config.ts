import { defineConfig } from 'vitest/config';
export default defineConfig({
  // Mirror esbuild's `.md` text loader used by build.mjs.
  plugins: [
    {
      name: 'markdown-text',
      transform: (code, id) =>
        id.endsWith('.md') ? `export default ${JSON.stringify(code)};` : undefined,
    },
  ],
  test: { name: 'cli', environment: 'node', include: ['src/**/*.test.ts'] },
});
