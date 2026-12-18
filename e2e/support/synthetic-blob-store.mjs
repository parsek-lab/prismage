// TEST-ONLY synthetic Vercel Blob store for e2e/asset-lifecycle.spec.ts. Application code never
// imports it: the e2e lane preloads it into the Node processes it starts, with
//   NODE_OPTIONS=--import=<absolute path to this file>
//   BLOB_READ_WRITE_TOKEN=vercel_blob_rw_syntheticstore_notasecret
// @vercel/blob and Node's fetch share undici's global dispatcher. It is replaced by a MockAgent
// that answers the synthetic store and the Blob API locally and refuses every other non-loopback
// connection, so no real store, key or network is ever reached.
import { createRequire } from 'node:module';

// The MockAgent must come from the undici copy @vercel/blob dispatches with.
const blobRequire = createRequire(createRequire(import.meta.url).resolve('@vercel/blob'));
const { MockAgent, setGlobalDispatcher } = blobRequire('undici');

const agent = new MockAgent();
agent.disableNetConnect();
agent.enableNetConnect(/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/);
const any = () => true;
agent
  .get('https://syntheticstore.private.blob.vercel-storage.com')
  .intercept({ path: any, method: any })
  .reply(({ method, path }) => {
    if (method !== 'GET') return { statusCode: 200, data: '' };
    const data = `synthetic:${decodeURIComponent(path.split('?')[0])}`;
    return {
      statusCode: 200,
      data,
      responseOptions: {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(Buffer.byteLength(data)),
        },
      },
    };
  })
  .persist();
// Blob API (delete, head, put): an empty success; deletion results are not inspected.
agent
  .get('https://vercel.com')
  .intercept({ path: any, method: any })
  .reply(200, {}, { headers: { 'content-type': 'application/json' } })
  .persist();
setGlobalDispatcher(agent);
