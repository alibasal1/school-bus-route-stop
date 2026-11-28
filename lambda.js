// AWS Lambda entry point for the Route & Stop API.
//
// Three ways to start the same app, and only the starter differs:
//   server.js   a PC, port 3001
//   lambda.js   this file: Lambda behind API Gateway (Floci and real AWS)
//   app.js      the app itself, which never listens and never calls AWS
//
// Keeping app.js free of anything Lambda-specific is what lets the tests and
// `npm run dev` run with no AWS at all.
//
// Two kinds of event arrive here:
//   1. An HTTP request from API Gateway: handed to Express.
//   2. The daily schedule from EventBridge (event.source === 'aws.events'):
//      the trip job runs directly, with no key in the event.

const serverlessHttp = require('serverless-http');
const { loadSecrets } = require('./config/secrets');

// Cold start: read the secret once, before the app is loaded. The app is
// required only after this, so modules that read a key when they load (the
// Turnstile middleware does) see the value from the secret.
// loadSecrets never throws: on a failure it leaves every key unset, so the
// internal endpoints answer 503 or 401 (fail closed).
let ready = loadSecrets();
let serverlessHandler;

function buildHandler() {
  const app = require('./app');
  return serverlessHttp(app, {
    request(request, event) {
      // --- the JSON body fix ----------------------------------------------
      // serverless-http hands Express the body as a Buffer. Express 5 then
      // leaves req.body as that Buffer instead of a parsed object, so every
      // field reads as undefined and every POST and PATCH comes back 400
      // "code is required". Turning it into a string here, before Express
      // sees it, lets express.json() parse it normally.
      if (Buffer.isBuffer(request.body)) {
        request.body = request.body.toString('utf8');
      }
      // API Gateway sends a binary body base64-encoded. Decoding it here
      // keeps the same path working for both.
      if (event && event.isBase64Encoded && typeof request.body === 'string') {
        request.body = Buffer.from(request.body, 'base64').toString('utf8');
      }
      // A string is still not an object: express.json() does not parse a
      // body that is already set, so every POST, PUT and PATCH answered 400
      // "Request body must be a JSON object." on Lambda. Parse JSON here. A
      // body that is not valid JSON becomes undefined, and the controller
      // answers 400.
      if (typeof request.body === 'string') {
        const type = String(request.headers['content-type'] || '').toLowerCase();
        const text = request.body;
        request.body = undefined;
        if (type.includes('application/json') && text) {
          try {
            request.body = JSON.parse(text);
          } catch {
            request.body = undefined;
          }
        }
      }

      // --- the real client address ---------------------------------------
      // The rate limiter must not trust X-Forwarded-For: a client can set
      // that header to anything and get a fresh budget on every request.
      // API Gateway reports the address it actually accepted the connection
      // from, in the event, where no client can reach it. Attaching the
      // event here is how middleware/rateLimit.js gets at it.
      request.awsEvent = event;
    },
  });
}

/** True for an event EventBridge sends on a schedule. */
function isScheduledEvent(event) {
  return Boolean(event) && event.source === 'aws.events';
}

exports.handler = async (event, context) => {
  // Lambda reuses a container between invocations, so the secret is read
  // once. Only after a failed read does a later call try again.
  context.callbackWaitsForEmptyEventLoop = false;
  if ((await ready) === 'failed') ready = loadSecrets();
  await ready;

  // The daily trip job. No key is needed: only the EventBridge rule may
  // invoke the function this way (lambda add-permission), and a request
  // through API Gateway cannot set event.source, because the gateway builds
  // the event itself.
  if (isScheduledEvent(event)) {
    const { runDailyGeneration } = require('./jobs/dailyGenerate');
    const { recordAudit } = require('./services/routes');
    const requestId = context.awsRequestId || null;
    const result = await runDailyGeneration({ requestId, source: 'aws.events' });
    recordAudit({
      userId: null,
      role: 'service',
      action: 'trip.generate.scheduled',
      resourceType: 'route',
      resourceId: 'all',
      statusCode: 200,
      requestId,
    });
    return result;
  }

  if (!serverlessHandler) serverlessHandler = buildHandler();
  return serverlessHandler(event, context);
};

exports.isScheduledEvent = isScheduledEvent;
