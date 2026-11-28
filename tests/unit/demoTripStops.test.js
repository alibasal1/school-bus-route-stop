// Tests for the demo TripStops rows that scripts/seed-floci.js writes.
//
// Without them a fresh setup has no stop times, so the Schedule page and Ali's
// "next bus" stay empty. The rows must be in Ahmed's format:
// { trip_id, stop_id, arrive_from, arrive_to } with "HH:MM" times.

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildTripStops, WINDOW_MINUTES } = require('../../lib/demoTripStops');

const stops = [
  { id: 'stop-b', route_id: 'route-1', stop_order: 2 },
  { id: 'stop-a', route_id: 'route-1', stop_order: 1 },
  { id: 'stop-c', route_id: 'route-1', stop_order: 3 },
  { id: 'stop-x', route_id: 'route-2', stop_order: 1 },
];

const trips = [
  { id: 'trip:route-1:morning', route_id: 'route-1', run_type: 'morning' },
  { id: 'trip:route-1:afternoon', route_id: 'route-1', run_type: 'afternoon' },
  { id: 'trip:route-2:morning', route_id: 'route-2', run_type: 'morning' },
];

test('every trip gets one row per stop on its route', () => {
  const rows = buildTripStops(trips, stops);
  assert.equal(rows.length, 3 + 3 + 1);
  for (const trip of trips) {
    const routeStops = stops.filter((stop) => stop.route_id === trip.route_id).map((stop) => stop.id).sort();
    const rowStops = rows.filter((row) => row.trip_id === trip.id).map((row) => row.stop_id).sort();
    assert.deepEqual(rowStops, routeStops);
  }
});

test('rows use exactly the fields of Ahmed\'s TripStops table, times as HH:MM', () => {
  for (const row of buildTripStops(trips, stops)) {
    assert.deepEqual(Object.keys(row).sort(), ['arrive_from', 'arrive_to', 'stop_id', 'trip_id']);
    assert.match(row.arrive_from, /^\d\d:\d\d$/);
    assert.match(row.arrive_to, /^\d\d:\d\d$/);
  }
});

test('10-minute windows, one after the other in stop order', () => {
  const morning = buildTripStops(trips, stops).filter((row) => row.trip_id === 'trip:route-1:morning');
  assert.equal(WINDOW_MINUTES, 10);
  assert.deepEqual(
    morning.map((row) => [row.stop_id, row.arrive_from, row.arrive_to]),
    [
      ['stop-a', '07:00', '07:10'],
      ['stop-b', '07:10', '07:20'],
      ['stop-c', '07:20', '07:30'],
    ]
  );
});

test('afternoon runs start at 14:00', () => {
  const afternoon = buildTripStops(trips, stops).filter((row) => row.trip_id === 'trip:route-1:afternoon');
  assert.equal(afternoon[0].arrive_from, '14:00');
  assert.equal(afternoon[2].arrive_to, '14:30');
});

test('an unknown run type is refused instead of written with no times', () => {
  assert.throws(
    () => buildTripStops([{ id: 't', route_id: 'route-1', run_type: 'evening' }], stops),
    /No start time/
  );
});
