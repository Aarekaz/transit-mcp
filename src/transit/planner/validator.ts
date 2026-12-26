import { readyAt } from './boarding';
import { formatTripInstanceRef, parseTransitRef, type TransitRef } from '../core/refs';
import { CLOCK_TOLERANCE_SECONDS, judgedAt, sameStaticVersion, staticVersion } from '../gtfs/realtime/snapshot-store';
import type { ScheduleShard, ScheduleStop, ScheduleTrip } from '../gtfs/static/schema';
import { canonicalRecord } from '../gtfs/static/shards';
import { isServiceActive, parseInstant, serviceDayOrigin } from './service-day';
import type { Itinerary, JourneyEndpoint, TransitLeg, ValidationResult, ValidationSource } from './types';

interface CheckedRide { index: number; leg: TransitLeg; trip: ScheduleTrip; shard: ScheduleShard; board: number; alight: number; arrives: number }

/** Stops, pathways and station complexes of a set of shards, derived from canonical data
 * only. Kept per shards array: one search validates every candidate against the same set. */
const graphs = new WeakMap<readonly ScheduleShard[], ReturnType<typeof deriveStationGraph>>();
function stationGraph(shards: readonly ScheduleShard[]) {
  let graph = graphs.get(shards);
  if (!graph) { graph = deriveStationGraph(shards); graphs.set(shards, graph); }
  return graph;
}
function deriveStationGraph(shards: readonly ScheduleShard[]) {
  const allStops = shards.flatMap(shard => shard.stops);
  // First occurrence wins, as a scan would: bands of a feed repeat the same stop rows.
  const stopRows = new Map<TransitRef, ScheduleStop>();
  for (const value of allStops) if (!stopRows.has(value.ref)) stopRows.set(value.ref, value);
  const pathwayDefinitions = new Map<string, ScheduleShard['pathways'][number]>();
  let pathwayConflict = false;
  for (const shard of shards) for (const definition of shard.pathways) {
    const identity = JSON.stringify([shard.feedId, shard.source.sha256, definition.id]);
    const prior = pathwayDefinitions.get(identity);
    if (prior && canonicalRecord(prior) !== canonicalRecord(definition)) pathwayConflict = true;
    else pathwayDefinitions.set(identity, definition);
  }
  const canonicalPathways = [...pathwayDefinitions.values()];
  // Independently discover station/complex components from canonical parents
  // and pathways; no routing connectivity or union-find is reused.
  const connections = new Map<TransitRef, Set<TransitRef>>();
  const connect = (a: TransitRef, b: TransitRef) => {
    for (const [from, to] of [[a, b], [b, a]] as const) { const neighbours = connections.get(from) ?? new Set<TransitRef>(); neighbours.add(to); connections.set(from, neighbours); }
  };
  for (const location of allStops) if (location.parentStationRef) connect(location.ref, location.parentStationRef);
  for (const path of canonicalPathways) connect(path.fromStopRef, path.toStopRef);
  const complex = new Map<TransitRef, TransitRef>();
  for (const location of allStops) {
    if (complex.has(location.ref)) continue;
    const pending = [location.ref]; complex.set(location.ref, location.ref);
    for (let cursor = 0; cursor < pending.length; cursor++) for (const neighbour of connections.get(pending[cursor]!) ?? []) {
      if (!complex.has(neighbour)) { complex.set(neighbour, location.ref); pending.push(neighbour); }
    }
  }
  const controlledComplexes = new Set(canonicalPathways.map(path => complex.get(path.fromStopRef)));
  return { stopRows, pathwayConflict, canonicalPathways, complex, controlledComplexes };
}

/** Independent proof over canonical GTFS rows. No router import, labels, route
 * indexes, scan order, predecessor graph or candidate-repair path is used. */
export async function validateItinerary(itinerary: Itinerary, source: ValidationSource, signal?: AbortSignal): Promise<ValidationResult> {
  const abort = () => { if (signal?.aborted) throw new DOMException('Journey validation aborted', 'AbortError'); };
  abort();
  const reasons = new Set<string>();
  const legFailures = new Map<number, Set<string>>();
  const transferFailures: ValidationResult['transferFailures'] = [];
  let currentLeg: number | undefined;
  let arrivalTime: string | undefined, allRemainingLive = true;
  const remainingBoardings: NonNullable<ValidationResult['remainingBoardings']> = [];
  const reject = (reason: string, index = currentLeg) => {
    reasons.add(reason);
    if (index !== undefined) { const failures = legFailures.get(index) ?? new Set<string>(); failures.add(reason); legFailures.set(index, failures); }
  };
  const rejectTransfer = (reason: string, fromLegIndex: number, toLegIndex: number) => {
    reasons.add(reason);
    let boundary = transferFailures.find(item => item.fromLegIndex === fromLegIndex && item.toLegIndex === toLegIndex);
    if (!boundary) { boundary = { fromLegIndex, toLegIndex, reasons: [] }; transferFailures.push(boundary); }
    if (!boundary.reasons.includes(reason)) boundary.reasons.push(reason);
  };
  try {
    const version = await staticVersion(source.manifest); abort();
    if (itinerary.coverageId !== source.manifest.coverageId || itinerary.artifactVersion !== version.artifactVersion) reject('SCHEDULE_VERSION');
    const requested = parseInstant(itinerary.departAt), now = parseInstant(source.now) / 1000;
    if (!Number.isInteger(itinerary.windowSeconds) || itinerary.windowSeconds < 1 || itinerary.windowSeconds > 7 * 86400 ||
      !Number.isFinite(itinerary.maxWalkMetres) || itinerary.maxWalkMetres < 0 || itinerary.maxWalkMetres > 800 ||
      !Number.isInteger(itinerary.maxTransfers) || itinerary.maxTransfers < 0 || itinerary.maxTransfers > 4) reject('QUERY_LIMITS');
    const snapshot = source.realtime, stamp = snapshot?.producerTimestampSeconds;
    // Judged as the planner judged it: data fetched while the question waited is new, not invalid.
    const judged = judgedAt(now, stamp);
    const fresh = snapshot && sameStaticVersion(snapshot.version, version) && !snapshot.degraded && snapshot.payload !== null &&
      stamp !== undefined && Number.isFinite(stamp) && stamp > 0 && stamp <= judged && judged - stamp <= (source.realtimeMaxAgeSeconds ?? 90) &&
      Number.isFinite(snapshot.receivedAtSeconds) && snapshot.receivedAtSeconds >= stamp && snapshot.receivedAtSeconds <= now + CLOCK_TOLERANCE_SECONDS;
    const rows = fresh ? snapshot.payload! : [];
    const { stopRows, pathwayConflict, canonicalPathways, complex, controlledComplexes } = stationGraph(source.shards);
    if (pathwayConflict) reject('PATHWAY_CONFLICT');
    const stop = (ref: TransitRef): ScheduleStop | undefined => stopRows.get(ref);
    const streetAccessible = (ref: TransitRef) => !controlledComplexes.has(complex.get(ref)) || stop(ref)?.locationType === 2;
    const endpointEqual = (a: JourneyEndpoint, b: JourneyEndpoint) => typeof a === 'string' || typeof b === 'string' ? a === b : a.latitude === b.latitude && a.longitude === b.longitude;
    const point = (value: JourneyEndpoint) => typeof value === 'string' ? stop(value) : value;
    const metresBetween = (from: JourneyEndpoint, to: JourneyEndpoint) => {
      const a = point(from), b = point(to);
      if (a?.latitude == null || a.longitude == null || b?.latitude == null || b.longitude == null) return Infinity;
      const latA = a.latitude * Math.PI / 180, latB = b.latitude * Math.PI / 180;
      const haversine = (1 - Math.cos(latB - latA)) / 2 + Math.cos(latA) * Math.cos(latB) * (1 - Math.cos((b.longitude - a.longitude) * Math.PI / 180)) / 2;
      return Math.ceil(12742000 * Math.atan2(Math.sqrt(Math.max(0, haversine)), Math.sqrt(Math.max(0, 1 - haversine))));
    };
    const validEndpoint = (endpoint: JourneyEndpoint) => {
      if (typeof endpoint === 'string') { const parsed = parseTransitRef(endpoint); return parsed?.kind === 'stop' && parsed.coverage === itinerary.coverageId && !!stop(endpoint) && endpoint.split(':').length === 5; }
      return Number.isFinite(endpoint.latitude) && Math.abs(endpoint.latitude) <= 90 && Number.isFinite(endpoint.longitude) && Math.abs(endpoint.longitude) <= 180;
    };
    if (!validEndpoint(itinerary.origin) || !validEndpoint(itinerary.destination)) reject('ENDPOINT');
    if (!itinerary.legs.length || itinerary.legs.length > 100) return { valid: false, reasons: ['LEG_COUNT'], legFailures: [], transferFailures: [] };
    // A station endpoint is satisfied at any of its own platforms (GTFS location_type 1).
    const endpointWithin = (leg: JourneyEndpoint, endpoint: JourneyEndpoint) => endpointEqual(leg, endpoint) ||
      typeof leg === 'string' && typeof endpoint === 'string' && stop(endpoint)?.locationType === 1 && stop(leg)?.parentStationRef === endpoint;
    if (!endpointWithin(itinerary.legs[0]!.from, itinerary.origin) || !endpointWithin(itinerary.legs.at(-1)!.to, itinerary.destination)) reject('ENDPOINT');
    let previousTime = requested, walked = 0, changes = -1, realtime = true;
    // A recheck asks whether the journey still works now: rides at their current times, walks
    // as long as planned, each change still made. Times moving is news, not a broken journey.
    const progress = source.recheck ? source.progress : undefined;
    const firstRemaining = progress && progress.stage !== 'not_started' ? progress.legIndex : 0;
    if (progress && progress.stage !== 'not_started' && itinerary.legs[firstRemaining]?.kind !== 'transit') reject('INVALID_PROGRESS');
    const buffer = itinerary.boardingBufferSeconds ?? 0;
    let currentTime = source.recheck ? Math.max(requested, now * 1000) : requested;
    let previousRide: CheckedRide | undefined;
    const checked: CheckedRide[] = [];
    for (let index = 0; index < itinerary.legs.length; index++) {
      abort();
      currentLeg = index;
      const leg = itinerary.legs[index]!, previous = itinerary.legs[index - 1];
      const depart = parseInstant(leg.departureTime), arrive = parseInstant(leg.arrivalTime);
      if (depart < previousTime) {
        if (previous) rejectTransfer('TIME_ORDER', index - 1, index); else reject('TIME_ORDER');
      }
      if (arrive < depart || arrive > requested + itinerary.windowSeconds * 1000) reject('TIME_ORDER');
      previousTime = arrive;
      if (previous && !endpointEqual(previous.to, leg.from) && !(leg.kind === 'transit' && leg.continuation)) rejectTransfer('DISCONNECTED_LEGS', index - 1, index);
      if (!validEndpoint(leg.from) || !validEndpoint(leg.to)) reject('ENDPOINT');
      const completed = index < firstRemaining;
      const aboard = progress?.stage === 'on_board' && index === firstRemaining;
      if (!completed && leg.kind === 'walk') currentTime = (previousRide ? currentTime : Math.max(depart, currentTime)) + (arrive - depart);
      if (leg.kind === 'walk') {
        if (!Number.isFinite(leg.distanceMetres) || leg.distanceMetres < 0) { reject('WALK_DISTANCE'); continue; }
        walked += leg.distanceMetres;
        let expectedDistance = metresBetween(leg.from, leg.to), expectedSeconds = Math.ceil(expectedDistance / 1.25);
        if (leg.verification === 'pathway') {
          const paths = canonicalPathways.filter(path => path.id === leg.pathwayId &&
            (path.fromStopRef === leg.from && path.toStopRef === leg.to || path.bidirectional && path.toStopRef === leg.from && path.fromStopRef === leg.to));
          if (paths.length !== 1) { reject('PATHWAY'); continue; }
          const path = paths[0]!;
          if (!completed && source.stepFree && (path.mode === 2 || path.mode === 4 || path.stairCount)) reject('STEP_FREE');
          expectedDistance = Math.ceil(path.lengthMetres ?? expectedDistance);
          expectedSeconds = path.traversalSeconds ?? Math.ceil(expectedDistance / 1.25);
          if (leg.estimated !== (path.traversalSeconds === null)) reject('WALK_ESTIMATE');
        } else if (leg.verification === 'unverified') {
          if (!leg.estimated || leg.pathwayId !== undefined || leg.distanceMetres > 800) reject('WALK_ESTIMATE');
          if (typeof leg.from === 'string' && typeof leg.to === 'string') {
            if (!streetAccessible(leg.from) || !streetAccessible(leg.to) || complex.get(leg.from) === complex.get(leg.to) && controlledComplexes.has(complex.get(leg.from))) reject('PATHWAY_BYPASS');
          } else {
            const ref = typeof leg.from === 'string' ? leg.from : typeof leg.to === 'string' ? leg.to : undefined;
            if (ref && !streetAccessible(ref)) reject('PATHWAY_BYPASS');
          }
        } else reject('WALK_VERIFICATION');
        if (leg.distanceMetres !== expectedDistance || arrive - depart !== expectedSeconds * 1000) reject('WALK_TIME_DISTANCE');
        continue;
      }
      if (leg.kind !== 'transit') { reject('LEG_KIND'); continue; }
      const matches = source.shards.flatMap(shard => shard.trips.filter(trip => trip.ref === leg.tripRef && leg.serviceDate >= shard.window.startDate && leg.serviceDate <= shard.window.endDate).map(trip => ({ shard, trip })));
      const found = matches[0];
      if (!found || matches.some(other => other.shard.source.sha256 !== found.shard.source.sha256)) { reject('TRIP_NOT_FOUND'); continue; }
      const { trip, shard } = found;
      const route = shard.routes.find(r => r.ref === trip.routeRef), calendar = shard.calendars[trip.serviceId];
      const canonicalSource = source.manifest.sources.find(s => s.feedId === shard.feedId);
      if (shard.coverageId !== itinerary.coverageId || !canonicalSource || shard.source.sha256 !== canonicalSource.sha256 || leg.scheduleVersion !== shard.source.sha256) reject('SCHEDULE_VERSION');
      if (!calendar || !isServiceActive(calendar, leg.serviceDate) || shard.source.feedInfo.some(info => info.feed_start_date && leg.serviceDate < info.feed_start_date || info.feed_end_date && leg.serviceDate > info.feed_end_date)) reject('SERVICE_DAY');
      if (!route || leg.routeRef !== trip.routeRef || leg.directionId !== trip.directionId) reject('ROUTE_DIRECTION');
      const board = trip.stopTimes.findIndex(call => call.sequence === leg.boardSequence), alight = trip.stopTimes.findIndex(call => call.sequence === leg.alightSequence);
      if (board < 0 || alight <= board) { reject('STOP_ORDER'); continue; }
      const boarding = trip.stopTimes[board]!, alighting = trip.stopTimes[alight]!, first = trip.stopTimes[0]!.departureSeconds;
      if (boarding.stopRef !== leg.from || alighting.stopRef !== leg.to) reject('STOP_IDENTITY');
      if (leg.headsign !== (boarding.headsign || trip.headsign)) reject('HEADSIGN');
      if (first == null || boarding.departureSeconds == null || alighting.arrivalSeconds == null || !route) { reject('UNTIMED_CALL'); continue; }
      const frequencies = shard.frequencies.filter(interval => interval.tripRef === trip.ref);
      if (!Number.isInteger(leg.instanceStartSeconds) || (frequencies.length ? !frequencies.some(interval => interval.exactTimes === 1 &&
        leg.instanceStartSeconds >= interval.startSeconds && leg.instanceStartSeconds < interval.endSeconds && (leg.instanceStartSeconds - interval.startSeconds) % interval.headwaySeconds === 0) : leg.instanceStartSeconds !== first)) reject('FREQUENCY_INSTANCE');
      const seconds = leg.instanceStartSeconds;
      const start = `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds % 3600 / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
      const identity = formatTripInstanceRef({ coverage: shard.coverageId, feed: shard.feedId, id: trip.providerId, serviceDate: leg.serviceDate, startTime: start });
      if (identity !== leg.tripInstanceRef) reject('TRIP_INSTANCE');
      const origin = serviceDayOrigin(leg.serviceDate, shard.agencyTimezones[route.agencyRef]!), shift = seconds - first;
      const scheduledDeparture = origin + (boarding.departureSeconds + shift) * 1000, scheduledArrival = origin + (alighting.arrivalSeconds + shift) * 1000;
      if (parseInstant(leg.scheduledDepartureTime) !== scheduledDeparture || parseInstant(leg.scheduledArrivalTime) !== scheduledArrival) reject('SCHEDULED_TIME');
      const tripRows = completed ? [] : rows.filter(row => row.tripInstanceRef === identity);
      if (tripRows.some(row => row.status === 'canceled' || row.scheduleRelationship === 'CANCELED')) reject('TRIP_CANCELED');
      if (new Set(tripRows.map(row => row.stopSequence)).size !== tripRows.length) reject('REALTIME_AMBIGUOUS');
      const boardUpdate = tripRows.find(row => row.stopSequence === boarding.sequence), alightUpdate = tripRows.find(row => row.stopSequence === alighting.sequence);
      if ([aboard ? undefined : boardUpdate, alightUpdate].some(row => row?.status === 'skipped' || row?.stopScheduleRelationship === 'SKIPPED')) reject('STOP_SKIPPED');
      for (const row of tripRows) {
        const call = trip.stopTimes.find(call => call.sequence === row.stopSequence);
        if (!call || row.stopId !== parseTransitRef(call.stopRef)?.id || row.tripId && row.tripId !== trip.providerId || row.serviceDate && row.serviceDate !== leg.serviceDate || row.routeId && row.routeId !== route.providerId) reject('REALTIME_IDENTITY');
        if (call && (row.scheduledArrivalTimeSeconds !== undefined && row.scheduledArrivalTimeSeconds * 1000 !== origin + (call.arrivalSeconds! + shift) * 1000 ||
          row.scheduledDepartureTimeSeconds !== undefined && row.scheduledDepartureTimeSeconds * 1000 !== origin + (call.departureSeconds! + shift) * 1000)) reject('REALTIME_SCHEDULE');
      }
      const departurePrediction = boardUpdate?.status === 'realtime' ? boardUpdate.departureTimeSeconds : undefined;
      const arrivalPrediction = alightUpdate?.status === 'realtime' ? alightUpdate.arrivalTimeSeconds : undefined;
      const predicted = departurePrediction !== undefined || arrivalPrediction !== undefined;
      if (!completed) allRemainingLive &&= aboard ? arrivalPrediction !== undefined : predicted;
      let leaves = depart, arrives = arrive;
      if (completed) {
        // Keep the structural and service-day checks. Observations about past stops
        // cannot invalidate the remaining journey.
      } else if (source.recheck && leg.status === 'realtime' && !fresh) {
        for (const reason of source.realtimeReasons?.length ? source.realtimeReasons : ['REALTIME_UNAVAILABLE']) reject(reason);
      } else if (source.recheck && fresh) {
        // As issued: a realtime leg names an observation no newer than this one.
        if (leg.status === 'realtime' ? !(Number.isFinite(leg.realtimeTimestampSeconds) && leg.realtimeTimestampSeconds! > 0 && leg.realtimeTimestampSeconds! <= (source.realtimeNewestSeconds ?? stamp!)) : leg.realtimeTimestampSeconds !== undefined) reject('REALTIME_PROVENANCE');
        leaves = departurePrediction === undefined ? scheduledDeparture : departurePrediction * 1000;
        arrives = arrivalPrediction === undefined ? scheduledArrival : arrivalPrediction * 1000;
      } else {
        if (depart !== (departurePrediction === undefined ? scheduledDeparture : departurePrediction * 1000) || arrive !== (arrivalPrediction === undefined ? scheduledArrival : arrivalPrediction * 1000)) reject('ADJUSTED_TIME');
        if (leg.status !== (predicted ? 'realtime' : 'scheduled_only') || (predicted ? leg.realtimeTimestampSeconds !== stamp : leg.realtimeTimestampSeconds !== undefined)) reject('REALTIME_PROVENANCE');
      }
      realtime &&= source.recheck ? leg.status === 'realtime' : predicted;
      let lastScheduled = -Infinity, lastAdjusted = -Infinity;
      for (const call of trip.stopTimes.slice(board, alight + 1)) {
        const row = tripRows.find(row => row.stopSequence === call.sequence);
        for (const [event, scheduled, adjusted] of [['arrival', call.arrivalSeconds, row?.status === 'realtime' ? row.arrivalTimeSeconds : undefined], ['departure', call.departureSeconds, row?.status === 'realtime' ? row.departureTimeSeconds : undefined]] as const) {
          if (scheduled === null) continue;
          if (call.sequence === boarding.sequence && event === 'arrival' || call.sequence === alighting.sequence && event === 'departure') continue;
          const schedule = origin + (scheduled + shift) * 1000, actual = adjusted === undefined ? schedule : adjusted * 1000;
          if (schedule < lastScheduled || actual < lastAdjusted || !Number.isFinite(actual)) reject('NONMONOTONIC_TRIP');
          lastScheduled = schedule; lastAdjusted = actual;
        }
      }
      const thisRide = { index, leg, trip, shard, board, alight, arrives };
      let minimum = 0;
      if (previousRide) {
        const prior = previousRide, matchesStop = (ref: TransitRef | undefined, actual: TransitRef) => !ref || ref === actual || ref === stop(actual)?.parentStationRef;
        const applicable = source.shards.flatMap(s => s.transfers).filter(rule => matchesStop(rule.fromStopRef, prior.leg.to) && matchesStop(rule.toStopRef, leg.from) &&
          (!rule.fromTripRef || rule.fromTripRef === prior.trip.ref) && (!rule.toTripRef || rule.toTripRef === trip.ref) &&
          (!rule.fromRouteRef || rule.fromRouteRef === prior.trip.routeRef) && (!rule.toRouteRef || rule.toRouteRef === trip.routeRef));
        // Independent selection: partition matches into trip/route specificity buckets.
        const buckets = new Map<number, typeof applicable>();
        for (const rule of applicable) {
          const rank = (rule.fromTripRef ? 4 : rule.fromRouteRef ? 1 : 0) + (rule.toTripRef ? 4 : rule.toRouteRef ? 1 : 0);
          buckets.set(rank, [...(buckets.get(rank) ?? []), rule]);
        }
        const rules = buckets.get([...buckets.keys()].sort((a, b) => b - a)[0]!) ?? [];
        if (rules.some(rule => rule.transferType === 3)) rejectTransfer('TRANSFER_FORBIDDEN', prior.index, index);
        minimum = Math.max(0, ...rules.map(rule => rule.minTransferSeconds ?? 0));
        if (minimum > 0 && !aboard && leaves - prior.arrives < minimum * 1000) rejectTransfer('TRANSFER_MINIMUM', prior.index, index);
        const terminal = prior.alight === prior.trip.stopTimes.length - 1 && board === 0 && previous?.kind === 'transit';
        const linked = rules.some(rule => rule.transferType === 4);
        let sameBlock = trip.blockId !== '' && trip.blockId === prior.trip.blockId && shard.feedId === prior.shard.feedId && leg.serviceDate === prior.leg.serviceDate && prior.leg.to === leg.from;
        if (sameBlock) {
          const priorRoute = prior.shard.routes.find(route => route.ref === prior.trip.routeRef)!;
          const priorOrigin = serviceDayOrigin(prior.leg.serviceDate, prior.shard.agencyTimezones[priorRoute.agencyRef]!);
          const priorInstant = priorOrigin + prior.leg.instanceStartSeconds * 1000;
          let foundPrior = false;
          let successor: { trip: TransitRef; start: number; instant: number } | undefined;
          for (const dated of source.shards) {
            if (dated.feedId !== shard.feedId || leg.serviceDate < dated.window.startDate || leg.serviceDate > dated.window.endDate) continue;
            for (const template of dated.trips) {
              if (template.blockId !== trip.blockId || !isServiceActive(dated.calendars[template.serviceId]!, leg.serviceDate)) continue;
              const route = dated.routes.find(route => route.ref === template.routeRef);
              if (!route) continue;
              const dayOrigin = serviceDayOrigin(leg.serviceDate, dated.agencyTimezones[route.agencyRef]!);
              const record = (start: number) => {
                if (template.ref === prior.trip.ref && start === prior.leg.instanceStartSeconds) { foundPrior = true; return; }
                const instant = dayOrigin + start * 1000;
                const after = instant > priorInstant || instant === priorInstant && template.ref > prior.trip.ref;
                if (after && (!successor || instant < successor.instant || instant === successor.instant && template.ref < successor.trip)) successor = { trip: template.ref, start, instant };
              };
              const intervals = dated.frequencies.filter(frequency => frequency.tripRef === template.ref);
              if (!intervals.length && template.stopTimes[0]?.departureSeconds != null) record(template.stopTimes[0].departureSeconds);
              for (const interval of intervals) {
                if (interval.exactTimes !== 1) { sameBlock = false; continue; }
                // Only the first instance at/after the prior start and its next
                // occurrence can be the successor. Enumerate those independently
                // from canonical frequency arithmetic without retaining a graph.
                const offset = Math.max(0, Math.ceil(((priorInstant - dayOrigin) / 1000 - interval.startSeconds) / interval.headwaySeconds));
                const first = interval.startSeconds + offset * interval.headwaySeconds;
                if (first < interval.endSeconds) record(first);
                if (first + interval.headwaySeconds < interval.endSeconds) record(first + interval.headwaySeconds);
              }
            }
          }
          const adjacent = foundPrior && successor?.trip === trip.ref && successor.start === leg.instanceStartSeconds;
          const conflictingLink = source.shards.flatMap(s => s.transfers).some(rule => rule.fromTripRef === prior.trip.ref && (rule.transferType === 4 || rule.transferType === 5) && rule.toTripRef !== trip.ref);
          sameBlock = sameBlock && adjacent && !conflictingLink;
        }
        const continuation = terminal && !rules.some(rule => rule.transferType === 5) && (linked || sameBlock);
        if (leg.continuation !== continuation) rejectTransfer('CONTINUATION', prior.index, index);
      } else if (leg.continuation) reject('CONTINUATION');
      if (!completed) {
        if (aboard) {
          if (arrives < now * 1000) reject('PROGRESS_UNCERTAIN');
        } else {
          const ready = readyAt(currentTime, previousRide?.arrives, minimum, leg.continuation ? 0 : buffer);
          // With no confirmed progress the rider might already be aboard.
          // Return the updated margin so the host can ask before declaring a miss.
          const positionUnknown = source.recheck && !progress && !previousRide;
          if (!positionUnknown && leaves < ready && !(minimum > 0 && previousRide && leaves - previousRide.arrives < minimum * 1000)) {
            if (previous) rejectTransfer('MISSED_CONNECTION', index - 1, index);
            else reject('MISSED_CONNECTION');
          }
          if (source.recheck && !leg.continuation) remainingBoardings.push({ legIndex: index,
            departureTime: new Date(leaves).toISOString(), marginSeconds: Math.floor((leaves - ready) / 1000) });
        }
        currentTime = arrives;
      }
      if (!leg.continuation) changes++;
      if (boarding.pickupType !== 0 && !leg.continuation) reject('PICKUP');
      if (!completed && source.stepFree && (trip.wheelchairAccessible === 2 || !aboard && !leg.continuation && !source.stepFree.usableStopRefs.has(leg.from) || !source.stepFree.usableStopRefs.has(leg.to))) reject('STEP_FREE');
      checked.push(thisRide); previousRide = thisRide;
    }
    currentLeg = undefined;
    if (itinerary.arriveBy && currentTime > parseInstant(itinerary.arriveBy)) reject('DEADLINE_MISSED');
    if (source.recheck) arrivalTime = new Date(currentTime).toISOString();
    checked.forEach((ride, index) => {
      if (ride.trip.stopTimes[ride.alight]!.dropOffType !== 0 && !checked[index + 1]?.leg.continuation) reject('DROPOFF', ride.index);
    });
    if (!checked.length || changes !== itinerary.transfers || changes > itinerary.maxTransfers) reject('TRANSFER_COUNT');
    if (walked !== itinerary.walkingMetres || walked > itinerary.maxWalkMetres || walked > 800) reject('WALK_BUDGET');
    if (itinerary.status !== (realtime ? 'realtime' : 'scheduled_only')) reject('STATUS');
    if (itinerary.departureTime !== itinerary.legs[0]!.departureTime || itinerary.arrivalTime !== itinerary.legs.at(-1)!.arrivalTime) reject('SUMMARY_TIME');
  } catch (error) {
    abort();
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    reject('MALFORMED_ITINERARY');
  }
  return { valid: reasons.size === 0, ...(arrivalTime ? { arrivalTime, remainingBoardings, realtime: allRemainingLive && !reasons.has('TRIP_NOT_FOUND') } : {}), reasons: [...reasons], legFailures: [...legFailures].map(([index, failures]) => ({ index, reasons: [...failures] })), transferFailures };
}
