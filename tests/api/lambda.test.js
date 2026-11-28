// Tests for lambda.js: the two kinds of event, and the secret at cold start.
//
//   npm run test:api
//
// The Secrets Manager client and the daily job are mocked, so no Floci is
// needed. Each test loads lambda.js fresh (jest.isolateModules), which is a
// new cold start. The fake key below is test data, not a real key.

const FAKE_KEY = 'a'.repeat(64);

// What the fake Secrets Manager answers. Set per test.
let mockSecretAnswer;
const mockSecretCalls = [];

jest.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: class {
    async send(command) {
      mockSecretCalls.push(command.input.SecretId);
      if (mockSecretAnswer instanceof Error) throw mockSecretAnswer;
      return { SecretString: mockSecretAnswer };
    }
  },
  GetSecretValueCommand: class {
    constructor(input) {
      this.input = input;
    }
  },
}));

const mockJobCalls = [];
jest.mock('../../jobs/dailyGenerate', () => ({
  runDailyGeneration: async (options) => {
    mockJobCalls.push(options);
    return { created: 0, summary: { planned: 0 }, events: { retried: 0, delivered: 0 } };
  },
}));

function notFound() {
  const error = new Error('Secrets Manager cannot find the specified secret.');
  error.name = 'ResourceNotFoundException';
  return error;
}

/** Loads lambda.js as a new cold start, with SECRET_ID set as on Lambda. */
function coldStart() {
  let lambda;
  jest.isolateModules(() => {
    lambda = require('../../lambda');
  });
  return lambda;
}

/** An API Gateway HTTP API (payload 2.0) event, as the gateway builds it. */
function httpEvent(method, path, headers = {}) {
  return {
    version: '2.0',
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: '',
    headers: { 'content-type': 'application/json', ...headers },
    requestContext: {
      http: { method, path, sourceIp: '127.0.0.1', protocol: 'HTTP/1.1' },
      requestId: 'test-request',
    },
    body: '{}',
    isBase64Encoded: false,
  };
}

const context = () => ({ awsRequestId: 'test-invocation' });

let logs;
beforeEach(() => {
  mockSecretCalls.length = 0;
  mockJobCalls.length = 0;
  process.env.SECRET_ID = 'route-stop/app';
  delete process.env.INTERNAL_API_KEY;
  delete process.env.CRON_SECRET;
  logs = [];
  jest.spyOn(console, 'log').mockImplementation((line) => logs.push(String(line)));
  jest.spyOn(console, 'error').mockImplementation((line) => logs.push(String(line)));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.SECRET_ID;
  delete process.env.INTERNAL_API_KEY;
});

describe('EventBridge schedule (source aws.events)', () => {
  test('runs the daily job with no key in the event', async () => {
    mockSecretAnswer = JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY });
    const lambda = coldStart();

    const event = {
      source: 'aws.events',
      'detail-type': 'Scheduled Event',
      detail: { job: 'daily-generate' },
    };
    const result = await lambda.handler(event, context());

    expect(mockJobCalls).toHaveLength(1);
    expect(mockJobCalls[0].source).toBe('aws.events');
    expect(result.created).toBe(0);
    expect(JSON.stringify(event)).not.toContain(FAKE_KEY);
  });

  test('runs the job even when the secret is missing (the job needs no key)', async () => {
    mockSecretAnswer = notFound();
    const lambda = coldStart();

    await lambda.handler({ source: 'aws.events', detail: {} }, context());

    expect(mockJobCalls).toHaveLength(1);
  });

  test('an HTTP request is never treated as the schedule', async () => {
    const lambda = coldStart();
    expect(lambda.isScheduledEvent(httpEvent('GET', '/api/health'))).toBe(false);
    expect(lambda.isScheduledEvent({ source: 'aws.events' })).toBe(true);
    expect(lambda.isScheduledEvent(undefined)).toBe(false);
  });
});

describe('HTTP internal endpoint, key from the secret', () => {
  test('the secret is read once at cold start, not per request', async () => {
    mockSecretAnswer = JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY });
    const lambda = coldStart();

    await lambda.handler(httpEvent('GET', '/api/health'), context());
    await lambda.handler(httpEvent('GET', '/api/health'), context());

    expect(mockSecretCalls).toEqual(['route-stop/app']);
  });

  test('a wrong key is 401', async () => {
    mockSecretAnswer = JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY });
    const lambda = coldStart();

    const response = await lambda.handler(
      httpEvent('POST', '/api/internal/events/retry', { 'x-internal-key': 'wrong-key' }),
      context()
    );

    expect(response.statusCode).toBe(401);
    expect(JSON.parse(response.body).error.code).toBe('UNAUTHENTICATED');
  });

  test('the cron route with no key is 401, so the HTTP path still needs the key', async () => {
    mockSecretAnswer = JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY });
    const lambda = coldStart();

    const response = await lambda.handler(httpEvent('GET', '/api/internal/cron/generate'), context());

    expect(response.statusCode).toBe(401);
    expect(mockJobCalls).toHaveLength(0);
  });

  test('a missing secret fails closed: 503, even with a key in the request', async () => {
    mockSecretAnswer = notFound();
    const lambda = coldStart();

    const response = await lambda.handler(
      httpEvent('POST', '/api/internal/events/retry', { 'x-internal-key': FAKE_KEY }),
      context()
    );

    expect(response.statusCode).toBe(503);
    expect(process.env.INTERNAL_API_KEY).toBeUndefined();
    // The failure is logged, the value never is.
    expect(logs.join('\n')).toContain('secret could not be read');
    expect(logs.join('\n')).not.toContain(FAKE_KEY);
  });

  test('the secret value never appears in a log line', async () => {
    mockSecretAnswer = JSON.stringify({ INTERNAL_API_KEY: FAKE_KEY });
    const lambda = coldStart();

    await lambda.handler(
      httpEvent('POST', '/api/internal/events/retry', { 'x-internal-key': 'wrong-key' }),
      context()
    );

    expect(logs.join('\n')).not.toContain(FAKE_KEY);
  });
});
