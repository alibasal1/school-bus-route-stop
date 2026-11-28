// Unit tests for config/secrets.js and the fail-closed internal guards.
//
//   node --test tests/unit/secrets.test.js
//
// The Secrets Manager client is replaced by a small fake, so no AWS SDK and
// no Floci are needed. The fake key below is test data, not a real key.

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadSecrets, resetSecretsForTests } = require('../../config/secrets');
const { requireServiceToken, requireScheduler } = require('../../middleware/auth');

const FAKE_KEY = 'f'.repeat(64);

function fakeClient(answer) {
  const calls = [];
  return {
    calls,
    getSecretString: async (id) => {
      calls.push(id);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

function notFound() {
  const error = new Error('Secrets Manager cannot find the specified secret.');
  error.name = 'ResourceNotFoundException';
  return error;
}

function fakeRes() {
  return {
    statusCode: 200,
    locals: { requestId: 'test' },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set() { return this; },
    setHeader() {},
  };
}

function fakeReq(key) {
  return {
    method: 'GET',
    originalUrl: '/api/internal/events/retry',
    path: '/api/internal/events/retry',
    ip: '127.0.0.1',
    headers: {},
    get: (name) => (name === 'X-Internal-Key' ? key : undefined),
  };
}

async function run(middleware, req, res) {
  let nextCalled = false;
  await middleware(req, res, () => { nextCalled = true; });
  return { nextCalled };
}

async function quiet(fn) {
  const { log, error, warn } = console;
  console.log = console.error = console.warn = () => {};
  try { return await fn(); } finally { Object.assign(console, { log, error, warn }); }
}

function setup(env) {
  resetSecretsForTests();
  delete process.env.SECRET_ID;
  delete process.env.INTERNAL_API_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.CRON_SECRET;
  Object.assign(process.env, env);
}

test('the key is read from the secret named in SECRET_ID', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  const client = fakeClient(JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY }));

  const state = await quiet(() => loadSecrets({ client }));

  assert.equal(state, 'loaded');
  assert.deepEqual(client.calls, ['route-stop/app']);
  assert.equal(process.env.INTERNAL_API_KEY, FAKE_KEY);
  assert.equal(process.env.TURNSTILE_SECRET_KEY, undefined);
});

test('the secret is read once, not on every call', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  const client = fakeClient(JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY }));

  await quiet(() => loadSecrets({ client }));
  await quiet(() => loadSecrets({ client }));

  assert.equal(client.calls.length, 1);
});

test('a key left in the environment is not used when a secret is configured', async () => {
  setup({ SECRET_ID: 'route-stop/app', INTERNAL_API_KEY: 'e'.repeat(64) });
  const client = fakeClient(JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY }));

  await quiet(() => loadSecrets({ client }));

  assert.equal(process.env.INTERNAL_API_KEY, FAKE_KEY);
});

test('only the expected fields are copied from the secret', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  const client = fakeClient(JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY, NODE_OPTIONS: '--inspect' }));

  await quiet(() => loadSecrets({ client }));

  assert.equal(process.env.NODE_OPTIONS, undefined);
});

test('a missing secret fails closed: no key, internal endpoint 503', async () => {
  setup({ SECRET_ID: 'route-stop/app', INTERNAL_API_KEY: 'e'.repeat(64) });
  const client = fakeClient(notFound());

  const state = await quiet(() => loadSecrets({ client }));
  assert.equal(state, 'failed');
  assert.equal(process.env.INTERNAL_API_KEY, undefined);

  // Even the key that was in the environment no longer opens the door.
  const res = fakeRes();
  const result = await quiet(() => run(requireServiceToken, fakeReq('e'.repeat(64)), res));
  assert.equal(result.nextCalled, false);
  assert.equal(res.statusCode, 503);
});

test('a missing secret fails closed: the cron route answers 401', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  await quiet(() => loadSecrets({ client: fakeClient(notFound()) }));

  const res = fakeRes();
  const result = await quiet(() => run(requireScheduler, fakeReq(''), res));
  assert.equal(result.nextCalled, false);
  assert.equal(res.statusCode, 401);
});

test('a secret that is not JSON fails closed too', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  const state = await quiet(() => loadSecrets({ client: fakeClient('not json') }));
  assert.equal(state, 'failed');
  assert.equal(process.env.INTERNAL_API_KEY, undefined);
});

test('after a failed read, the next call tries again', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  await quiet(() => loadSecrets({ client: fakeClient(notFound()) }));

  const state = await quiet(() =>
    loadSecrets({ client: fakeClient(JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY })) })
  );
  assert.equal(state, 'loaded');
  assert.equal(process.env.INTERNAL_API_KEY, FAKE_KEY);
});

test('with the key from the secret, a wrong key is 401 and the right key passes', async () => {
  setup({ SECRET_ID: 'route-stop/app' });
  await quiet(() => loadSecrets({ client: fakeClient(JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY })) }));

  const wrong = fakeRes();
  await quiet(() => run(requireServiceToken, fakeReq('wrong-key'), wrong));
  assert.equal(wrong.statusCode, 401);

  const right = fakeRes();
  const req = fakeReq(FAKE_KEY);
  const result = await run(requireServiceToken, req, right);
  assert.equal(result.nextCalled, true);
  assert.equal(req.user.role, 'service');
});

test('without SECRET_ID (a PC), .env values are kept and nothing is fetched', async () => {
  setup({ INTERNAL_API_KEY: FAKE_KEY });
  const client = fakeClient(notFound());

  const state = await loadSecrets({ client });

  assert.equal(state, 'loaded');
  assert.equal(client.calls.length, 0);
  assert.equal(process.env.INTERNAL_API_KEY, FAKE_KEY);
});

test.after(() => setup({}));
