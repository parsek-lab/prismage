import { defineConfig } from 'vite';

// Vercel transpiles files one by one, but the server relies on bundler-style
// imports and the TypeScript-only `shared` package, so ship a single bundle.
export default defineConfig({
  build: {
    ssr: 'src/vercel.ts',
    outDir: 'dist',
    target: 'node22',
    minify: false,
    rolldownOptions: { output: { entryFileNames: 'vercel.mjs' } },
  },
  ssr: { noExternal: true },
});
