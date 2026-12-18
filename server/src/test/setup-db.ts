// Runs in every test worker, before db/client reads the environment.
// global-setup has already refused a DATABASE_URL_TEST equal to the real DATABASE_URL.
const url = process.env.DATABASE_URL_TEST;
if (!url || !/^\/prismage_test(_[a-z0-9]+)?$/.test(new URL(url).pathname))
  throw new Error('Unsafe test database');
process.env.DATABASE_URL = url;
process.env.APP_URL ??= 'http://localhost:5174';
