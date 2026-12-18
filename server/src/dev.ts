import { serve } from '@hono/node-server';
import { createApp } from './app';
import { apiHost, getEnv } from './lib/env';

// Ports are overridable so parallel worktrees can run their own dev server.
const PORT = Number(process.env.API_PORT ?? 3001);

const HOST = apiHost();

// Fail fast on invalid environment configuration.
getEnv();

const app = createApp();

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(`API listening on http://${info.address}:${info.port}`);
});
