import type { Itinerary } from './types';

/** Walking and the agency transfer minimum run concurrently. A rider buffer is additional. */
export function readyAt(walkEnd: number, priorArrival: number | undefined, minimumSeconds: number, bufferSeconds: number) {
  return Math.max(walkEnd, (priorArrival ?? -Infinity) + minimumSeconds * 1000) + bufferSeconds * 1000;
}

export function boardings(trip: Itinerary, options: Itinerary[]) {
  let priorArrival: number | undefined, walkVerified = true, ready = Date.parse(trip.departAt);
  const result = [];
  for (const [legIndex, leg] of trip.legs.entries()) {
    if (leg.kind === 'walk') {
      walkVerified &&= leg.verification === 'pathway' || leg.distanceMetres === 0;
    } else {
      if (!leg.continuation) {
        const buffer = trip.boardingBufferSeconds ?? 0;
        const margin = Date.parse(leg.departureTime) - readyAt(ready, priorArrival, leg.minimumTransferSeconds ?? 0, buffer);
        const sharedWith = options.flatMap((option, i) => option !== trip && option.legs.some(other =>
          other.kind === 'transit' && other.tripInstanceRef === leg.tripInstanceRef) ? [i + 1] : []);
        result.push({ legIndex, marginSeconds: Math.floor(margin / 1000), walkVerified, sharedWith,
          boardBy: new Date(Date.parse(leg.departureTime) - buffer * 1000).toISOString() });
      }
      priorArrival = Date.parse(leg.arrivalTime);
      walkVerified = true;
    }
    ready = Date.parse(leg.arrivalTime);
  }
  return result;
}

export function leaveBy(trip: Itinerary) {
  const first = boardings(trip, [])[0];
  const start = trip.legs[0]?.kind === 'walk' ? trip.legs[0].departureTime : trip.departAt;
  return Date.parse(start) + (first?.marginSeconds ?? 0) * 1000;
}
