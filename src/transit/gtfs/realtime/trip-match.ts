import { SFBAY_COVERAGE } from '../../../regions/sfbay';
import type { RealtimeSourcePolicy } from '../../../regions/types';
import { formatTripInstanceRef, parseTransitRef } from '../../core/refs';
import { isServiceActive, serviceDateAtInstant, serviceDayOrigin, shiftServiceDate } from '../../planner/service-day';
import type { ArtifactManifestV2, DiscoveryIndex, ScheduleShard, ScheduleTrip } from '../static/schema';
import { canonicalJson, decodeDiscoveryIndex, encodeScheduleShard, sha256 } from '../static/shards';
import { parseGtfsTime, parseServiceDate } from '../static/time';
import type { DecodedStopUpdate, NormalizedRealtimeFeed, NormalizedStopUpdate, NormalizedTripUpdate, NormalizedVehicle } from './decode';
import { sameStaticVersion, staticVersion, type StaticVersion } from './snapshot-store';

export interface TripMatchContext {
  manifest: ArtifactManifestV2; shards: ScheduleShard[]; discoveries?: DiscoveryIndex[]; version: StaticVersion; feedId?: string;
  /** Provider identity rule; defaults to exact trip IDs. */
  tripMatching?: RealtimeSourcePolicy['tripMatching'];
  minimumScheduleMatchRate?: number;
  /** Epoch seconds the loaded timetable reaches. A trip scheduled to start later is out of
   * scope for this poll (providers publish predictions hours ahead): neither matched nor
   * judged, and counted as `beyondWindow`. */
  horizonEndSeconds?: number;
  /** For providers that omit start_date on unambiguous trips (GTFS-Realtime allows it):
   * the epoch span a trip instance must overlap to be resolved from today's or yesterday's
   * service day. Only an exactly-one instance matches; absent, undated trips never match. */
  undatedWindow?: { startSeconds: number; endSeconds: number };
  /** The provider renumbers stop_sequence (511 sends Muni and VTA one lower than the
   * timetable): a call is identified by stop_id, and the sequence only chooses between
   * repeated visits, else the next visit in order. An exact repeat of a call is skipped. */
  renumberedStopSequences?: boolean;
  /** The provider sends actual start times: a non-frequency trip instance is identified by
   * trip ID and service date alone, as GTFS defines it. */
  advisoryStartTimes?: boolean;
  /** Epoch seconds: a trip whose every predicted time is earlier is a stale entity, counted
   * as `expired` rather than judged. */
  expiredBeforeSeconds?: number;
}
/** Below this many eligible trips a match rate is not evidence about the schedule. */
export const MIN_ELIGIBLE_FOR_MATCH_RATE = 20;

/** The realtime trip_id a provider publishes for one static trip. */
export function realtimeTripKey(providerId: string, strategy: TripMatchContext['tripMatching'] = 'exact'): string {
  if (strategy !== 'nyct_suffix') return providerId;
  const separator = providerId.indexOf('_');
  return separator < 0 ? providerId : providerId.slice(separator + 1);
}
export interface MatchedTripInstance {
  shard: ScheduleShard; trip: ScheduleTrip; timezone: string; serviceDate: string;
  startSeconds: number; shiftSeconds: number; originSeconds: number; tripInstanceRef: string;
}
export interface AppliedTripUpdates {
  version: StaticVersion; trips: NormalizedTripUpdate[]; stopUpdates: NormalizedStopUpdate[];
  match: { eligible: number; matched: number; rate: number };
  /** Trips proven to serve no rider; never part of the match rate. */
  excluded: { nonRevenue: number; invalidExtras: number; unrepresentableAdded: number; beyondWindow: number; expired?: number; contested?: number }; degraded: boolean; warnings: string[];
  /** Up to five unmatched trips and why (`no_instance` or `calls_rejected`), for diagnosis. */
  unmatchedSample?: string[];
}
function timeString(seconds: number): string {
  return `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
function assertIdentity(context: TripMatchContext): void {
  const expected = Object.fromEntries(context.manifest.sources.map(source => [source.feedId, source.sha256]));
  if (canonicalJson(expected) !== canonicalJson(context.version.sourceVersions)) throw new Error('Realtime static source version mismatch');
  for (const shard of context.shards) {
    const source = context.manifest.sources.filter(source => source.feedId === shard.feedId);
    const timezones = Object.fromEntries(Object.entries(context.manifest.agencyTimezones).filter(([ref]) => parseTransitRef(ref)?.feed === shard.feedId));
    if (source.length !== 1 || shard.coverageId !== context.manifest.coverageId || canonicalJson(source[0]) !== canonicalJson(shard.source) ||
      canonicalJson(timezones) !== canonicalJson(shard.agencyTimezones) ||
      !context.manifest.shards.some(item => item.feedId === shard.feedId && canonicalJson(item.window) === canonicalJson(shard.window) && item.maxStopTimeSeconds === shard.maxStopTimeSeconds &&
        canonicalJson(item.timeRange ?? null) === canonicalJson(shard.timeRange ?? null))) throw new Error('Realtime schedule identity mismatch');
  }
}

/** Canonical encodings already hashed, by object. Decoded shards and indexes are never
 * edited, so a long-lived coordinator proves each object once, not on every poll. */
const verified = new WeakMap<object, { sha256: string; byteLength: number }>();
async function assertShardInManifest(shard: ScheduleShard, manifest: ArtifactManifestV2): Promise<void> {
  let proven = verified.get(shard);
  if (!proven) {
    const bytes = encodeScheduleShard(shard);
    proven = { sha256: await sha256(bytes), byteLength: bytes.length }; verified.set(shard, proven);
  }
  if (!manifest.shards.some(descriptor => descriptor.feedId === shard.feedId && descriptor.sha256 === proven.sha256 && descriptor.byteLength === proven.byteLength)) throw new Error('Realtime schedule integrity failure');
}

/** Shards the window loader just read are already checked byte-for-byte against their
 * manifest descriptor; record that, so matching does not re-encode them to prove it again. */
export function recordVerifiedShards(entries: readonly { shard: ScheduleShard; key: string }[], manifest: ArtifactManifestV2): void {
  for (const { shard, key } of entries) {
    const descriptor = manifest.shards.find(item => item.key === key);
    if (descriptor && !verified.has(shard)) verified.set(shard, { sha256: descriptor.sha256, byteLength: descriptor.byteLength });
  }
}

/** A discovery index the coordinator decoded from bytes it checked against the manifest. */
export function recordVerifiedDiscovery(index: DiscoveryIndex, descriptor: { sha256: string; byteLength: number }): void {
  if (!verified.has(index)) verified.set(index, { sha256: descriptor.sha256, byteLength: descriptor.byteLength });
}
const tripIdSets = new WeakMap<DiscoveryIndex, ReadonlySet<string>>();

/** Date is never inferred from wall time, except under undatedWindow (see there). An
 * ambiguous or missing frequency start is not a match. */
export function matchTripInstance(update: NormalizedTripUpdate, context: TripMatchContext): MatchedTripInstance | null {
  assertIdentity(context);
  return matchIndexedTrip(update, context, tripIndex(context));
}

/** Vehicles need the same date/frequency proof as departures; never infer a service date. */
export async function applyVehiclePositions(vehicles: NormalizedVehicle[], context: TripMatchContext): Promise<NormalizedVehicle[]> {
  assertIdentity(context);
  if (!sameStaticVersion(await staticVersion(context.manifest), context.version)) throw new Error('Realtime static artifact version mismatch');
  for (const shard of context.shards) await assertShardInManifest(shard, context.manifest);
  return matchVehicles(vehicles, context);
}

/** NYCT can leave a vehicle STOPPED_AT the station it last dwelt at after the train has
 * left; the trip update in the same document already predicts a later stop. When that
 * first remaining stop differs and is still ahead of the observation, the train is
 * between the two: heading to the predicted stop, having last served the reported one. */
export function settleStoppedVehicles(vehicles: NormalizedVehicle[], trips: NormalizedTripUpdate[]): NormalizedVehicle[] {
  const next = new Map<string, NormalizedTripUpdate['stops'][number]>();
  for (const trip of trips) {
    const first = trip.stops.find(stop => stop.stopId && stop.stopScheduleRelationship !== 'SKIPPED');
    if (trip.tripId && first) next.set(`${trip.tripId}\n${trip.startDate ?? ''}`, first);
  }
  return vehicles.map(vehicle => {
    const first = vehicle.tripId ? next.get(`${vehicle.tripId}\n${vehicle.startDate ?? ''}`) : undefined;
    const arrives = first?.arrivalTimeSeconds ?? first?.departureTimeSeconds;
    if (vehicle.currentStatus !== 'STOPPED_AT' || !first?.stopId || first.stopId === vehicle.stopId || arrives === undefined ||
      vehicle.timestampSeconds === undefined || arrives <= vehicle.timestampSeconds) return vehicle;
    return { ...vehicle, stopId: first.stopId, currentStatus: 'IN_TRANSIT_TO', previousStopId: vehicle.stopId };
  });
}

/** Matches vehicles against shards the caller has already verified (see applyTripUpdates).
 * A matched vehicle also gets its trip's headsign and, unless it is stopped, the stop it
 * last served: observed (settleStoppedVehicles) or else the scheduled stop before the
 * reported one; a stop off the scheduled pattern gets none. */
export function matchVehicles(vehicles: NormalizedVehicle[], context: TripMatchContext): NormalizedVehicle[] {
  const index = tripIndex(context);
  return vehicles.map(vehicle => {
    const match = matchIndexedTrip({ entityId: vehicle.entityId, tripId: vehicle.tripId, routeId: vehicle.routeId,
      startDate: vehicle.startDate, startTime: vehicle.startTime, scheduleRelationship: vehicle.scheduleRelationship ?? 'UNKNOWN', rawScheduleRelationship: 0, stops: [] }, context, index);
    const { tripInstanceRef: _unverified, headsign: _headsign, ...base } = vehicle;
    if (!match) return base;
    const stopIds = new Map(match.shard.stops.map(stop => [stop.ref as string, stop.providerId]));
    const at = vehicle.stopId === undefined ? -1 : match.trip.stopTimes.findIndex(call => stopIds.get(call.stopRef) === vehicle.stopId);
    const previous = vehicle.previousStopId ?? (at > 0 && vehicle.currentStatus !== 'STOPPED_AT' ? stopIds.get(match.trip.stopTimes[at - 1]!.stopRef) : undefined);
    return { ...base, tripInstanceRef: match.tripInstanceRef, routeId: match.shard.routes.find(route => route.ref === match.trip.routeRef)!.providerId,
      ...(match.trip.headsign ? { headsign: match.trip.headsign } : {}), ...(previous ? { previousStopId: previous } : {}) };
  });
}

/** NYCT trip IDs are `origin_route..direction` plus an optional pattern code
 * (`040200_7..S97R`). Some lines (7, L, SIR and parts of F and G) publish only the short form. */
const NYCT_SHORT_TRIP = /^\d{6}_[^.]+\.\.[NS]/;
const SHORT_PREFIX = 'short:';
const TRAIN_PREFIX = 'train:';

function tripIndex(context: TripMatchContext): Map<string, { shard: ScheduleShard; trip: ScheduleTrip }[]> {
  const index = new Map<string, { shard: ScheduleShard; trip: ScheduleTrip }[]>();
  const add = (key: string, entry: { shard: ScheduleShard; trip: ScheduleTrip }) => { const entries = index.get(key) ?? []; entries.push(entry); index.set(key, entries); };
  for (const shard of context.shards) for (const trip of shard.trips) {
    if (context.tripMatching === 'train_number') { if (trip.shortName) add(`${TRAIN_PREFIX}${trip.shortName}`, { shard, trip }); continue; }
    const key = realtimeTripKey(trip.providerId, context.tripMatching);
    add(key, { shard, trip });
    const short = context.tripMatching === 'nyct_suffix' ? NYCT_SHORT_TRIP.exec(key)?.[0] : undefined;
    if (short) add(`${SHORT_PREFIX}${short}`, { shard, trip });
  }
  return index;
}

function matchIndexedTrip(update: NormalizedTripUpdate, context: TripMatchContext, index: ReturnType<typeof tripIndex>): MatchedTripInstance | null {
  if (update.tripId && !update.startDate && update.scheduleRelationship !== 'UNKNOWN' && context.undatedWindow && context.tripMatching === 'exact') return undatedMatch(update, context, index);
  if (!update.tripId || !update.startDate || update.scheduleRelationship === 'UNKNOWN') return null;
  try { parseServiceDate(update.startDate); } catch { return null; }
  if (context.tripMatching === 'train_number') return trainNumberMatch(update, context, index);
  const exact = tripCandidates(update, update.tripId, update.startDate, context, index);
  if (exact.length || context.tripMatching !== 'nyct_suffix') return exact.length === 1 ? exact[0]! : null;
  // A short NYCT ID names the one scheduled trip it prefixes; several is ambiguous, not a match.
  const short = (tripId: string, serviceDate: string) => NYCT_SHORT_TRIP.exec(tripId)?.[0] === tripId ? tripCandidates(update, `${SHORT_PREFIX}${tripId}`, serviceDate, context, index) : [];
  const prefixed = short(update.tripId, update.startDate);
  if (prefixed.length) return prefixed.length === 1 ? prefixed[0]! : null;
  // NYCT dates a trip running after midnight by calendar day, either keeping its >24h
  // origin (144000_6..N04X001) or restarting the clock (003750_J..N41R for 147750). Both
  // name the previous service day's trip; used only when the start date has no match.
  const previous = nyctPreviousDayTripId(update.tripId);
  if (!previous) return null;
  const day = shiftServiceDate(update.startDate, -1), shifted = tripCandidates(update, previous, day, context, index);
  const candidates = shifted.length ? shifted : short(previous, day);
  return candidates.length === 1 ? candidates[0]! : null;
}

/** An undated trip is the one instance of its trip ID, on today's or yesterday's service
 * day (overnight service), whose scheduled span overlaps the poll's window. */
function undatedMatch(update: NormalizedTripUpdate, context: TripMatchContext, index: ReturnType<typeof tripIndex>): MatchedTripInstance | null {
  const window = context.undatedWindow!, timezones = new Set(context.shards.flatMap(shard => Object.values(shard.agencyTimezones)));
  if (timezones.size !== 1) return null;
  const today = serviceDateAtInstant(window.endSeconds * 1000, [...timezones][0]!);
  const candidates = [shiftServiceDate(today, -1), today].flatMap(date => tripCandidates(update, update.tripId!, date, context, index)).filter(candidate => {
    const last = candidate.trip.stopTimes.at(-1)!, end = last.arrivalSeconds ?? last.departureSeconds;
    return end !== null && candidate.originSeconds + candidate.startSeconds <= window.endSeconds && candidate.originSeconds + end + candidate.shiftSeconds >= window.startSeconds;
  });
  return candidates.length === 1 ? candidates[0]! : null;
}

/** Metro-North names a train by its number (the entity ID) and dates it by the civil date
 * and time it leaves: train 1299 at 00:05 on the 20th is service day 19 at 24:05, and the
 * same number runs again the next night. The one scheduled trip of that number whose
 * origin is that civil time, on the start date or the service day before, is the match. */
function trainNumberMatch(update: NormalizedTripUpdate, context: TripMatchContext, index: ReturnType<typeof tripIndex>): MatchedTripInstance | null {
  if (!update.startTime || !/^[A-Za-z0-9]{1,8}$/.test(update.entityId)) return null;
  let start: number;
  try { start = parseGtfsTime(update.startTime).totalSeconds; } catch { return null; }
  const key = `${TRAIN_PREFIX}${update.entityId}`;
  const candidates = [
    ...tripCandidates(update, key, update.startDate!, context, index),
    ...tripCandidates({ ...update, startTime: timeString(start + 86_400) }, key, shiftServiceDate(update.startDate!, -1), context, index),
  ];
  return candidates.length === 1 ? candidates[0]! : null;
}

/** NYCT trip IDs start with the origin time in hundredths of a minute (144000 = 24:00). */
export function nyctPreviousDayTripId(tripId: string): string | null {
  const match = /^(\d{6})(_.+)$/.exec(tripId);
  if (!match) return null;
  const origin = Number(match[1]);
  return origin >= 144_000 ? tripId : `${String(origin + 144_000).padStart(6, '0')}${match[2]}`;
}

function tripCandidates(update: NormalizedTripUpdate, tripKey: string, serviceDate: string, context: TripMatchContext, index: ReturnType<typeof tripIndex>): MatchedTripInstance[] {
  const candidates: MatchedTripInstance[] = [];
  for (const { shard, trip } of index.get(tripKey) ?? []) {
    if (context.feedId && shard.feedId !== context.feedId) continue;
    if (serviceDate < shard.window.startDate || serviceDate > shard.window.endDate) continue;
    if (!isServiceActive(shard.calendars[trip.serviceId]!, serviceDate)) continue;
    const route = shard.routes.find(route => route.ref === trip.routeRef)!;
    if (update.routeId && route.providerId !== update.routeId) continue;
    const timezone = shard.agencyTimezones[route.agencyRef]!;
    const first = trip.stopTimes[0]?.departureSeconds;
    if (first == null) continue;
    const frequencies = shard.frequencies.filter(f => f.tripRef === trip.ref);
    let startSeconds = first;
    try { if (update.startTime) startSeconds = parseGtfsTime(update.startTime).totalSeconds; } catch { continue; }
    if (frequencies.length) {
      if (!update.startTime || !frequencies.some(f => startSeconds >= f.startSeconds && startSeconds < f.endSeconds &&
        (f.exactTimes === 0 ? update.scheduleRelationship === 'UNSCHEDULED' : (startSeconds - f.startSeconds) % f.headwaySeconds === 0))) continue;
    } else if (update.scheduleRelationship === 'UNSCHEDULED') continue;
    // NYCT start_time reports the actual dispatch, not the scheduled origin time; its
    // trip_id already encodes the scheduled origin, so identity is (trip, date, route).
    else if (context.tripMatching === 'nyct_suffix') startSeconds = first;
    else if (context.advisoryStartTimes) startSeconds = first;
    else if (startSeconds !== first) continue;
    const result: MatchedTripInstance = { shard, trip, timezone, serviceDate, startSeconds,
      shiftSeconds: startSeconds - first, originSeconds: serviceDayOrigin(serviceDate, timezone) / 1000,
      tripInstanceRef: formatTripInstanceRef({ coverage: shard.coverageId, feed: shard.feedId, id: trip.providerId, serviceDate, startTime: timeString(startSeconds) }) };
    if (!candidates.some(candidate => candidate.tripInstanceRef === result.tripInstanceRef)) candidates.push(result);
  }
  return candidates;
}

/** Stop provider IDs by reference, built once per decoded shard: matching reads a call's
 * stop for every predicted stop, and decoding each reference costs more than the lookup. */
const shardStopIds = new WeakMap<ScheduleShard, Map<string, string>>();
function stopIdsOf(shard: ScheduleShard): Map<string, string> {
  let ids = shardStopIds.get(shard);
  if (!ids) { ids = new Map(shard.stops.map(stop => [stop.ref as string, stop.providerId])); shardStopIds.set(shard, ids); }
  return ids;
}

function matchedUpdates(update: NormalizedTripUpdate, match: MatchedTripInstance, why?: string[], renumbered = false): NormalizedStopUpdate[] | null {
  const { trip, shard } = match;
  let { startSeconds, originSeconds, serviceDate, tripInstanceRef, shiftSeconds } = match;
  let tripId = trip.providerId;
  if (update.scheduleRelationship === 'DUPLICATED') {
    const properties = update.tripProperties;
    if (!properties?.tripId || !properties.startDate || !properties.startTime) return null;
    try {
      parseServiceDate(properties.startDate);
      startSeconds = parseGtfsTime(properties.startTime).totalSeconds;
      originSeconds = serviceDayOrigin(properties.startDate, match.timezone) / 1000;
      shiftSeconds = startSeconds - trip.stopTimes[0]!.departureSeconds!;
      serviceDate = properties.startDate; tripId = properties.tripId;
      tripInstanceRef = formatTripInstanceRef({ coverage: shard.coverageId, feed: shard.feedId, id: tripId, serviceDate, startTime: timeString(startSeconds) });
    } catch { return null; }
  }
  const stops = new Map<number, DecodedStopUpdate>(); let previousSequence = -1;
  const stopIdOf = (call: { stopRef: string }) => stopIdsOf(shard).get(call.stopRef) ?? parseTransitRef(call.stopRef)?.id;
  let predicted = update.scheduleRelationship === 'CANCELED' ? [] : update.stops;
  // A provider that renumbers sequences may still list calls out of their declared order.
  if (renumbered && predicted.every(stop => stop.stopSequence !== undefined)) predicted = [...predicted].sort((a, b) => a.stopSequence! - b.stopSequence!);
  // Cancellation applies to the whole matched instance; attached stop updates have no semantics.
  for (const stop of predicted) {
    const byStop = renumbered && stop.stopId ? trip.stopTimes.filter(call => stopIdOf(call) === stop.stopId) : undefined;
    let candidates = byStop ?? trip.stopTimes.filter(call => stop.stopSequence !== undefined ? call.sequence === stop.stopSequence : stopIdOf(call) === stop.stopId);
    if (byStop && byStop.length > 1) {
      const chosen = byStop.find(call => call.sequence === stop.stopSequence) ?? byStop.find(call => call.sequence > previousSequence);
      if (chosen) candidates = [chosen];
    }
    if (byStop && candidates.length === 1 && candidates[0]!.sequence === previousSequence) continue;
    const reject = (reason: string) => { why?.push(`${reason} seq=${stop.stopSequence ?? '-'} stop=${stop.stopId ?? '-'} scheduled=${candidates.map(item => `${item.sequence}:${stopIdOf(item)}`).join(',').slice(0, 60)}`); return null; };
    if (candidates.length !== 1 || stop.stopScheduleRelationship === 'UNKNOWN') return reject(candidates.length ? 'ambiguous_call' : 'no_call');
    const call = candidates[0]!;
    if (stop.stopId && stopIdOf(call) !== stop.stopId) return reject('stop_mismatch');
    if (call.sequence <= previousSequence) return reject('out_of_order');
    previousSequence = call.sequence; stops.set(call.sequence, stop);
  }
  let delay = update.delaySeconds;
  const result: NormalizedStopUpdate[] = [];
  const routeId = parseTransitRef(trip.routeRef)!.id;
  for (const call of trip.stopTimes) {
    const stop = stops.get(call.sequence), scheduledArrival = call.arrivalSeconds == null ? undefined : originSeconds + call.arrivalSeconds + shiftSeconds;
    const scheduledDeparture = call.departureSeconds == null ? undefined : originSeconds + call.departureSeconds + shiftSeconds;
    const row: NormalizedStopUpdate = { entityId: update.entityId, tripId, routeId,
      stopId: stopIdOf(call)!, stopSequence: call.sequence, tripInstanceRef, serviceDate,
      scheduleRelationship: update.scheduleRelationship, stopScheduleRelationship: stop?.stopScheduleRelationship ?? 'SCHEDULED',
      scheduledArrivalTimeSeconds: scheduledArrival, scheduledDepartureTimeSeconds: scheduledDeparture, status: 'scheduled_only',
      ...(stop?.track ? { track: stop.track } : {}) };
    if (update.scheduleRelationship === 'CANCELED') { row.status = 'canceled'; result.push(row); continue; }
    if (stop?.stopScheduleRelationship === 'SKIPPED') { row.status = 'skipped'; result.push(row); continue; }
    if (stop?.stopScheduleRelationship === 'NO_DATA') { delay = undefined; result.push(row); continue; }
    const unscheduled = update.scheduleRelationship === 'UNSCHEDULED' || stop?.stopScheduleRelationship === 'UNSCHEDULED';
    const predict = (absolute: number | undefined, explicitDelay: number | undefined, scheduled: number | undefined) => {
      if (absolute !== undefined) { if (!unscheduled && scheduled !== undefined) delay = absolute - scheduled; return absolute; }
      if (unscheduled) return undefined;
      if (explicitDelay !== undefined) delay = explicitDelay;
      return delay !== undefined && scheduled !== undefined ? scheduled + delay : undefined;
    };
    row.arrivalTimeSeconds = predict(stop?.arrivalTimeSeconds, stop?.arrivalDelaySeconds, scheduledArrival);
    row.departureTimeSeconds = predict(stop?.departureTimeSeconds, stop?.departureDelaySeconds, scheduledDeparture);
    if (row.arrivalTimeSeconds !== undefined || row.departureTimeSeconds !== undefined) row.status = 'realtime';
    result.push(row);
  }
  return result;
}

function extraUpdates(update: NormalizedTripUpdate, context: TripMatchContext): NormalizedStopUpdate[] | null {
  if (!update.tripId || !update.startDate || !update.routeId || !update.stops.length) return null;
  try { parseServiceDate(update.startDate); } catch { return null; }
  const shard = context.shards.find(shard => (!context.feedId || shard.feedId === context.feedId) && shard.routes.some(route => route.providerId === update.routeId));
  if (!shard) return null;
  let sequence = -1;
  const result: NormalizedStopUpdate[] = [];
  for (const stop of update.stops) {
    if (!stop.stopId || stop.stopSequence === undefined || stop.stopSequence <= sequence || !shard.stops.some(s => s.providerId === stop.stopId) ||
      stop.arrivalTimeSeconds === undefined || stop.departureTimeSeconds === undefined || stop.stopScheduleRelationship === 'UNKNOWN') return null;
    sequence = stop.stopSequence;
    const noData = stop.stopScheduleRelationship === 'NO_DATA', skipped = stop.stopScheduleRelationship === 'SKIPPED';
    result.push({ ...stop, stopId: stop.stopId, tripId: update.tripId, routeId: update.routeId, serviceDate: update.startDate,
      scheduleRelationship: update.scheduleRelationship, status: skipped ? 'skipped' : noData ? 'scheduled_only' : 'realtime',
      ...(noData ? { scheduledArrivalTimeSeconds: stop.arrivalTimeSeconds, scheduledDepartureTimeSeconds: stop.departureTimeSeconds } : {}),
      ...(noData || skipped ? { arrivalTimeSeconds: undefined, departureTimeSeconds: undefined } : {}) });
  }
  return result;
}

function wrongNyctDay(update: NormalizedTripUpdate, match: MatchedTripInstance): boolean {
  // NYCT lists remaining calls, so accepting even a partial wrong-day update can
  // mark the real train's stops as skipped. Compare absolute instants to the dated
  // dispatch (including 24:xx), not civil dates. Half a day is the midpoint to
  // the adjacent day's run of the same subway trip, well outside a normal delay.
  const dispatch = match.originSeconds + match.startSeconds;
  const wrongDay = (time?: number) => time !== undefined && Math.abs(time - dispatch) >= 12 * 3600;
  return update.stops.some(stop => wrongDay(stop.arrivalTimeSeconds) || wrongDay(stop.departureTimeSeconds));
}

/** NYCT reports the complete list of a train's remaining calls. A scheduled call absent
 * from that list cannot be boarded (already served, or rerouted away), so it is marked
 * skipped; reported stops outside the pattern are observed, unscheduled calls. */
function nyctMatchedUpdates(update: NormalizedTripUpdate, match: MatchedTripInstance, stopIds: Set<string>): NormalizedStopUpdate[] | null {
  const { trip, originSeconds, shiftSeconds, serviceDate, tripInstanceRef } = match;
  if (update.scheduleRelationship === 'CANCELED') return matchedUpdates(update, match);
  if (update.scheduleRelationship !== 'SCHEDULED') return null;
  const routeId = parseTransitRef(trip.routeRef)!.id, rows: NormalizedStopUpdate[] = [], served = new Map<number, DecodedStopUpdate>();
  const destinationStopId = update.stops.at(-1)?.stopId;
  let cursor = -1;
  for (const stop of update.stops) {
    if (!stop.stopId || !stopIds.has(stop.stopId) || stop.stopScheduleRelationship === 'UNKNOWN') return null;
    const predicted = { arrivalTimeSeconds: stop.arrivalTimeSeconds, departureTimeSeconds: stop.departureTimeSeconds };
    if (predicted.arrivalTimeSeconds === undefined && predicted.departureTimeSeconds === undefined) return null;
    const call = trip.stopTimes.find(call => call.sequence > cursor && parseTransitRef(call.stopRef)?.id === stop.stopId);
    if (call) { cursor = call.sequence; served.set(call.sequence, stop); continue; }
    rows.push({ entityId: update.entityId, tripId: trip.providerId, routeId, stopId: stop.stopId, tripInstanceRef, serviceDate,
      scheduleRelationship: 'SCHEDULED', stopScheduleRelationship: stop.stopScheduleRelationship ?? 'SCHEDULED', ...predicted,
      status: stop.stopScheduleRelationship === 'SKIPPED' ? 'skipped' : 'realtime', scheduleMatch: 'unscheduled_call', destinationStopId });
  }
  for (const call of trip.stopTimes) {
    const stop = served.get(call.sequence);
    const scheduled = (seconds: number | null) => seconds === null ? undefined : originSeconds + seconds + shiftSeconds;
    rows.push({ entityId: update.entityId, tripId: trip.providerId, routeId, stopId: parseTransitRef(call.stopRef)!.id, stopSequence: call.sequence,
      tripInstanceRef, serviceDate, scheduleRelationship: 'SCHEDULED', stopScheduleRelationship: stop?.stopScheduleRelationship ?? 'SKIPPED',
      scheduledArrivalTimeSeconds: scheduled(call.arrivalSeconds), scheduledDepartureTimeSeconds: scheduled(call.departureSeconds),
      arrivalTimeSeconds: stop?.arrivalTimeSeconds, departureTimeSeconds: stop?.departureTimeSeconds,
      status: !stop || stop.stopScheduleRelationship === 'SKIPPED' ? 'skipped' : 'realtime', scheduleMatch: 'matched' });
  }
  return rows;
}

/** An observed NYCT train without a canonical schedule is still service at real stops. */
function nyctObservedUpdates(update: NormalizedTripUpdate, context: TripMatchContext, stopIds: Set<string>, routeIds: Set<string>): NormalizedStopUpdate[] | null {
  if (update.scheduleRelationship !== 'SCHEDULED' || !update.tripId || !update.startDate || !update.startTime || !update.routeId || !routeIds.has(update.routeId)) return null;
  let tripInstanceRef: string;
  try {
    parseServiceDate(update.startDate);
    tripInstanceRef = formatTripInstanceRef({ coverage: context.manifest.coverageId, feed: context.feedId!, id: update.tripId,
      serviceDate: update.startDate, startTime: timeString(parseGtfsTime(update.startTime).totalSeconds) });
  } catch { return null; }
  const destinationStopId = update.stops.at(-1)?.stopId;
  const rows: NormalizedStopUpdate[] = [];
  for (const stop of update.stops) {
    if (!stop.stopId || !stopIds.has(stop.stopId) || stop.stopScheduleRelationship === 'UNKNOWN' ||
      stop.arrivalTimeSeconds === undefined && stop.departureTimeSeconds === undefined) return null;
    rows.push({ entityId: update.entityId, tripId: update.tripId, routeId: update.routeId, stopId: stop.stopId, tripInstanceRef, serviceDate: update.startDate,
      scheduleRelationship: 'SCHEDULED', stopScheduleRelationship: stop.stopScheduleRelationship ?? 'SCHEDULED',
      arrivalTimeSeconds: stop.arrivalTimeSeconds, departureTimeSeconds: stop.departureTimeSeconds,
      status: stop.stopScheduleRelationship === 'SKIPPED' ? 'skipped' : 'realtime', scheduleMatch: 'unmatched_trip', destinationStopId });
  }
  return rows;
}

/** ADDED service has no canonical schedule: keep it as an observed train at real stops.
 * Its instance identity is the provider trip, service date and start time (the reported
 * start_time, else its first observed call); never a scheduled time. */
function addedUpdates(update: NormalizedTripUpdate, context: TripMatchContext): NormalizedStopUpdate[] | null {
  if (!update.tripId || !update.startDate || !update.routeId || !update.stops.length) return null;
  try { parseServiceDate(update.startDate); } catch { return null; }
  const shard = context.shards.find(shard => (!context.feedId || shard.feedId === context.feedId) && shard.routes.some(route => route.providerId === update.routeId));
  if (!shard) return null;
  const route = shard.routes.find(route => route.providerId === update.routeId)!, timezone = shard.agencyTimezones[route.agencyRef];
  const stopIds = new Set(shard.stops.map(stop => stop.providerId));
  let sequence = -1;
  for (const stop of update.stops) {
    if (!stop.stopId || !stopIds.has(stop.stopId) || stop.stopScheduleRelationship === 'UNKNOWN') return null;
    if (stop.stopSequence !== undefined) { if (stop.stopSequence <= sequence) return null; sequence = stop.stopSequence; }
    const timed = stop.stopScheduleRelationship === 'SKIPPED' || stop.stopScheduleRelationship === 'NO_DATA' || stop.arrivalTimeSeconds !== undefined || stop.departureTimeSeconds !== undefined;
    if (!timed) return null;
  }
  let startSeconds: number;
  try {
    if (update.startTime) startSeconds = parseGtfsTime(update.startTime).totalSeconds;
    else {
      const first = update.stops.map(stop => stop.departureTimeSeconds ?? stop.arrivalTimeSeconds).find(value => value !== undefined);
      if (first === undefined || !timezone) return null;
      startSeconds = first - serviceDayOrigin(update.startDate, timezone) / 1000;
      if (!Number.isInteger(startSeconds) || startSeconds < 0 || startSeconds > 48 * 3600) return null;
    }
  } catch { return null; }
  const tripInstanceRef = formatTripInstanceRef({ coverage: shard.coverageId, feed: shard.feedId, id: update.tripId, serviceDate: update.startDate, startTime: timeString(startSeconds) });
  const destinationStopId = update.stops.at(-1)?.stopId;
  return update.stops.filter(stop => stop.stopScheduleRelationship !== 'NO_DATA').map(stop => ({ ...stop, stopId: stop.stopId!, tripId: update.tripId, routeId: update.routeId,
    serviceDate: update.startDate, scheduleRelationship: 'ADDED' as const, tripInstanceRef, destinationStopId, scheduleMatch: 'unmatched_trip' as const,
    status: stop.stopScheduleRelationship === 'SKIPPED' ? 'skipped' as const : 'realtime' as const,
    ...(stop.stopScheduleRelationship === 'SKIPPED' ? { arrivalTimeSeconds: undefined, departureTimeSeconds: undefined } : {}) }));
}

/** Normalize only against shards already checked by loadScheduleWindow. Never fetches. */
export async function applyTripUpdates(feed: NormalizedRealtimeFeed, context: TripMatchContext): Promise<AppliedTripUpdates> {
  assertIdentity(context);
  if (!sameStaticVersion(await staticVersion(context.manifest), context.version)) throw new Error('Realtime static artifact version mismatch');
  for (const shard of context.shards) await assertShardInManifest(shard, context.manifest);
  const staticIds = new Map<string, Set<string>>();
  for (const discovery of context.discoveries ?? []) {
    const descriptors = context.manifest.discoveries.filter(item => item.feedId === discovery.feedId);
    if (staticIds.has(discovery.feedId) || discovery.coverageId !== context.manifest.coverageId ||
      discovery.sourceSha256 !== context.version.sourceVersions[discovery.feedId] || descriptors.length !== 1) throw new Error('Realtime discovery integrity or identity failure');
    let proven = verified.get(discovery);
    if (!proven) {
      const bytes = new TextEncoder().encode(canonicalJson(discovery));
      decodeDiscoveryIndex(bytes);
      proven = { sha256: await sha256(bytes), byteLength: bytes.length }; verified.set(discovery, proven);
    }
    if (descriptors[0]!.byteLength !== proven.byteLength || descriptors[0]!.sha256 !== proven.sha256) throw new Error('Realtime discovery integrity or identity failure');
    let ids = tripIdSets.get(discovery);
    if (!ids) { ids = new Set(discovery.tripProviderIds); tripIdSets.set(discovery, ids); }
    staticIds.set(discovery.feedId, ids as Set<string>);
  }
  const unmatchedSample: string[] = [];
  const stopUpdates: NormalizedStopUpdate[] = []; let eligible = 0, matched = 0, invalidExtras = 0, nonRevenue = 0, unrepresentableAdded = 0, beyondWindow = 0, expired = 0;
  const timezone = Object.entries(context.manifest.agencyTimezones).find(([ref]) => !context.feedId || parseTransitRef(ref)?.feed === context.feedId)?.[1];
  const startsAfterHorizon = (update: NormalizedTripUpdate) => {
    if (context.horizonEndSeconds === undefined || !timezone || !update.startDate || !update.startTime) return false;
    try { return serviceDayOrigin(update.startDate, timezone) / 1000 + parseGtfsTime(update.startTime).totalSeconds > context.horizonEndSeconds; } catch { return false; }
  };
  const index = tripIndex(context);
  const shardsInFeed = context.shards.filter(shard => !context.feedId || shard.feedId === context.feedId);
  const routeIds = new Set(shardsInFeed.flatMap(shard => shard.routes.map(route => route.providerId)));
  const stopIds = new Set(shardsInFeed.flatMap(shard => shard.stops.map(stop => stop.providerId)));
  const nyct = context.tripMatching === 'nyct_suffix';
  // Two live entities claiming one scheduled instance (NYCT has published two 7 trains under
  // one short ID) contradict each other: neither is that trip, so both stay unmatched.
  const matches = new Map<NormalizedTripUpdate, MatchedTripInstance | null | 'wrong_day'>(), claims = new Map<string, number>();
  for (const update of feed.trips) {
    if (['ADDED', 'REPLACEMENT', 'DUPLICATED'].includes(update.scheduleRelationship)) continue;
    const match = matchIndexedTrip(update, context, index);
    if (nyct && match && update.scheduleRelationship === 'SCHEDULED' && wrongNyctDay(update, match)) {
      matches.set(update, 'wrong_day');
      continue;
    }
    matches.set(update, match);
    if (match) claims.set(match.tripInstanceRef, (claims.get(match.tripInstanceRef) ?? 0) + 1);
  }
  let contested = 0;
  for (const update of feed.trips) {
    // A move on a route the schedule does not publish, skipping every stop it lists,
    // serves no rider (e.g. WMATA non-revenue "NR" moves); it is not a match failure.
    if (update.routeId && !routeIds.has(update.routeId) && update.stops.every(stop => stop.stopScheduleRelationship === 'SKIPPED')) { nonRevenue++; continue; }
    if (startsAfterHorizon(update)) { beyondWindow++; continue; }
    if (update.scheduleRelationship === 'ADDED' || update.scheduleRelationship === 'REPLACEMENT') {
      if (update.scheduleRelationship === 'REPLACEMENT') {
        const original = matchIndexedTrip(update, context, index);
        if (!original) { invalidExtras++; continue; }
        const extras = extraUpdates({ ...update, routeId: update.routeId ?? parseTransitRef(original.trip.routeRef)!.id }, { ...context, shards: [original.shard] });
        if (!extras) { invalidExtras++; continue; }
        for (const extra of extras) extra.tripInstanceRef = original.tripInstanceRef;
        const canceled = matchedUpdates({ ...update, scheduleRelationship: 'CANCELED', stops: [] }, original)!;
        stopUpdates.push(...extras, ...canceled.filter(call => !extras.some(extra => extra.stopId === call.stopId && extra.stopSequence === call.stopSequence)));
      } else {
        // An unrepresentable added train is counted and excluded; it never blanks
        // every other prediction.
        const added = addedUpdates(update, context);
        if (!added) { unrepresentableAdded++; continue; }
        stopUpdates.push(...added);
      }
      continue;
    }
    if (context.expiredBeforeSeconds !== undefined) {
      const times = update.stops.flatMap(stop => [stop.arrivalTimeSeconds, stop.departureTimeSeconds]).filter((time): time is number => time !== undefined);
      if (times.length && times.every(time => time < context.expiredBeforeSeconds!)) { expired++; continue; }
      // Without a start time, a trip predicted only past the loaded timetable is out of scope.
      if (context.horizonEndSeconds !== undefined && times.length && Math.min(...times) > context.horizonEndSeconds) { beyondWindow++; continue; }
    }
    let match = matches.has(update) ? matches.get(update)! : matchIndexedTrip(update, context, index);
    if (match === 'wrong_day') { eligible++; continue; }
    // Contested identity says nothing about the timetable: out of the rate, like non-revenue moves.
    if (match && (claims.get(match.tripInstanceRef) ?? 0) > 1) { match = null; contested++; } else eligible++;
    if (nyct) {
      const rows = match ? nyctMatchedUpdates(update, match, stopIds) : nyctObservedUpdates(update, context, stopIds, routeIds);
      if (match && rows) matched++;
      if (rows) stopUpdates.push(...rows);
      continue;
    }
    if (match && update.scheduleRelationship === 'DUPLICATED') {
      const ids = staticIds.get(match.shard.feedId), duplicateId = update.tripProperties?.tripId;
      // Absence must be proven feed-wide, not inferred from the resident timetable window.
      if (!ids || !duplicateId || ids.has(duplicateId)) continue;
    }
    const why: string[] = [];
    const updates = match ? matchedUpdates(update, match, why, context.renumberedStopSequences) : null;
    if (updates) { matched++; stopUpdates.push(...updates); }
    else if (unmatchedSample.length < 5) {
      // For diagnosis: the reported route against the scheduled trip's own routes, or the call that failed.
      const scheduled = (index.get(realtimeTripKey(update.tripId ?? '', context.tripMatching)) ?? []).map(entry => entry.shard.routes.find(route => route.ref === entry.trip.routeRef)?.providerId).filter(Boolean);
      unmatchedSample.push(`${match ? 'calls_rejected' : 'no_instance'}:${update.tripId}@${update.startDate ?? '-'}/${update.startTime ?? '-'} route=${update.routeId ?? '-'}` +
        (match ? ` ${why[0] ?? ''}` : ` scheduledRoutes=${[...new Set(scheduled)].join(',') || 'none-loaded'}`));
    }
  }
  const rate = eligible ? matched / eligible : 1;
  // The rate detects a wrong or stale schedule, where matching collapses. Over a handful of
  // trips (late night) one unmatched train says nothing, so small samples only fail when
  // nothing matches at all.
  const threshold = context.minimumScheduleMatchRate ?? SFBAY_COVERAGE.thresholds.minimumScheduleMatchRate;
  const mismatched = eligible >= MIN_ELIGIBLE_FOR_MATCH_RATE ? rate < threshold : eligible > 0 && matched === 0;
  const degraded = invalidExtras > 0 || mismatched;
  return { version: context.version, trips: feed.trips, stopUpdates, unmatchedSample, match: { eligible, matched, rate }, excluded: { nonRevenue, invalidExtras, unrepresentableAdded, beyondWindow, ...(context.expiredBeforeSeconds !== undefined ? { expired } : {}), ...(contested ? { contested } : {}) }, degraded,
    warnings: [...feed.warnings, ...(degraded ? ['SCHEDULE_REALTIME_MISMATCH'] : [])] };
}
