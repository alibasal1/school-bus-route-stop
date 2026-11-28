// The daily trip job: create today's trips and resend any unsent events.
//
// Two callers share this one function:
//   - lambda.js, when EventBridge invokes the function directly
//     (event.source === 'aws.events'). No key is needed there: only a caller
//     with lambda:InvokeFunction can send such an event, and the function
//     policy gives that to the one EventBridge rule. A request through API
//     Gateway cannot set event.source, because the gateway builds the event.
//   - GET /api/internal/cron/generate, which still checks a credential.

const service = require('../services/routes');
const events = require('../services/events');

async function runDailyGeneration({ requestId = null, source = 'http' } = {}) {
  const result = await service.generateTrips({ dryRun: false, userId: null });
  const sweep = await events.retryUnsent({ limit: 50 });

  // One line per run, so a scheduled job that has quietly stopped working
  // is visible in CloudWatch without anyone opening the app.
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'scheduled trip generation',
      source,
      request_id: requestId,
      planned: result.summary.planned,
      created: result.created,
      events_retried: sweep.retried,
      events_delivered: sweep.delivered,
    })
  );

  return { created: result.created, summary: result.summary, events: sweep };
}

module.exports = { runDailyGeneration };
