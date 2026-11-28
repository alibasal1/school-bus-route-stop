// Planned stop times for the demo trips, in Ahmed's TripStops format:
// one row per trip and stop, { trip_id, stop_id, arrive_from, arrive_to },
// times as "HH:MM". Each stop gets a 10-minute window, one after the other,
// in stop_order. Used by scripts/seed-floci.js; kept here so it can be tested
// without DynamoDB.

const WINDOW_MINUTES = 10;

// When each run reaches its first stop.
const FIRST_STOP_AT = { morning: '07:00', afternoon: '14:00' };

function toMinutes(hhmm) {
  const [hours, minutes] = hhmm.split(':').map(Number);
  return hours * 60 + minutes;
}

function toHhmm(total) {
  const hours = Math.floor(total / 60) % 24;
  const minutes = total % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * Builds the TripStops rows for some trips.
 * @param {Array<{id: string, route_id: string, run_type: string}>} trips
 * @param {Array<{id: string, route_id: string, stop_order: number}>} stops
 * @returns {Array<{trip_id: string, stop_id: string, arrive_from: string, arrive_to: string}>}
 */
function buildTripStops(trips, stops, firstStopAt = FIRST_STOP_AT) {
  const rows = [];
  for (const trip of trips) {
    const start = firstStopAt[trip.run_type];
    if (!start) throw new Error(`No start time for run type ${trip.run_type}`);
    const routeStops = stops
      .filter((stop) => stop.route_id === trip.route_id)
      .sort((a, b) => a.stop_order - b.stop_order);
    routeStops.forEach((stop, index) => {
      const from = toMinutes(start) + index * WINDOW_MINUTES;
      rows.push({
        trip_id: trip.id,
        stop_id: stop.id,
        arrive_from: toHhmm(from),
        arrive_to: toHhmm(from + WINDOW_MINUTES),
      });
    });
  }
  return rows;
}

module.exports = { buildTripStops, FIRST_STOP_AT, WINDOW_MINUTES };
