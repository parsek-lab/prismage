import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export default function setup() {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const local = `${root}.env.local`;
  if (existsSync(local)) process.loadEnvFile(local);
  const testUrl = process.env.DATABASE_URL_TEST;
  if (!testUrl) throw new Error('DATABASE_URL_TEST is required for database tests');
  const productionUrl = process.env.DATABASE_URL;
  const databaseIdentity = (value: string) => {
    const url = new URL(value);
    return `${url.hostname}:${url.port || '5432'}${url.pathname}`;
  };
  if (
    productionUrl &&
    (testUrl === productionUrl || databaseIdentity(testUrl) === databaseIdentity(productionUrl))
  )
    throw new Error('Refusing to test against DATABASE_URL');
  execFileSync('npm', ['run', 'db:migrate'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'inherit',
  });
}
