// Loading secrets at run time.
//
// On a PC the secrets come from .env, which is in .gitignore.
// On Lambda they are kept in AWS Secrets Manager, in the secret named by
// SECRET_ID (route-stop/app). The Lambda environment holds only that name,
// never a value. infra/deploy.sh always creates the secret.
//
// What is in the secret:
//   INTERNAL_API_KEY       always: the key for /api/internal/*
//   TURNSTILE_SECRET_KEY   only when a Turnstile key was given at deploy time
//
// Why not a plain environment variable (Lecture 7):
//   1. Anyone who can read the function's configuration can read a plain
//      environment variable. Reading the secret needs a second permission
//      (secretsmanager:GetSecretValue) on that one secret.
//   2. The value can be rotated in one place without redeploying the code.
//   3. Every read is recorded, so there is a trail of who fetched it.
//
// Fail closed: if SECRET_ID is set but the secret cannot be read, no key is
// set at all, so requireServiceToken answers 503 and requireScheduler 401.
// The internal endpoints are never open because a read failed.

// The only fields copied into process.env. A secret that grew an extra field
// cannot quietly set something else in the environment.
const SECRET_KEYS = ['INTERNAL_API_KEY', 'TURNSTILE_SECRET_KEY'];

let state = 'not-loaded'; // 'not-loaded' | 'loaded' | 'failed'

function defaultClient() {
  // Required here, not at the top of the file, so `npm run dev` and the unit
  // tests never load the AWS SDK when there is no secret to read.
  const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
  const client = new SecretsManagerClient({});
  return {
    getSecretString: async (secretId) => {
      const response = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
      return response.SecretString;
    },
  };
}

/**
 * Copy the secret's fields into process.env, once per container.
 *
 * Called at cold start by lambda.js. A second call after a success returns
 * at once. After a failure the next call tries again, so one network blip
 * does not close the internal endpoints for the life of the container.
 *
 * Nothing it reads is ever logged, printed or returned.
 *
 * @param {{ client?: { getSecretString(id: string): Promise<string|undefined> } }} [options]
 *   client is for tests; Lambda uses the real Secrets Manager client.
 * @returns {Promise<'loaded'|'failed'>}
 */
async function loadSecrets(options = {}) {
  if (state === 'loaded') return state;

  const secretId = (process.env.SECRET_ID || '').trim();
  if (!secretId) {
    // Running on a PC: .env already supplied the values.
    state = 'loaded';
    return state;
  }

  // With a secret configured, only the secret counts. A key left in the
  // environment by mistake is removed, so it cannot be used instead.
  for (const key of SECRET_KEYS) delete process.env[key];

  try {
    const client = options.client || defaultClient();
    const text = await client.getSecretString(secretId);
    const secret = JSON.parse(text || '{}');
    for (const key of SECRET_KEYS) {
      if (typeof secret[key] === 'string' && secret[key]) process.env[key] = secret[key];
    }
    state = 'loaded';
    console.log(JSON.stringify({ level: 'info', msg: 'secrets loaded', secret_id: secretId }));
  } catch (error) {
    for (const key of SECRET_KEYS) delete process.env[key];
    state = 'failed';
    // The error name only. The message could in theory echo the response.
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'secret could not be read, internal endpoints stay closed',
        secret_id: secretId,
        error: error && error.name ? error.name : 'Error',
      })
    );
  }
  return state;
}

/** For tests only: forget what was loaded. */
function resetSecretsForTests() {
  state = 'not-loaded';
}

module.exports = { loadSecrets, resetSecretsForTests, SECRET_KEYS };
