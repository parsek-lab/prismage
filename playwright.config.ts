import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// The end-to-end flow runs against the test database only. See docs/specs/00.
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

// Dedicated ports so the end-to-end flow never talks to a running dev server.
const apiPort = process.env.E2E_API_PORT ?? '3002';
const webPort = process.env.E2E_WEB_PORT ?? '5174';
const appUrl = `http://localhost:${webPort}`;
const testUrl = process.env.DATABASE_URL_TEST;

function databaseIdentity(value: string): string {
  const url = new URL(value);
  return `${url.hostname}:${url.port || '5432'}${url.pathname}`;
}

if (!testUrl) throw new Error('DATABASE_URL_TEST is required for the end-to-end flow');
if (process.env.DATABASE_URL && databaseIdentity(testUrl) === databaseIdentity(process.env.DATABASE_URL))
  throw new Error('Refusing to run the end-to-end flow against DATABASE_URL');

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: { baseURL: appUrl, trace: 'off' },
  webServer: [
    {
      command: 'npm run dev -w server',
      url: `http://localhost:${apiPort}/api/health`,
      reuseExistingServer: false,
      env: {
        ...process.env,
        DATABASE_URL: testUrl,
        APP_URL: appUrl,
        API_PORT: apiPort,
      } as Record<string, string>,
    },
    {
      command: 'npm run dev -w web',
      url: appUrl,
      reuseExistingServer: false,
      env: {
        ...process.env,
        WEB_PORT: webPort,
        API_PROXY_TARGET: `http://localhost:${apiPort}`,
      } as Record<string, string>,
    },
  ],
});
