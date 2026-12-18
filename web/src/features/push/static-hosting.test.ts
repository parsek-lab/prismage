// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const vercel = json(`${REPO_ROOT}vercel.json`);
type Rule = { source: string; headers: { key: string; value: string }[] };
const rule = (source: string) => (vercel.headers as Rule[]).find((r) => r.source === source);
const header = (source: string, key: string) =>
  rule(source)?.headers.find((h) => h.key === key)?.value;

describe('push build hook', () => {
  it('orders the worker, the CLI tarball and the CLI guide pages', () => {
    const { prebuild } = json(`${WEB_ROOT}package.json`).scripts as { prebuild: string };
    const steps = prebuild.split('&&').map((step) => step.trim());
    // The guide pages are rendered from the Markdown that the CLI build copies.
    expect(steps).toEqual([
      'node scripts/generate-push-sw.mjs',
      'node ../cli/build.mjs',
      'node scripts/generate-cli-docs-html.mjs',
    ]);
  });

  it('fails the drift check when the committed worker differs from the generator output', () => {
    // Throws (non-zero exit) on drift; the generator is the single source of the worker.
    const output = execFileSync('node', ['scripts/generate-push-sw.mjs', '--check'], {
      cwd: WEB_ROOT,
      encoding: 'utf8',
    });
    expect(output).toContain('up to date');
  });
});

describe('Vercel static hosting for the push assets', () => {
  it('serves the worker and manifest as root files, not through the SPA fallback', () => {
    for (const file of ['push-sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'])
      expect(existsSync(`${WEB_ROOT}public/${file}`), file).toBe(true);
    // Vercel serves existing files before rewrites; only unknown paths reach the fallback.
    expect(vercel.outputDirectory).toBe('web/dist');
    expect(vercel.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/index.html' });
  });

  it('serves the worker as revalidated JavaScript allowed to control the whole origin', () => {
    expect(header('/push-sw.js', 'Content-Type')).toBe('text/javascript; charset=utf-8');
    expect(header('/push-sw.js', 'Service-Worker-Allowed')).toBe('/');
    expect(header('/push-sw.js', 'Cache-Control')).toMatch(/max-age=0.*must-revalidate/);
    expect(header('/push-sw.js', 'Cache-Control')).not.toMatch(/immutable|max-age=[1-9]/);
  });

  it('serves the manifest with its own MIME type and revalidation', () => {
    expect(header('/manifest.webmanifest', 'Content-Type')).toBe('application/manifest+json');
    expect(header('/manifest.webmanifest', 'Cache-Control')).toMatch(/must-revalidate/);
  });

  it('allows workers and the manifest from the same origin only', () => {
    const csp = header('/(.*)', 'Content-Security-Policy')!;
    const directive = (name: string) => csp.split(';').find((d) => d.trim().startsWith(`${name} `));
    expect(directive('worker-src')?.trim()).toBe("worker-src 'self'");
    expect(directive('manifest-src')?.trim()).toBe("manifest-src 'self'");
    expect(directive('connect-src')).not.toContain('push');
    expect(header('/(.*)', 'X-Content-Type-Options')).toBe('nosniff');
  });

  it('adds no active cron or scheduler entry', () => {
    expect(vercel).not.toHaveProperty('crons');
  });
});
