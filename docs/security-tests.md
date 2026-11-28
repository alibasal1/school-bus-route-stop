# Security tests

Run on Floci on 27 Nov 2026, against the deployed API
`http://b92afbc138.execute-api.localhost.floci.io:4566` (Lambda behind API Gateway).
Each test has its full commands and answers in `evidence/ST-xx.txt`. Tokens come from
sessions made by `scripts/make-test-sessions.js` and are never written in a file: the
evidence shows only the variable names (`$PARENT1_TOKEN`, `$ADMIN_TOKEN`).

The older plan with ST-01 to ST-10 is still in [api-test-plan.md](api-test-plan.md).

**Result: 9 pass, 1 pass after a fix (ST-11), 1 partial pass (ST-07).**

ST-09 and ST-10 were run again on 28 Nov 2026, after `INTERNAL_API_KEY` moved to Secrets
Manager, against `http://88e6b61c6b.execute-api.localhost.floci.io:4566` (Floci had restarted,
so everything was deployed again and the address changed). ST-09 was a partial fail on 27 Nov
and is now a pass.

| ID | What | Request | Expected | Real result | Pass or fail |
|---|---|---|---|---|---|
| ST-01 | No token | `GET /api/routes` with no `Authorization` | 401 | 401 `UNAUTHENTICATED` "Please log in." | Pass |
| ST-02 | Fake token | `GET /api/routes` with a made-up 64 character token | 401 | 401 `UNAUTHENTICATED` | Pass |
| ST-03 | Expired session | A `Sessions` item for parent1 with `expires_at` one hour ago | 401, same message as ST-02 | 401, message is the same as for the fake token | Pass |
| ST-04 | Parent on admin routes | Parent: `POST /api/routes`, `PATCH /api/trips/{id}/status` | 403 | 403 `FORBIDDEN` on both | Pass |
| ST-05 | NoSQL injection in an id | `GET /api/routes/{"$ne": null}`, `/api/routes/' OR 1=1`, `/api/trips/{"$gt":""}` | 400, no data | 400 `VALIDATION_ERROR` on all three, no data | Pass |
| ST-06 | Wrong content type | Admin `POST /api/routes` with `Content-Type: text/plain` | 415 | 415 `UNSUPPORTED_MEDIA_TYPE` | Pass |
| ST-07 | Rate limit, also with fake `X-Forwarded-For` | 130, then 400 `GET /api/routes` as parent2, a new fake `X-Forwarded-For` on each | 429 with `Retry-After` | First run: 130 x 200, no 429. Second run: 217 x 200, 183 x 429. A 429 has `Retry-After: 12`. The fake header did not help (count is per user) | Partial pass |
| ST-08 | Security headers | `GET /api/health`, `GET /api/routes` | CSP, nosniff, DENY, no `X-Powered-By` | All there, plus Referrer-Policy, Permissions-Policy, CORP and HSTS; no `X-Powered-By` | Pass |
| ST-09 | No secrets in Lambda env, EventBridge input, git, logs | Full Lambda env, `describe-secret`, IAM policy, EventBridge target input, invoke the job, `git log -p --all` search, log group search | No secret anywhere | Env has only `SECRET_ID=route-stop/app`. EventBridge input has no key. The job still runs (200). Git, logs: nothing | Pass (28 Nov; partial fail on 27 Nov) |
| ST-10 | Internal endpoint, wrong key, fail closed | Both internal endpoints with no key and a wrong key; a body with `"source":"aws.events"`; then `SECRET_ID` pointed at a missing secret | 401; 503 or 401 when the secret cannot be read | 401 on all; fake `aws.events` body 401; missing secret: 503 and 401, public API still 200 | Pass |
| ST-11 | SECURITY lines and the alarm | 25 requests with no token | SECURITY lines, alarm goes to ALARM | First run: lines written, metric 0, alarm stayed OK. After the fix: metric 25, alarm OK to ALARM | Pass after fix |

## What failed and why

**ST-07, rate limit (partial pass).** `middleware/rateLimit.js` counts in memory when no
Upstash store is set, so each Lambda copy has its own count. Floci ran the requests on more
than one copy, so the first 130 requests never hit 120 on any copy. With more requests the
429 came, with `Retry-After`. The API Gateway throttle (10 rps, burst 20) is set, but Floci
does not enforce it. A shared counter is not one of our lab services, so this stays a known gap.

**ST-09, Lambda environment (fixed on 28 Nov).** On 27 Nov `infra/deploy.sh` put
`INTERNAL_API_KEY` in the Lambda environment and in the EventBridge target input, and it made
the secret only when a Turnstile key was set, so on Floci there was no secret at all. Anyone who
could read the function settings could read the key. Now:

- `infra/deploy.sh` always creates or updates the secret `route-stop/app`. It holds
  `INTERNAL_API_KEY` (made with `crypto.randomBytes(32)` if not given) and
  `TURNSTILE_SECRET_KEY` only when one is set. No value is printed.
- The Lambda environment has only `SECRET_ID=route-stop/app`, the name.
- `lambda.js` reads the secret once at cold start (`config/secrets.js`), before the app loads.
- The IAM role may call `secretsmanager:GetSecretValue` on that one secret ARN, nothing more.
- The EventBridge input is the plain scheduled event (`"source":"aws.events"`). `lambda.js` sees
  that source and runs the trip job directly, with no key. Only the EventBridge rule may invoke
  the function this way, and API Gateway builds its own event, so a client cannot fake it.

**ST-10, fail closed (added on 28 Nov).** If the secret cannot be read, `config/secrets.js`
leaves every key unset. The internal endpoint then answers 503 "not configured" and the cron
route 401. It is never open. The rest of the API keeps working. The log line names the error
type only. Tested on Floci by pointing `SECRET_ID` at a secret that does not exist, then
putting it back.

**ST-11, alarm (fixed).** The metric filter was the JSON filter `{ $.event = "SECURITY" }`. On
Lambda each log line starts with the time, the request id and the level, so the line is not
pure JSON and the filter never matched. `infra/deploy.sh` now uses the text filter `SECURITY`.
After a redeploy the metric counted 25 and the alarm went to ALARM when the 300 second period ended.
