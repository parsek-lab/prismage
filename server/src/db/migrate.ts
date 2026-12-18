import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { getDb, getSql } from './client';

const migrationsFolder = fileURLToPath(new URL('../../../drizzle', import.meta.url));

await migrate(getDb(), { migrationsFolder });
await getSql().end();

console.log('Migrations applied.');
