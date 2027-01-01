import { ProtocolError, ProtocolErrorCode, type ServerContext } from '@modelcontextprotocol/server';
import { count, phase } from '../../../transit/trace';
import { DecodedShardCache } from '../../../transit/planner/schedule-index';
import { formatInstant } from '../../../transit/planner/service-day';
import { z } from 'zod';
import type { MetroMcpContext, MetroRequestState } from '../../context';
import { complete as completeResult } from '../../shared';
import { getCoverage, getCoverages, networkPlanning, planningWithheld, type CoverageManifest } from '../../../transit/core/coverage';
import { getCoverageMode } from '../../../regions/manifest';
import { formatEntityRef, parseTransitRef, type TransitRef } from '../../../transit/core/refs';
import { BACKBONE_MODES } from '../../../transit/gtfs/static/partition';
import { VERIFICATION_REASONS, type SourceStatus, type VerificationReason } from '../../../transit/core/results';
import { CLOCK_TOLERANCE_SECONDS, artifactStore, judgedAt, readBoundedObject, sameStaticVersion, type StaticVersion } from '../../../transit/gtfs/realtime/snapshot-store';
import { credential, getRealtimeSources, publishedKinds, sourceFeedIds, type RealtimeSource } from '../../../transit/gtfs/realtime/sources';
import type { CoverageCapability } from '../../../transit/core/coverage';
import { decodeDiscoveryIndex, decodePlacesIndex, decodeScheduleShard, sha256 } from '../../../transit/gtfs/static/shards';
import type { ArtifactManifestV2, FeedIndex, ScheduleStop } from '../../../transit/gtfs/static/schema';
import { stationAccess, stepFreeStops, type EquipmentOutage } from '../../../transit/accessibility/equipment';
import { kindThresholds, type FeedRead } from '../../../transit/gtfs/realtime/hub-core';
import type { NormalizedVehicle } from '../../../transit/gtfs/realtime/decode';
import type { RealtimeFeedKind } from '../../../regions/types';
import { classifyManifestFreshness, sanitizeTransitText } from '../../../transit/gtfs/realtime/freshness';
import { serviceDateAtInstant } from '../../../transit/planner/service-day';
import { parseGtfsTime } from '../../../transit/gtfs/static/time';

export const boundedText = z.string().trim().min(1).max(256);
/** The region, as a closed list a model picks from (it knows Metro Center is DC), like the
 * original tools' city: each region's id and its own names ("SF", "Washington DC"), mapped to
 * the id. Anything else fails validation with the list, so the model can fix it. */
const COVERAGE_IDS = getCoverages().map(coverage => coverage.id);
const COVERAGE_NAMES = [...new Set(getCoverages().flatMap(coverage => [coverage.id, ...coverage.aliases]))] as [string, ...string[]];
export const coverageSchema = z.enum(COVERAGE_NAMES, { error: () => `Use one of: ${COVERAGE_IDS.join(', ')}` })
  .transform(name => getCoverage(name)?.id ?? name)
  .describe(`Region: ${getCoverages().map(coverage => coverage.id).join(', ')}. Include with names.`);
export const instantSchema = z.iso.datetime({ offset: true });
export const coordinatesSchema = z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
export const endpointSchema = z.union([z.strictObject({ ref: boundedText }), z.strictObject({ query: boundedText }), coordinatesSchema]);
export const sourceSchema = z.strictObject({ feedId: z.string(), kind: z.enum(['gtfs_schedule', 'trip_updates', 'vehicle_positions', 'alerts', 'equipment_outages', 'native_api']),
  producerTimestamp: instantSchema.nullable(), ingestedAt: instantSchema, ageSeconds: z.number().nonnegative().nullable(), scheduleVersion: z.string() });
export const attributionSchema = z.strictObject({ text: z.string(), url: z.url(), license: z.string().optional() });
export const resultShape = { status: z.enum(['realtime', 'scheduled_only', 'unavailable']), reasons: z.array(z.enum(VERIFICATION_REASONS)),
  asOf: instantSchema, sources: z.array(sourceSchema), attribution: z.array(attributionSchema) };
export const candidateSchema = z.strictObject({ ref: z.string(), kind: z.enum(['agency', 'route', 'stop', 'trip']),
  name: z.string(), coverage: z.string(), feed: z.string(), providerId: z.string(), endpoint: z.enum(['origin', 'destination']).optional(),
  // Stops only: enough to tell a station from a street corner without another call.
  stopType: z.enum(['station', 'platform', 'stop', 'entrance', 'other']).optional().describe('station: groups platforms; platform: part of stationRef; stop: a standalone stop such as a street corner.'),
  modes: z.array(z.string()).optional(), routeNames: z.array(z.string()).max(10).optional().describe('Lines serving it, up to ten.'),
  routeCount: z.number().int().nonnegative().optional(), stationRef: z.string().optional(), coordinates: coordinatesSchema.nullable().optional() });
export type Candidate = z.infer<typeof candidateSchema>;
/** Exact matches or places per name; beyond this a name is too broad to answer. */
export const MAX_DISCOVERY_CANDIDATES = 50;
export const errorSchema = z.strictObject({ code: z.enum(['ENTITY_NOT_FOUND', 'ENTITY_AMBIGUOUS', 'INVALID_TRANSIT_REF', 'INVALID_ITINERARY', 'TIME_OUTSIDE_WINDOW', 'INVALID_ARGUMENTS']),
  message: z.string(), candidates: z.array(candidateSchema).max(2 * MAX_DISCOVERY_CANDIDATES) });
export class TransitToolError extends Error {
  constructor(readonly code: z.infer<typeof errorSchema>['code'], readonly candidates: Candidate[] = [], readonly hint?: string) { super(code); }
}
const messages = {
  ENTITY_NOT_FOUND: 'No matching transit entity was found. Use find_transit to choose a reference.',
  ENTITY_AMBIGUOUS: 'This name means several different places. Pick one from the conversation or ask the rider, then retry with its ref.',
  INVALID_TRANSIT_REF: 'Use a reference of the kind required by this tool, returned by find_transit or get_departures.',
  INVALID_ITINERARY: 'Pass an itinerary exactly as plan_trip returned it, without edits.',
  TIME_OUTSIDE_WINDOW: 'Narrow the search window or filters; the window must be between one second and seven days and within the candidate budget.',
  INVALID_ARGUMENTS: 'These arguments cannot be combined.',
};
export function errorResult(error: TransitToolError) {
  // Nothing matched, but names are close: offer them as suggestions, never as a match.
  const message = error.code === 'ENTITY_NOT_FOUND' && error.candidates.length
    ? 'No transit entity matches that name. The candidates are the closest names, not matches: confirm one with the rider (or retry with the official station name) before using it.'
    : error.hint ?? messages[error.code];
  return { ...completeResult(errorSchema.parse({ code: error.code, message: `${error.code}: ${message}`, candidates: error.candidates })), isError: true as const };
}
/** Reject request state on calls that did not request input. */
export function checkState(handler: ServerContext): void {
  if (handler.mcpReq.requestState<MetroRequestState>()) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Transit selection state does not match this request');
}
/** A tool result, answer first: provenance goes last, each source once, and a schedule only
 * for feeds the answer names (a region publishes dozens; a subway answer cites the subway). */
export function complete<Structured extends Record<string, unknown>>(structured: Structured) {
  const once = (sources: SourceStatus[]) => [...new Map(sources.map(source => [JSON.stringify(source), source])).values()];
  const dedupe = (value: unknown): unknown => Array.isArray(value) ? value.map(dedupe)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'sources' && Array.isArray(item) ? once(item) : dedupe(item)])) : value;
  const { asOf, sources, attribution, ...answer } = structured as Record<string, unknown>;
  if (!Array.isArray(sources)) return completeResult(structured);
  const body = dedupe(answer) as Record<string, unknown>, all = once(sources as SourceStatus[]), text = JSON.stringify(body);
  const named = new Set([...[...text.matchAll(/"tr:[^:"]+:([^:"]+):/g)].map(match => match[1]), ...[...text.matchAll(/"feedId":"([^"]+)"/g)].map(match => match[1]),
    ...all.filter(source => source.kind !== 'gtfs_schedule').map(source => source.feedId)]);
  const cited = all.filter(source => source.kind !== 'gtfs_schedule' || named.has(source.feedId));
  return completeResult({ asOf, ...body, sources: named.size ? cited : all, attribution } as unknown as Structured);
}
const januarySchedules: Record<string, [string, string]> = {
  AF: ['Angel Island Tiburon Ferry. The 15:00 sailing from Tiburon is for campers only.', 'https://angelislandferry.com/schedule'],
  EE: ['Emery Express', 'https://liveattheemery.com/p/transportation/'],
  EM: ['Emery Go-Round', 'https://emerygoround.com/standard-service/'],
  GP: ['Golden Gate Park Shuttle', 'https://www.sfrecpark.org/1617/Golden-Gate-Park-Free-Shuttle'],
  TF: ['Treasure Island Ferry', 'https://www.tisf.com/ferry'],
  VC: ['Vacaville City Coach', 'https://citycoach.com/find-your-route/'],
  VN: ['Vine Transit. American Canyon school trips are unconfirmed and omitted.', 'https://vinetransit.com/holidays/'],
};

/** Attach the source even to an empty board. Missing holiday data cannot establish a suspension. */
export function scheduleNotes(data: TransitData, start: string, seconds: number, routeRefs: ReadonlySet<string>) {
  const supplement = data.manifest.calendarSupplement;
  const attribution: z.infer<typeof attributionSchema>[] = [];
  const none = { attribution, unconfirmed: false };
  if (!supplement || supplement.startDate !== '20270101' || data.coverage.id !== 'sfbay') return none;
  const first = serviceDateAtInstant(Date.parse(start), 'America/Los_Angeles');
  const last = serviceDateAtInstant(Date.parse(start) + seconds * 1000 - 1, 'America/Los_Angeles');
  if (last < supplement.startDate) return none;
  const operators = new Set(data.indexes.flatMap(index => index.routes.filter(route => routeRefs.has(route.ref))
    .map(route => parseTransitRef(route.agencyRef)?.id)));
  let unconfirmed = false;
  for (const id of supplement.operators) {
    const source = januarySchedules[id];
    const endDate = supplement.operatorEndDates?.[id] ?? supplement.endDate;
    if (!source || !operators.has(id) || first > endDate) continue;
    const holiday = id === 'TF' && first <= '20270101';
    unconfirmed ||= holiday;
    const dates = endDate === '20270331' ? 'Jan 1–Mar 31, 2027' : 'Jan 1–7, 2027';
    attribution.push({ text: dates + ' schedule based on the operator timetable for ' + source[0] +
      (holiday ? '. Jan 1 service is unconfirmed. Check with the operator.' : ''), url: source[1] });
  }
  return { attribution, unconfirmed };
}

export function metadata(coverageId?: string, data?: TransitData, asOf = new Date().toISOString()) {
  return { asOf, sources: data ? scheduleSources(data) : [], attribution: [...(getCoverage(coverageId ?? '')?.attribution ?? [])] };
}
export function unavailable(coverageId?: string, data?: TransitData, reasons: VerificationReason[] = ['COVERAGE_UNAVAILABLE']) {
  return { ...metadata(coverageId, data), status: 'unavailable' as const, reasons };
}
export async function guarded<T>(handler: { mcpReq: Pick<ServerContext['mcpReq'], 'signal'> }, operation: () => Promise<T>, fallback: () => T): Promise<T | ReturnType<typeof errorResult>> {
  try { handler.mcpReq.signal.throwIfAborted(); return await operation(); }
  catch (error) {
    if (ProtocolError.isInstance(error) || handler.mcpReq.signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
    if (error instanceof TransitToolError) return errorResult(error);
    if (error instanceof Error && error.message.startsWith('TIME_OUTSIDE_WINDOW:')) return errorResult(new TransitToolError('TIME_OUTSIDE_WINDOW'));
    return fallback();
  }
}
export interface TransitData {
  coverage: CoverageManifest; manifest: ArtifactManifestV2; version: StaticVersion; indexes: FeedIndex[];
  readObject: (key: string) => Promise<Uint8Array>;
}
/** Verified, content-addressed discovery indexes per bound bucket (one store never vouches for another). */
const discoveryCaches = new WeakMap<R2Bucket, Map<string, FeedIndex>>();
/** Public mode checks belong at the data boundary; catalog registration never changes. */
export async function loadData(context: MetroMcpContext, coverageId: string, signal: AbortSignal, version?: string): Promise<TransitData | null> {
  return phase('loadData', () => loadDataUntraced(context, coverageId, signal, version));
}
/** Whole schedule-shard decodes kept across requests in this isolate: without it every
 * departure board re-decoded the same few megabytes (1.5 s of CPU in NYC). Content-addressed,
 * verified and never mutated by readers. Counted in shard file bytes; heap is about twice. */
export const residentShards = new DecodedShardCache(16 * 1024 * 1024);
/** Discovery indexes each coverage's current manifest names, for cache eviction. */
const currentDiscoveries = new Map<string, string[]>();
async function loadDataUntraced(context: MetroMcpContext, coverageId: string, signal: AbortSignal, version?: string): Promise<TransitData | null> {
  const coverage = getCoverage(coverageId);
  if (!coverage || getCoverageMode(coverage.id, context.env) !== 'on' || !context.env.TRANSIT_ARTIFACTS) return null;
  const bucket = context.env.TRANSIT_ARTIFACTS, store = artifactStore(bucket, coverage.id);
  signal.throwIfAborted();
  const current = version ? await store.read(version) : await store.current();
  signal.throwIfAborted();
  if (!current) return null;
  const readObject = async (key: string) => { signal.throwIfAborted(); const bytes = await readBoundedObject(bucket, key, 64 * 1024 * 1024); signal.throwIfAborted(); return bytes; };
  // Each feed's places index when the manifest has one derived from its current discovery
  // index: everything but the trip IDs, about a third of the bytes in New York. Older
  // artifacts read the discovery index itself.
  const places = new Map((current.manifest.places ?? []).map(item => [`${item.feedId}\n${item.discoverySha256}`, item]));
  const chosen = current.manifest.discoveries.map(descriptor => ({ descriptor, object: places.get(`${descriptor.feedId}\n${descriptor.sha256}`) ?? descriptor }));
  const indexes: FeedIndex[] = []; let total = 0;
  for (const { object } of chosen) {
    total += object.byteLength;
    if (total > 64 * 1024 * 1024) throw new Error('Discovery budget');
  }
  let discoveryCache = discoveryCaches.get(bucket);
  if (!discoveryCache) { discoveryCache = new Map(); discoveryCaches.set(bucket, discoveryCache); }
  // A coverage holds one index per feed (NYC has nine): read the missing ones together, not
  // one round trip after another. Each is still verified and decoded in manifest order.
  const reads = new Map(chosen.filter(({ object }) => !discoveryCache.has(object.sha256))
    .map(({ object }) => { const read = readObject(object.key); read.catch(() => {}); return [object.sha256, read] as const; }));
  // A verified, decoded index of one object: a places index or the feed's discovery index.
  const decoded = async (object: { key: string; sha256: string; byteLength: number }, isPlaces: boolean): Promise<FeedIndex> => {
    const bytes = await (reads.get(object.sha256) ?? readObject(object.key));
    if (bytes.length !== object.byteLength || await sha256(bytes) !== object.sha256) throw new Error('Discovery integrity');
    const index = isPlaces ? decodePlacesIndex(bytes) : decodeDiscoveryIndex(bytes);
    count(isPlaces ? 'placesDecoded' : 'discoveryDecoded'); count('discoveryBytes', bytes.byteLength);
    return index;
  };
  for (let { descriptor, object } of chosen) {
    let isPlaces = object !== descriptor;
    let index = discoveryCache.get(object.sha256);
    if (!index) {
      try { index = await decoded(object, isPlaces); }
      catch (error) {
        // A places index only saves work: when it can't be read or verified, the discovery
        // index it was derived from answers instead, checked exactly as before.
        if (!isPlaces || signal.aborted) throw error;
        console.warn(JSON.stringify({ event: 'places_fallback', coverage: coverage.id, feed: descriptor.feedId }));
        object = descriptor; isPlaces = false;
        index = discoveryCache.get(object.sha256) ?? await decoded(object, false);
      }
      // Content-addressed and verified: safe to reuse across requests in this isolate.
      discoveryCache.set(object.sha256, index);
      // Keep every index any coverage's current manifest uses (NYC has one per feed); drop
      // only older versions. Loading one city must not evict another's.
      currentDiscoveries.set(`${coverage.id}`, chosen.map(item => item.object.sha256));
      const inUse = new Set([...currentDiscoveries.values()].flat());
      for (const sha of [...discoveryCache.keys()]) if (discoveryCache.size > inUse.size + 4 && !inUse.has(sha)) discoveryCache.delete(sha);
    }
    if (index.coverageId !== coverage.id || index.feedId !== descriptor.feedId || index.sourceSha256 !== current.version.sourceVersions[index.feedId] ||
      (isPlaces && (index as { discoverySha256?: string }).discoverySha256 !== descriptor.sha256)) throw new Error('Discovery identity');
    indexes.push(index);
  }
  return { ...current, coverage, indexes, readObject };
}
export function scheduleSources(data: TransitData): SourceStatus[] {
  return data.manifest.sources.map(source => ({ feedId: source.feedId, kind: 'gtfs_schedule', producerTimestamp: null,
    ingestedAt: source.retrievedAt, ageSeconds: null, scheduleVersion: source.sha256 }));
}
export function validRef(value: string, kinds: string[], dated = false): NonNullable<ReturnType<typeof parseTransitRef>> {
  const parsed = parseTransitRef(value);
  if (!parsed || !kinds.includes(parsed.kind) || (dated && parsed.kind === 'trip' && !('serviceDate' in parsed))) throw new TransitToolError('INVALID_TRANSIT_REF');
  return parsed;
}
/** Entities of one verified discovery index, built once: the index is immutable and
 * content-addressed, so the list, reference map and normalized names never change. */
interface EntityIndex { list: readonly Candidate[]; byRef: Map<string, Candidate>; names: Map<string, readonly string[]> }
const entityIndexes = new WeakMap<FeedIndex, Map<string, EntityIndex>>();
function entityIndex(data: TransitData, index: FeedIndex): EntityIndex {
  const agencies = Object.keys(data.manifest.agencyTimezones).filter(ref => parseTransitRef(ref)?.feed === index.feedId).sort();
  const key = agencies.join('\n');
  let byAgencies = entityIndexes.get(index);
  const cached = byAgencies?.get(key);
  if (cached) return cached;
  const routes = new Map(index.routes.map(route => [route.ref as string, route]));
  const list = [
    ...index.stops.map(stop => ({ ref: stop.ref, providerId: stop.providerId, name: sanitizeTransitText(stop.name), kind: 'stop' as const })),
    ...index.routes.map(route => ({ ref: route.ref, providerId: route.providerId, name: sanitizeTransitText(`${route.shortName} ${route.longName}`.trim()), kind: 'route' as const })),
    ...agencies.map(ref => ({ ref, providerId: parseTransitRef(ref)!.id, name: sanitizeTransitText(parseTransitRef(ref)!.id), kind: 'agency' as const })),
  ].map(entity => Object.freeze({ ...entity, coverage: index.coverageId, feed: index.feedId }) as Candidate);
  const names = new Map(list.map(entity => {
    const route = entity.kind === 'route' ? routes.get(entity.ref) : undefined;
    return [entity.ref, Object.freeze([entity.providerId, entity.name, route?.shortName ?? '', route?.longName ?? ''].filter(Boolean).map(normalizeEntityName))] as const;
  }));
  const built: EntityIndex = { list: Object.freeze(list), byRef: new Map(list.map(entity => [entity.ref, entity])), names };
  if (!byAgencies) { byAgencies = new Map(); entityIndexes.set(index, byAgencies); }
  byAgencies.set(key, built);
  return built;
}
/** Trip IDs of places indexes, filled by loadTripIds from the feed's discovery index. */
const tripIdLists = new WeakMap<FeedIndex, string[]>();
const tripIdsOf = (index: FeedIndex) => index.tripProviderIds ?? tripIdLists.get(index);
/** Loads the trip IDs of these feeds (all of the coverage's by default) where only a places
 * index is held: the feed's discovery index is read, verified against the manifest and
 * decoded, and only its trip IDs are kept. */
export async function loadTripIds(data: TransitData, feedIds?: readonly string[]): Promise<void> {
  const missing = data.indexes.filter(index => (!feedIds || feedIds.includes(index.feedId)) && !tripIdsOf(index));
  await Promise.all(missing.map(async index => {
    const descriptors = data.manifest.discoveries.filter(item => item.feedId === index.feedId);
    if (descriptors.length !== 1) throw new Error('Discovery identity');
    const descriptor = descriptors[0]!, bytes = await data.readObject(descriptor.key);
    if (bytes.length !== descriptor.byteLength || await sha256(bytes) !== descriptor.sha256) throw new Error('Discovery integrity');
    const full = decodeDiscoveryIndex(bytes);
    count('tripIdsLoaded');
    if (full.coverageId !== index.coverageId || full.feedId !== index.feedId || full.sourceSha256 !== index.sourceSha256) throw new Error('Discovery identity');
    tripIdLists.set(index, full.tripProviderIds);
  }));
}
/** Loads the trip IDs a ref needs, when it names a trip: only that trip's feed. */
export async function loadTripIdsFor(data: TransitData, ref: string): Promise<void> {
  const parsed = parseTransitRef(ref);
  if (parsed?.kind === 'trip') await loadTripIds(data, [parsed.feed]);
}
/** A free-text query that could be a trip ID: one word with a digit in it. Station, line and
 * place names are matched without loading trip IDs; IDs like "AFA25GEN-1092-Weekday-00_054800_1..S03R" load them. */
export const mayBeTripId = (query: string) => /^\S+$/.test(query.trim()) && /\d/.test(query);

/** Trips are looked up by exact ID, never listed: a bus network publishes hundreds of
 * thousands, and `tripProviderIds` is sorted, so a binary search finds one. */
function tripCandidate(index: FeedIndex, id: string): Candidate | undefined {
  const ids = tripIdsOf(index);
  if (!ids) throw new Error('Trip IDs are not loaded for this feed');
  let low = 0, high = ids.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1, value = ids[middle]!;
    if (value === id) return Object.freeze({ ref: formatEntityRef({ coverage: index.coverageId, feed: index.feedId, kind: 'trip', id }), providerId: id, name: sanitizeTransitText(id), kind: 'trip', coverage: index.coverageId, feed: index.feedId }) as Candidate;
    if (value < id) low = middle + 1; else high = middle - 1;
  }
  return undefined;
}
export function entities(data: TransitData): readonly Candidate[] {
  return data.indexes.length === 1 ? entityIndex(data, data.indexes[0]!).list : data.indexes.flatMap(index => entityIndex(data, index).list);
}
const FIXED_GUIDEWAY = new Set(['subway', 'rail', 'tram', 'cable_tram', 'ferry', 'aerial', 'funicular', 'monorail']);
type StopFacts = Required<Pick<Candidate, 'stopType' | 'modes' | 'routeNames' | 'routeCount'>> & Pick<Candidate, 'stationRef' | 'coordinates'>;
const stopFactCache = new WeakMap<FeedIndex, Map<string, StopFacts>>();
/** What each stop is and what serves it (a station counts its platforms' lines), built
 * once per immutable discovery index. */
function stopFacts(index: FeedIndex): Map<string, StopFacts> {
  let facts = stopFactCache.get(index);
  if (facts) return facts;
  const routes = new Map(index.routes.map(route => [route.ref as string, route]));
  const children = new Map<string, string[]>();
  for (const stop of index.stops) if (stop.parentStationRef) children.set(stop.parentStationRef, [...children.get(stop.parentStationRef) ?? [], stop.ref]);
  facts = new Map();
  for (const stop of index.stops) {
    const served = new Set<string>([stop.ref, ...children.get(stop.ref) ?? []].flatMap(ref => index.stopRoutes[ref as TransitRef] ?? []));
    const lines = [...served].flatMap(ref => routes.get(ref) ?? []);
    facts.set(stop.ref, {
      stopType: stop.locationType === 1 ? 'station' : stop.locationType === 2 ? 'entrance' : stop.parentStationRef ? 'platform' : stop.locationType === 0 ? 'stop' : 'other',
      modes: [...new Set(lines.map(route => route.mode))].sort(), routeNames: [...new Set(lines.map(routeName))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).slice(0, 10),
      routeCount: served.size, ...(stop.parentStationRef ? { stationRef: stop.parentStationRef } : {}),
      coordinates: stop.latitude != null && stop.longitude != null ? { latitude: stop.latitude, longitude: stop.longitude } : null,
    });
  }
  stopFactCache.set(index, facts);
  return facts;
}
/** A stop candidate with what it is and what serves it; other kinds unchanged. */
export function describeCandidate(data: TransitData, entity: Candidate): Candidate {
  if (entity.kind !== 'stop') return entity;
  const index = data.indexes.find(index => index.feedId === entity.feed), facts = index && stopFacts(index).get(entity.ref);
  return facts ? { ...entity, ...facts } : entity;
}
/** Name matches, best first: exact or alias names, then names starting with the query, then
 * any containing it; within each, stations before standalone stops before platforms, rail
 * before bus, busier stops, shorter names. A platform whose station also matched is left to it. */
export function candidates(data: TransitData, query: string, kind?: string): Candidate[] {
  return rankedCandidates(data, query, kind).map(item => item.entity);
}
/** Candidates with their rank, so results from several coverages can be merged in order. */
export function rankedCandidates(data: TransitData, query: string, kind?: string): { entity: Candidate; rank: number[] }[] {
  const exact = rankedMatches(data, query, kind, false);
  // "16th St Mission BART": no stop name begins so, so match the rest among that operator's stops.
  if (!exact.some(item => item.rank[0]! <= 1) && kind !== 'route' && kind !== 'agency') {
    const operator = operatorQuery(data, query);
    const served = operator ? rankedCandidates(data, operator.rest, kind).filter(item => operator.serves(item.entity)) : [];
    // "14 St, Manhattan", "Pentagon on the Blue Line": the name without where it is, its
    // direction or line, preferring stops on the line named. Words all in one stop's name
    // ("Oakland Airport") are its name unless the rest is another stop's whole name ("Jamaica,
    // Queens"); a locality before the name goes only when nothing else matches.
    const named = exact.length > 0 && exact[0]!.rank[0]! <= 3;
    const qualified = qualifiedQuery(data, query, !named && !served.length);
    const found = qualified ? rankedCandidates(data, qualified.rest, kind) : [];
    const onLine = qualified?.lines.length ? found.filter(item => servesLine(data, item.entity, qualified.lines)) : [];
    const located = named && !found.some(item => item.rank[0] === 0) ? [] : onLine.length ? onLine : found;
    // Whichever reading names a stop more closely: "Metro Center DC" is Metro Center in DC, not
    // "Center" on Metro.
    if (served.length || located.length) return !located.length || served.length && compareRanks(served[0]!.rank, located[0]!.rank) <= 0 ? served : located;
  }
  // Nothing by name: try misspellings, ranked after every real match.
  return exact.length || normalizeEntityName(query).length < 3 ? exact : rankedMatches(data, query, kind, true);
}
/** The operator a query names, and the rest of it; null unless something is left to match. */
function operatorQuery(data: TransitData, query: string): { rest: string; serves: (entity: Candidate) => boolean } | null {
  const words = normalizeEntityName(query).split(' ');
  for (const operator of data.coverage.operators ?? []) for (const name of operator.names) {
    const own = normalizeEntityName(name).split(' ');
    const at = words.findIndex((_, start) => own.every((word, offset) => words[start + offset] === word));
    if (at < 0) continue;
    const rest = [...words.slice(0, at), ...words.slice(at + own.length)].join(' ');
    if (!significant(rest).length) continue;
    return { rest, serves: entity => entity.kind === 'stop' && (operator.feeds?.includes(entity.feed) ||
      !!operator.agencies && stopAgencies(data, entity).some(agency => operator.agencies!.includes(agency))) };
  }
  return null;
}
const TRAILING = new Set(['uptown', 'downtown', 'northbound', 'southbound', 'eastbound', 'westbound', 'inbound', 'outbound', 'platform', 'platforms', 'on', 'in', 'the', 'at', 'near']);
const LINE_WORDS = new Set(['line', 'lines', 'train', 'trains']);
const COLORS = new Set(['red', 'blue', 'orange', 'silver', 'green', 'yellow', 'purple', 'brown', 'gold']);
/** A word that can name a line by itself: "1", "A", "7X", "N", "Red". */
const lineLike = (word: string) => /^([a-z]|\d{1,3}|[a-z]\d|\d[a-z])$/.test(word) || COLORS.has(word);
/** A query without what riders add after a stop's name (its locality, direction, platform, line:
 * "14 St on the 1 line, uptown platform") or before it ("San Francisco 4th and King"); null
 * unless something was taken off and a name is left. */
function qualifiedQuery(data: TransitData, query: string, leading = true): { rest: string; lines: string[] } | null {
  const normalized = normalizeEntityName(query);
  let words = normalized.split(' ');
  const places = (data.coverage.localities ?? []).map(name => normalizeEntityName(name).split(' ')).sort((a, b) => b.length - a.length);
  const lines: string[] = [];
  for (let changed = true; changed && words.length > 1;) {
    const last = words.at(-1)!, on = words.lastIndexOf('on'), after = words.slice(on + 1).filter(word => word !== 'the');
    const place = places.find(own => own.length < words.length && own.every((word, offset) => words[words.length - own.length + offset] === word));
    let at = words.length - 1;
    while (LINE_WORDS.has(last) && at > 1 && lineLike(words[at - 1]!)) at--;
    if (TRAILING.has(last)) words.pop();
    else if (at < words.length - 1) { lines.push(...words.slice(at, -1)); words = words.slice(0, at); }
    else if (on > 0 && after.length && after.length <= 2 && after.every(lineLike)) { lines.push(...after); words = words.slice(0, on); }
    else if (place) words = words.slice(0, -place.length);
    else changed = false;
  }
  const lead = leading && places.find(own => own.length < words.length && own.every((word, offset) => words[offset] === word));
  if (lead) words = words.slice(lead.length);
  const rest = words.join(' ');
  return rest !== normalized && significant(rest).length ? { rest, lines } : null;
}
/** Whether a line named by a rider ("1", "Red", "N") serves a stop or its station's platforms. */
function servesLine(data: TransitData, entity: Candidate, lines: string[]): boolean {
  const index = data.indexes.find(index => index.feedId === entity.feed);
  if (!index || entity.kind !== 'stop') return false;
  let names = stopLineCache.get(index);
  if (!names) {
    // A line's short name ("6", "Red-N" as Red); its long name only without one ("6 Avenue Express" is the D).
    const routes = new Map(index.routes.map(route => {
      const own = normalizeEntityName(route.shortName || route.longName);
      return [route.ref as string, own ? [own, own.split(' ')[0]!] : []];
    }));
    names = new Map();
    for (const stop of index.stops) for (const ref of [stop.ref, stop.parentStationRef].filter(Boolean) as string[])
      names.set(ref, new Set([...names.get(ref) ?? [], ...(index.stopRoutes[stop.ref as TransitRef] ?? []).flatMap(route => routes.get(route) ?? [])]));
    stopLineCache.set(index, names);
  }
  const own = names.get(entity.ref);
  return !!own && lines.some(line => own.has(line));
}
const stopLineCache = new WeakMap<FeedIndex, Map<string, Set<string>>>();
/** Agency IDs whose lines serve a stop or its station's platforms. */
function stopAgencies(data: TransitData, entity: Candidate): string[] {
  const index = data.indexes.find(index => index.feedId === entity.feed);
  if (!index) return [];
  let agencies = stopAgencyCache.get(index);
  if (!agencies) {
    const routes = new Map(index.routes.map(route => [route.ref as string, parseTransitRef(route.agencyRef)?.id ?? '']));
    agencies = new Map();
    for (const stop of index.stops) for (const ref of [stop.ref, stop.parentStationRef].filter(Boolean) as string[])
      agencies.set(ref, [...new Set([...agencies.get(ref) ?? [], ...(index.stopRoutes[stop.ref as TransitRef] ?? []).map(route => routes.get(route) ?? '')])]);
    stopAgencyCache.set(index, agencies);
  }
  return agencies.get(entity.ref) ?? [];
}
const stopAgencyCache = new WeakMap<FeedIndex, Map<string, string[]>>();
export const compareRanks = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) - (b[i] ?? 0); return 0; };
function rankedMatches(data: TransitData, query: string, kind: string | undefined, fuzzy: boolean): { entity: Candidate; rank: number[] }[] {
  const normalized = normalizeEntityName(query), aliasStops = aliasStopNames(data, normalized);
  const found: { entity: Candidate; rank: number[] }[] = [];
  for (const index of data.indexes) {
    const trip = (!kind || kind === 'trip') && tripIdsOf(index) ? tripCandidate(index, query.trim()) : undefined;
    if (trip) found.push({ entity: trip, rank: [0] });
    const { list, names } = entityIndex(data, index);
    for (const entity of list) {
      if (kind && kind !== entity.kind) continue;
      const own = names.get(entity.ref)!, alias = aliasMatch(entity, aliasStops);
      const contains = alias || own.some(name => name.includes(normalized)), every = !contains && allWords(normalized, own);
      if (fuzzy ? !nearMiss(normalized, own) : !contains && !every && !allWords(normalized, own, true)) continue;
      // Exact, prefix, substring, every word in any order, every word but filler ("station"), misspellings.
      const match = fuzzy ? 5 : contains ? alias || own.includes(normalized) ? 0 : own.some(name => name.startsWith(normalized) || name.includes(` ${normalized}`)) ? 1 : 2 : every ? 3 : 4;
      const described = describeCandidate(data, entity);
      const type = described.stopType === undefined || described.stopType === 'station' ? 0 : described.stopType === 'stop' ? 1 : 2;
      const mode = described.modes === undefined ? 0 : described.modes.some(item => FIXED_GUIDEWAY.has(item)) ? 0 : described.modes.length ? 1 : 2;
      found.push({ entity: described, rank: [match, type, mode, -(described.routeCount ?? 0), described.name.length] });
    }
  }
  const refs = new Set(found.map(item => item.entity.ref));
  return found.filter(item => !(item.entity.stationRef && item.entity.stopType !== 'station' && refs.has(item.entity.stationRef)))
    .sort((a, b) => compareRanks(a.rank, b.rank) || a.entity.providerId.localeCompare(b.entity.providerId) || a.entity.ref.localeCompare(b.entity.ref));
}
/** A place a rider names: the stops it stands for (stations, or stops outside any station),
 * and the best of them to describe it by. */
export type Place = { candidate: Candidate; members: TransitRef[] };
/** Matches this close to a place's best match are the same place: one rider-facing name
 * for stations across the street from each other (34 St-Penn Station's two subway stations). */
export const PLACE_RADIUS_METRES = 400;
/** The places a typed name stands for, best first. Matches are its exact names and reviewed
 * aliases when any exist, else every match. A place gathers, around its best remaining match,
 * the same station complex, matches within a short walk, and for an alias every stop it names
 * (an airport's terminals). Different places are never merged: that is the rider's to say. */
export function stopPlaces(data: TransitData, query: string): Place[] {
  // Entrances lead into a station; they are never where a journey boards.
  const boardable = (list: Candidate[]) => { const kept = list.filter(candidate => candidate.stopType !== 'entrance' && candidate.stopType !== 'other'); return kept.length ? kept : list; };
  // Exact by the name the rider gave, or by it without an operator ("Pentagon Metrorail") or a
  // locality, direction or line ("Metro Center, DC").
  const operator = operatorQuery(data, query);
  const forms = [query, operator?.rest, qualifiedQuery(data, query)?.rest, operator && qualifiedQuery(data, operator.rest)?.rest].filter((form): form is string => !!form);
  const all = boardable(candidates(data, query, 'stop')), exact = all.filter(candidate => forms.some(form => ambiguityCandidate(data, candidate, form))), matches = exact.length ? exact : all;
  // A name no stop carries exactly, matching stations ("Embarcadero" BART) and street stops that
  // only carry it as a cross street ("The Embarcadero & Folsom St"), means the stations: street
  // stops join a station's place when beside it, and are never a place of their own.
  const stationsFirst = !exact.length && matches.some(match => !streetStop(match));
  const shown = (list: Candidate[]) => stationsFirst ? list.filter(match => !streetStop(match)) : list;
  const alias = exact.length > 0 && forms.some(form => aliasStopNames(data, normalizeEntityName(form)).size > 0);
  const roots = matches.map(match => (stationOf(data, match.ref) ?? match.ref) as TransitRef);
  const complex = stationComplexes(data, roots.filter(root => stopsByRef(data).has(root)));
  const places: Place[] = [], placed = new Set<number>();
  for (const [at, seed] of matches.entries()) {
    if (placed.has(at) || stationsFirst && streetStop(seed)) continue;
    // Stops named for the seed and more (its gates, bays: "Ferry Building Gate G") belong to it a
    // little further out; another stop of the same name is another station.
    const named = normalizeEntityName(seed.name);
    const group = matches.flatMap((match, other) => {
      if (placed.has(other)) return [];
      const metres = metresBetween(seed.coordinates, match.coordinates);
      return other === at || alias || complex.get(roots[at]!) !== undefined && complex.get(roots[at]!) === complex.get(roots[other]!) ||
        metres <= PLACE_RADIUS_METRES || metres <= 2 * PLACE_RADIUS_METRES && normalizeEntityName(match.name).startsWith(`${named} `) ? [other] : [];
    });
    for (const other of group) placed.add(other);
    places.push({ candidate: sameStation(data, shown(group.map(other => matches[other]!)))[0]!, members: [...new Set(group.map(other => roots[other]!))] });
  }
  return places;
}
const HEAVY_MODES = new Set(['subway', 'rail', 'ferry', 'monorail']);
/** A stop named for the corner it stands on (not a named station), served only by street-running lines. */
const streetStop = (candidate: Candidate) => !candidate.modes?.some(mode => HEAVY_MODES.has(mode)) && /&|\//.test(candidate.name) && !/\bstation\b/i.test(candidate.name);
/** The stations a stop reference stands for: its whole complex. */
export const refPlace = (data: TransitData, ref: string): TransitRef[] => [asTransitRef(ref), ...complexStations(data, ref).map(asTransitRef)];
const metresBetween = (a: Candidate['coordinates'], b: Candidate['coordinates']) => {
  if (!a || !b) return Infinity;
  const radians = Math.PI / 180, x = (b.longitude - a.longitude) * radians * Math.cos((a.latitude + b.latitude) * radians / 2), y = (b.latitude - a.latitude) * radians;
  return Math.hypot(x, y) * 6_371_000;
};
/** How a rider tells places apart: the name, and the lines and modes there. */
export const placeLabel = (candidate: Candidate) => {
  const lines = candidate.routeNames?.slice(0, 6).join(', '), modes = candidate.modes?.join('/');
  return lines || modes ? `${candidate.name} (${[lines, modes].filter(Boolean).join(' ')})` : candidate.name;
};
/** A name that stands for several different places: a question a rider can answer, with each
 * place's reference for the retry. */
export function ambiguousPlaces(query: string, places: Place[]): TransitToolError {
  const listed = places.slice(0, 5).map(place => placeLabel(place.candidate)).join('; ');
  return new TransitToolError('ENTITY_AMBIGUOUS', places.map(place => place.candidate),
    `"${sanitizeTransitText(query, 80)}" is ${places.length} different places: ${listed}${places.length > 5 ? '; …' : ''}. Pick one from the conversation, or ask the rider which; then retry with that candidate's ref or a more specific name.`);
}
/** Spellings riders and agencies use interchangeably, folded the same way on both sides:
 * "King Street" finds "King St-Old Town", "W 4th St" finds "W 4 St-Wash Sq". */
const WORD_FORMS: Readonly<Record<string, string>> = { street: 'st', avenue: 'av', ave: 'av', road: 'rd', boulevard: 'blvd', square: 'sq', place: 'pl',
  parkway: 'pkwy', drive: 'dr', center: 'ctr', centre: 'ctr', east: 'e', west: 'w', north: 'n', south: 's', saint: 'st', mount: 'mt', fort: 'ft',
  heights: 'hts', junction: 'jct', and: '&' };
const normalizeEntityName = (value: string) => value.normalize('NFKC').toLowerCase().replace(/['’]/g, '').replace(/&/g, ' & ').replace(/[-–—/.,()+]/g, ' ')
  .trim().split(/\s+/).map(word => WORD_FORMS[word] ?? word.replace(/^(\d+)(st|nd|rd|th)$/, '$1')).join(' ');
/** Letter trigrams of a folded name, padded so short words still count. */
function trigrams(value: string): Set<string> {
  const padded = `  ${value} `, grams = new Set<string>();
  for (let at = 0; at + 3 <= padded.length; at++) grams.add(padded.slice(at, at + 3));
  return grams;
}
const trigramCache = new WeakMap<FeedIndex, Map<string, Set<string>>>();
/** The closest stop names when nothing matches ("Gallery Pl-Chinatown" → Gallery Place):
 * trigram similarity survives word order, abbreviations and misspellings. Suggestions only;
 * no tool ever resolves a name to one of them on its own. */
export function closestStops(data: TransitData, query: string, limit = 5): Candidate[] {
  const wanted = trigrams(normalizeEntityName(query));
  if (wanted.size < 3) return [];
  const scored: { entity: Candidate; score: number }[] = [];
  for (const index of data.indexes) {
    let cache = trigramCache.get(index);
    if (!cache) { cache = new Map(); trigramCache.set(index, cache); }
    for (const entity of entityIndex(data, index).list) {
      if (entity.kind !== 'stop') continue;
      const name = normalizeEntityName(entity.name);
      let grams = cache.get(name);
      if (!grams) { grams = trigrams(name); cache.set(name, grams); }
      let shared = 0;
      for (const gram of wanted) if (grams.has(gram)) shared++;
      const score = 2 * shared / (wanted.size + grams.size);
      if (score >= 0.35) scored.push({ entity, score });
    }
  }
  const described = scored.sort((a, b) => b.score - a.score || a.entity.ref.localeCompare(b.entity.ref)).slice(0, limit * 4).map(item => describeCandidate(data, item.entity));
  // A station stands for its platforms and entrances.
  const stations = new Set(described.filter(item => item.stopType === 'station').map(item => item.ref));
  return described.filter(item => !(item.stationRef && stations.has(item.stationRef)) && item.stopType !== 'entrance').slice(0, limit);
}
/** Words that say what kind of place, not which: "Times Square station", "the Metro at Dupont". */
const FILLER = new Set(['the', 'station', 'stn', 'stop', 'metro', 'subway', 'train', 'trains', 'rail', 'bus', 'at', 'of']);
const significant = (normalized: string) => normalized.split(' ').filter(word => word && !FILLER.has(word));
/** Every query word is a word of the name, or begins one, in any order ("42 st times sq");
 * with `meaningful`, only the words that are not filler. */
function allWords(query: string, names: readonly string[], meaningful = false): boolean {
  const words = meaningful ? significant(query) : query.split(' ').filter(Boolean);
  return words.length > 0 && names.some(name => { const own = name.split(' '); return words.every(word => own.some(item => item === word || word.length >= 3 && item.startsWith(word))); });
}
/** Edits between two words, or `limit + 1` once it is certainly more. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...row) > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length]!;
}
/** Each folded word's spelled-out forms: a misspelling is of the long word ("sqare" of "square"). */
const LONG_FORMS = Object.entries(WORD_FORMS).reduce((forms, [long, short]) => forms.set(short, [...forms.get(short) ?? [], long]), new Map<string, string[]>());
/** A misspelled name ("Crystl Cty"): every query word within an edit or two of, or a prefix of, a word of the name. */
function nearMiss(query: string, names: readonly string[]): boolean {
  const words = significant(query).filter(word => word.length >= 2);
  return words.length > 0 && names.some(name => {
    const own = name.split(' ');
    const limit = (word: string) => word.length >= 6 ? 2 : 1;
    return words.every(word => own.some(item => item.startsWith(word) || word.length >= 3 && [item, ...LONG_FORMS.get(item) ?? []].some(form => editDistance(word, form, limit(word)) <= limit(word))));
  });
}
function entityNames(data: TransitData, entity: Candidate): readonly string[] {
  const index = data.indexes.find(index => index.feedId === entity.feed);
  return (index && entityIndex(data, index).names.get(entity.ref)) ?? [entity.providerId, entity.name].filter(Boolean).map(normalizeEntityName);
}
/** Normalized stop names a reviewed public place alias stands for (empty when none match). */
function aliasStopNames(data: TransitData, normalized: string): Set<string> {
  return new Set((data.coverage.placeAliases ?? []).filter(place => place.aliases.some(alias => normalizeEntityName(alias) === normalized))
    .flatMap(place => place.stopNames.map(normalizeEntityName)));
}
const aliasMatch = (entity: Candidate, aliasStops: Set<string>) => entity.kind === 'stop' && aliasStops.size > 0 && aliasStops.has(normalizeEntityName(entity.name));
function placeAliasMatch(data: TransitData, entity: Candidate, normalized: string): boolean {
  return aliasMatch(entity, aliasStopNames(data, normalized));
}
export const exactCandidate = (data: TransitData, entity: Candidate, query: string) =>
  entityNames(data, entity).includes(normalizeEntityName(query)) || placeAliasMatch(data, entity, normalizeEntityName(query));
/** A public place alias must not hide separately named stops, such as airport terminals. */
export function ambiguityCandidate(data: TransitData, entity: Candidate, query: string): boolean {
  const normalized = normalizeEntityName(query);
  return exactCandidate(data, entity, query) || entity.kind === 'stop' && normalizeEntityName(entity.name).includes(normalized) &&
    (data.coverage.placeAliases ?? []).some(place => place.aliases.some(alias => normalizeEntityName(alias) === normalized)) && nearAliasTargets(data, entity, normalized);
}
/** A stop that only carries an alias in its name ("Decoto Rd & Union Square", 40 km from San
 * Francisco's) is that place only if it lies near the alias's own stops. */
const ALIAS_RADIUS_METRES = 3000;
const aliasTargetCache = new WeakMap<TransitData['indexes'], Map<string, { latitude: number; longitude: number }[]>>();
function nearAliasTargets(data: TransitData, entity: Candidate, normalized: string): boolean {
  let byAlias = aliasTargetCache.get(data.indexes);
  if (!byAlias) { byAlias = new Map(); aliasTargetCache.set(data.indexes, byAlias); }
  let targets = byAlias.get(normalized);
  if (!targets) {
    const names = aliasStopNames(data, normalized);
    targets = [...stopsByRef(data).values()].filter(stop => names.has(normalizeEntityName(stop.name)) && stop.latitude != null && stop.longitude != null)
      .map(stop => ({ latitude: stop.latitude!, longitude: stop.longitude! }));
    byAlias.set(normalized, targets);
  }
  const stop = stopsByRef(data).get(entity.ref);
  if (!targets.length || stop?.latitude == null || stop.longitude == null) return true;
  const radians = Math.PI / 180;
  return targets.some(target => Math.hypot((stop.longitude! - target.longitude) * radians * Math.cos(target.latitude * radians), (stop.latitude! - target.latitude) * radians) * 6_371_000 <= ALIAS_RADIUS_METRES);
}
/** Matches that all belong to one station complex name one place, and resolve to its
 * station. A complex is a GTFS station with its platforms and entrances, together with
 * same-named stations published separately within a short walk (for example the four
 * "Times Sq-42 St" stations). Same-named stations farther apart stay separate candidates. */
export const COMPLEX_RADIUS_METRES = 200;
/** Groups same-named stations into complexes: the publisher links them with a transfer,
 * or they lie within a short walk of each other. Maps each station to its complex's first station. */
function stationComplexes(data: TransitData, roots: string[]): Map<string, string> {
  const stops = stopsByRef(data);
  const metres = (a: ScheduleStopLike, b: ScheduleStopLike) => {
    if (a.latitude === null || a.longitude === null || b.latitude === null || b.longitude === null) return Infinity;
    const radians = Math.PI / 180, x = (b.longitude - a.longitude) * radians * Math.cos((a.latitude + b.latitude) * radians / 2), y = (b.latitude - a.latitude) * radians;
    return Math.hypot(x, y) * 6_371_000;
  };
  roots = [...new Set(roots)].sort();
  const linked = new Set(data.indexes.flatMap(index => index.stationLinks ?? []).map(([a, b]) => `${a}\n${b}`));
  const parent = new Map(roots.map(root => [root, root]));
  const find = (root: string): string => { let at = root; while (parent.get(at) !== at) at = parent.get(at)!; return at; };
  for (const [index, a] of roots.entries()) for (const b of roots.slice(index + 1)) {
    const left = stops.get(a)!, right = stops.get(b)!;
    if (normalizeEntityName(left.name) !== normalizeEntityName(right.name)) continue;
    if (linked.has(`${a}\n${b}`) || metres(left, right) <= COMPLEX_RADIUS_METRES) {
      const [x, y] = [find(a), find(b)].sort() as [string, string];
      parent.set(y, x);
    }
  }
  return new Map(roots.map(root => [root, find(root)]));
}
const stopMaps = new WeakMap<TransitData['indexes'], Map<string, ScheduleStop>>();
function stopsByRef(data: TransitData): Map<string, ScheduleStop> {
  let stops = stopMaps.get(data.indexes);
  if (!stops) { stops = new Map(data.indexes.flatMap(index => index.stops).map(stop => [stop.ref as string, stop])); stopMaps.set(data.indexes, stops); }
  return stops;
}
function stationOf(data: TransitData, ref: string): string | undefined {
  const stop = stopsByRef(data).get(ref);
  return stop?.locationType === 1 ? ref : stop?.parentStationRef;
}
export function sameStation(data: TransitData, matches: Candidate[]): Candidate[] {
  if (matches.length < 2) return matches;
  const complex = stationComplexes(data, matches.flatMap(match => { const root = match.kind === 'stop' ? stationOf(data, match.ref) : undefined; return root ? [root] : []; }));
  // One candidate per place, in the original rank order; a place is its complex's first station.
  const seen = new Set<string>(), result: Candidate[] = [];
  for (const match of matches) {
    const root = match.kind === 'stop' ? stationOf(data, match.ref) : undefined;
    if (!root) { result.push(match); continue; }
    const place = complex.get(root)!;
    if (seen.has(place)) continue;
    seen.add(place);
    result.push(matches.find(candidate => candidate.ref === place) ?? match);
  }
  return result;
}
/** The name riders use for a route: its short name ("A", "7"), unless that is only the
 * initial of the long name, as WMATA publishes "R" for "Red". */
export function routeName(route: { shortName: string; longName: string }): string {
  const initial = route.shortName.length === 1 && route.longName.toUpperCase().startsWith(route.shortName.toUpperCase());
  return sanitizeTransitText(!route.shortName || initial ? route.longName || route.shortName : route.shortName, 120);
}
/** For agency-split schedules only (else undefined, meaning every agency): the agencies a
 * journey can use. A station or stop endpoint brings the agencies serving it; a point
 * brings those with a stop within the walking limit; the regional backbone (agencies
 * running only rail, subway or ferry) joins them. A journey needing a third local agency
 * between the two ends is not searched. */
export function journeyAgencies(data: TransitData, endpoints: readonly (TransitRef | { latitude: number; longitude: number })[], walkMetres: number): TransitRef[] | undefined {
  if (!data.manifest.shards.some(shard => shard.agencyRefs)) return undefined;
  const routes = new Map(data.indexes.flatMap(index => index.routes).map(route => [route.ref as string, route]));
  const agencies = new Set<TransitRef>(), modes = new Map<string, Set<string>>();
  for (const route of routes.values()) { const set = modes.get(route.agencyRef) ?? new Set<string>(); set.add(route.mode); modes.set(route.agencyRef, set); }
  for (const [agency, set] of modes) if ([...set].every(mode => BACKBONE_MODES.has(mode))) agencies.add(agency as TransitRef);
  const serve = (stop: string) => { for (const index of data.indexes) for (const route of index.stopRoutes[stop as TransitRef] ?? []) { const agency = routes.get(route)?.agencyRef; if (agency) agencies.add(agency); } };
  const metres = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
    const radians = Math.PI / 180, x = (b.longitude - a.longitude) * radians * Math.cos((a.latitude + b.latitude) * radians / 2), y = (b.latitude - a.latitude) * radians;
    return Math.hypot(x, y) * 6_371_000;
  };
  for (const endpoint of endpoints) {
    if (typeof endpoint === 'string') {
      serve(endpoint);
      for (const index of data.indexes) for (const stop of index.stops) if (stop.parentStationRef === endpoint) serve(stop.ref);
      continue;
    }
    for (const index of data.indexes) for (const stop of index.stops) {
      if (stop.latitude !== null && stop.longitude !== null && metres(endpoint, { latitude: stop.latitude, longitude: stop.longitude }) <= walkMetres) serve(stop.ref);
    }
  }
  return [...agencies].sort();
}
// A regional timetable can exceed the Worker budget in a single day. Resolve
// operators from authoritative routes. Keep whole trips for feeds whose block
// continuations may depend on another line in the same timetable.
export function scheduleForRoutes(data: TransitData, refs: string[]) {
  if (!refs.length || !data.manifest.shards.some(shard => shard.agencyRefs)) return {};
  const routes = new Set(refs.map(asTransitRef));
  const known = data.indexes.flatMap(index => index.routes).filter(route => routes.has(route.ref));
  if (known.length !== routes.size) return {};
  const agencyRefs = [...new Set(known.map(route => route.agencyRef))];
  const noBlocks = data.manifest.sources.every(source => source.derivedFrom?.ignoredFields?.includes('trips.txt:block_id'));
  return { agencyRefs, ...(noBlocks ? { decodeRoutes: routes } : {}), readConcurrency: 4 };
}

/** Agencies to decode for a station board: the caller's filter, narrowed for agency-split
 * schedules to the agencies whose routes serve these stops. */
export function stationAgencies(data: TransitData, stopRefs: ReadonlySet<string>, requested?: readonly string[]): TransitRef[] | undefined {
  const filter = requested?.map(asTransitRef);
  if (!data.manifest.shards.some(shard => shard.agencyRefs)) return filter;
  const routes = new Map(data.indexes.flatMap(index => index.routes).map(route => [route.ref as string, route.agencyRef]));
  const serving = new Set<TransitRef>();
  for (const index of data.indexes) for (const stop of stopRefs) for (const route of index.stopRoutes[stop as TransitRef] ?? []) { const agency = routes.get(route); if (agency) serving.add(agency); }
  return [...serving].filter(agency => !filter || filter.includes(agency)).sort();
}
/** A line a model can ride, with the stop that makes it reachable. */
export const routeHintSchema = z.strictObject({ ref: z.string(), name: z.string(), mode: z.string(), agencyRef: z.string(),
  stopRef: z.string().describe('The nearest stop the line serves.'), stopName: z.string(), walkMetres: z.number().nonnegative() });
export const routeHintsSchema = z.strictObject({
  direct: z.array(routeHintSchema).describe('Lines serving stops near both ends: a one-seat ride may exist.'),
  origin: z.array(routeHintSchema), destination: z.array(routeHintSchema),
}).describe('Lines near each end. Pass the ones you would ride (in plan_trip.routes) to have their trips searched and validated.');
const ROUTE_HINT_LIMIT = 12;
/** Lines within walking distance of each end of a journey, nearest stop first. Computed from
 * the resident discovery index: no timetable is read, so it answers even where a search cannot. */
export function routeHints(data: TransitData, origin: TransitRef | { latitude: number; longitude: number }, destination: TransitRef | { latitude: number; longitude: number }, walkMetres: number): z.infer<typeof routeHintsSchema> {
  const stops = stopsByRef(data), routes = new Map(data.indexes.flatMap(index => index.routes).map(route => [route.ref as string, route]));
  const at = (endpoint: TransitRef | { latitude: number; longitude: number }) => {
    if (typeof endpoint !== 'string') return endpoint;
    const stop = stops.get(endpoint), parent = stop?.parentStationRef ? stops.get(stop.parentStationRef) : undefined;
    const latitude = stop?.latitude ?? parent?.latitude, longitude = stop?.longitude ?? parent?.longitude;
    return latitude != null && longitude != null ? { latitude, longitude } : undefined;
  };
  const near = (endpoint: TransitRef | { latitude: number; longitude: number }) => {
    const point = at(endpoint), best = new Map<string, z.infer<typeof routeHintSchema>>();
    if (!point) return best;
    const radians = Math.PI / 180, cos = Math.cos(point.latitude * radians);
    for (const index of data.indexes) for (const [stopRef, routeRefs] of Object.entries(index.stopRoutes)) {
      const stop = stops.get(stopRef);
      if (stop?.latitude == null || stop.longitude == null) continue;
      const metres = Math.hypot((stop.longitude - point.longitude) * radians * cos, (stop.latitude - point.latitude) * radians) * 6_371_000;
      if (metres > walkMetres) continue;
      const parent = stop.parentStationRef ? stops.get(stop.parentStationRef) : undefined;
      for (const ref of routeRefs) {
        const route = routes.get(ref), held = best.get(ref);
        if (!route || held && held.walkMetres <= metres) continue;
        best.set(ref, { ref, name: routeName(route), mode: route.mode, agencyRef: route.agencyRef, stopRef, stopName: sanitizeTransitText(parent?.name ?? stop.name, 200), walkMetres: Math.round(metres) });
      }
    }
    return best;
  };
  const from = near(origin), to = near(destination);
  const ranked = (hints: Iterable<z.infer<typeof routeHintSchema>>) => [...hints].sort((a, b) => a.walkMetres - b.walkMetres || a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref)).slice(0, ROUTE_HINT_LIMIT);
  return { direct: ranked([...from.values()].filter(hint => to.has(hint.ref))), origin: ranked(from.values()), destination: ranked(to.values()) };
}
/** The other stations in a station's complex (Times Sq-42 St is published as four), all in
 * the station's own feed: a departure board reads one feed's predictions. */
export function complexStations(data: TransitData, stationRef: string): string[] {
  const station = stopsByRef(data).get(stationRef), feed = parseTransitRef(stationRef)?.feed;
  if (station?.locationType !== 1) return [];
  const name = normalizeEntityName(station.name);
  const sameName = (data.indexes.find(index => index.feedId === feed)?.stops ?? []).filter(stop => stop.locationType === 1 && normalizeEntityName(stop.name) === name).map(stop => stop.ref as string);
  const complex = stationComplexes(data, sameName), place = complex.get(stationRef);
  return sameName.filter(ref => ref !== stationRef && complex.get(ref) === place).sort();
}
type ScheduleStopLike = { latitude: number | null; longitude: number | null };
export function knownEntity(data: TransitData, ref: string): Candidate {
  const parsed = validRef(ref, ['agency', 'route', 'stop', 'trip']);
  const base = formatEntityRef(parsed);
  const index = data.indexes.find(index => index.feedId === parsed.feed);
  const entity = index && (parsed.kind === 'trip' ? tripCandidate(index, parsed.id) : entityIndex(data, index).byRef.get(base));
  if (!entity) throw new TransitToolError('ENTITY_NOT_FOUND');
  return { ...entity, ref };
}
export async function detail(data: TransitData, ref: string) {
  await loadTripIdsFor(data, ref);
  const entity = knownEntity(data, ref), parsed = parseTransitRef(ref)!;
  const index = data.indexes.find(index => index.feedId === entity.feed)!;
  const stop = index.stops.find(stop => stop.ref === entity.ref);
  const route = index.routes.find(route => route.ref === entity.ref);
  const patterns: { id: string; directionId: number | null; stopRefs: string[] }[] = [];
  const calls: { stopRef: string; sequence: number; arrivalSeconds: number | null; departureSeconds: number | null; pickupType: number; dropOffType: number }[] = [];
  if (entity.kind === 'route' || entity.kind === 'trip') {
    // Decode one shard at a time: bounded per object, never a whole artifact at once.
    const timezone = Object.entries(data.manifest.agencyTimezones).find(([ref]) => parseTransitRef(ref)?.feed === entity.feed)?.[1];
    const today = timezone ? serviceDateAtInstant(Date.now(), timezone) : undefined;
    const day = 'serviceDate' in parsed ? parsed.serviceDate : today;
    const start = 'startTime' in parsed ? parseGtfsTime(parsed.startTime).totalSeconds : undefined;
    const descriptors = data.manifest.shards.filter(shard => shard.feedId === entity.feed && (!shard.timeRange || day === undefined || day >= shard.window.startDate && day <= shard.window.endDate) &&
      (!('serviceDate' in parsed) || parsed.serviceDate >= shard.window.startDate && parsed.serviceDate <= shard.window.endDate) &&
      (start === undefined || !shard.timeRange || start >= shard.timeRange.bandStart && start < shard.timeRange.bandEnd) &&
      // A route's patterns live only in its own agency's split shards.
      (!shard.agencyRefs || !route || shard.agencyRefs.includes(route.agencyRef)));
    let total = 0;
    for (const descriptor of descriptors) {
      total += descriptor.byteLength;
      if (descriptor.byteLength > 8 * 1024 * 1024 || total > 64 * 1024 * 1024) throw new Error('Detail budget');
      const bytes = await data.readObject(descriptor.key);
      if (bytes.length !== descriptor.byteLength || await sha256(bytes) !== descriptor.sha256) throw new Error('Detail integrity');
      const shard = decodeScheduleShard(bytes);
      if (shard.source.sha256 !== data.version.sourceVersions[entity.feed] || shard.feedId !== entity.feed || shard.coverageId !== entity.coverage) throw new Error('Detail identity');
      for (const pattern of shard.patterns.filter(pattern => pattern.routeRef === ref)) {
        if (!patterns.some(value => value.id === pattern.id)) patterns.push({ id: pattern.id, directionId: pattern.directionId, stopRefs: pattern.stopRefs });
      }
      const trip = shard.trips.find(trip => trip.providerId === entity.providerId && entity.kind === 'trip');
      // A dated frequency instance runs its template shifted to its own start.
      const first = trip?.stopTimes[0]?.departureSeconds;
      const shift = trip && start !== undefined && first != null && shard.frequencies.some(row => row.tripRef === trip.ref) ? start - first : 0;
      const at = (seconds: number | null) => seconds === null ? null : seconds + shift;
      if (trip && !calls.length) calls.push(...trip.stopTimes.map(call => ({ stopRef: call.stopRef, sequence: call.sequence,
        arrivalSeconds: at(call.arrivalSeconds), departureSeconds: at(call.departureSeconds), pickupType: call.pickupType, dropOffType: call.dropOffType })));
    }
  }
  return { ...entity, scheduleVersion: data.version.artifactVersion, resourceUri: `transit://entity/${ref}?version=${data.version.artifactVersion}`,
    coordinates: stop?.latitude != null && stop.longitude != null ? { latitude: stop.latitude, longitude: stop.longitude } : null,
    routeRefs: stop ? index.stopRoutes[stop.ref] ?? [] : [], agencyRef: route?.agencyRef ?? null, mode: route?.mode ?? null, patterns, calls,
    stepFree: stop ? stationAccess(index, stop, stopsByRef(data)) : null };
}
/** Source support narrowed to what this deployment can serve now: realtime kinds need
 * a bound coordinator, any required credential, and an ingested feed of that kind. */
export function effectiveCapabilities(context: MetroMcpContext, coverage: CoverageManifest, requireCredential = true): CoverageCapability {
  const sources = getRealtimeSources(coverage.id);
  const ingests = (kind: RealtimeFeedKind) => !!context.env.REGION_FEED_HUB && sources.some(source =>
    (!requireCredential || credential(source, context.env) !== null) && publishedKinds(source).has(kind));
  return { ...coverage.capabilities,
    // A withheld whole-feed search still plans through the network planner where it is on.
    planning: coverage.capabilities.planning && (!planningWithheld(coverage.id, context.env) || networkPlanning(coverage.id, context.env)),
    realtimeDepartures: coverage.capabilities.realtimeDepartures && ingests('trip_updates'),
    alerts: coverage.capabilities.alerts && ingests('service_alerts'),
    vehicles: coverage.capabilities.vehicles && ingests('vehicle_positions'),
    accessibility: coverage.capabilities.accessibility && ingests('equipment_outages') };
}
/** One coordinator owns each static feed's realtime; a coverage reads all of them. */
export type OwnedFeedRead<T> = FeedRead<T> & { feedId: string; reasons: VerificationReason[]; /** Every feed this source describes. */ feedIds?: readonly string[] };
/** A coverage's realtime across its feeds. `payload` holds the usable feeds' rows (null when
 * none is usable) and `reasons` every feed's reasons; `parts` keeps each feed's own read
 * for sources and feed-scoped matching. */
export type CoverageFeedRead<T> = OwnedFeedRead<T> & { parts: OwnedFeedRead<T>[] };
/** Complete payloads this isolate already holds, by coordinator and kind. The coordinator
 * confirms the tag on every read, so freshness metadata is never served from cache. */
const heldPayloads = new Map<string, { etag: string; payload: unknown[] }>();
/** A coordinator read never holds a tool past this: past it the tool answers from the
 * timetable, labelled so, rather than hang. Covers a cold coordinator's first poll. */
const HUB_READ_DEADLINE_MS = 30_000;
async function readOwnedFeed<T>(context: MetroMcpContext, data: TransitData, source: RealtimeSource, kind: RealtimeFeedKind, now: number, signal: AbortSignal, stopIds: string[]): Promise<OwnedFeedRead<T[]>> {
  const feedId = source.policy.feedId, feedIds = sourceFeedIds(source.policy);
  const missing = (): OwnedFeedRead<T[]> => ({ feedId, feedIds, freshness: 'unavailable', status: kind === 'trip_updates' ? 'scheduled_only' : 'unavailable', payload: null, warnings: [], reasons: ['REALTIME_UNAVAILABLE'] });
  // A source whose key is not configured never polls (NYC buses until MTA_BUS_API_KEY is set),
  // so it has no snapshot and reads as unavailable; an older snapshot ages by its own clock.
  if (!context.env.REGION_FEED_HUB) return missing();
  // Without a credential the coordinator publishes nothing, so reads degrade by freshness.
  const url = new URL(`https://region-feed-hub.internal/${kind}`);
  url.searchParams.set('now', String(now)); url.searchParams.set('artifact', data.version.artifactVersion);
  for (const stop of kind === 'trip_updates' ? stopIds.slice(0, 200) : []) url.searchParams.append('stop', stop);
  const heldKey = `${source.policy.namespace}\n${kind}`, held = kind === 'trip_updates' && stopIds.length ? undefined : heldPayloads.get(heldKey);
  if (held) url.searchParams.set('have', held.etag);
  url.searchParams.set('sent', String(Date.now()));
  signal.throwIfAborted();
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(HUB_READ_DEADLINE_MS)]);
    const response = await phase('hub', () => context.env.REGION_FEED_HUB!.get(context.env.REGION_FEED_HUB!.idFromName(source.policy.namespace)).fetch(url.href, { signal: deadline }));
    signal.throwIfAborted();
    if (!response.ok) return missing();
    const { notModified, queuedMs, servedMs, ...feed } = await response.json<FeedRead<T[]> & { notModified?: boolean; queuedMs?: number; servedMs?: number }>();
    count('hubQueuedMs', queuedMs ?? 0); count('hubServedMs', servedMs ?? 0);
    if (notModified && held && feed.etag === held.etag) feed.payload = held.payload as T[];
    else if (feed.etag && Array.isArray(feed.payload) && !(kind === 'trip_updates' && stopIds.length)) heldPayloads.set(heldKey, { etag: feed.etag, payload: feed.payload });
    const policy = data.coverage.thresholds;
    const { fresh: threshold, expired: expiry } = kindThresholds(policy, kind);
    const validStamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= now + CLOCK_TOLERANCE_SECONDS;
    const producerTimestampSeconds = validStamp(feed.producerTimestampSeconds) ? feed.producerTimestampSeconds : undefined;
    const receivedAtSeconds = validStamp(feed.receivedAtSeconds) ? feed.receivedAtSeconds : undefined;
    const freshness = classifyManifestFreshness(producerTimestampSeconds, judgedAt(now, producerTimestampSeconds), threshold, expiry);
    const mismatch = !!feed.version && (!sameStaticVersion(feed.version, data.version) || !data.version.sourceVersions[feedId]);
    if (mismatch || feed.warnings?.includes('SCHEDULE_REALTIME_MISMATCH')) console.warn(JSON.stringify({ event: 'realtime_version_mismatch', coverage: data.coverage.id, source: source.policy.namespace, kind,
      worker: data.version.artifactVersion.slice(0, 12), snapshot: feed.version?.artifactVersion.slice(0, 12) ?? null, byWarning: !mismatch,
      warnings: feed.warnings?.slice(0, 8), degraded: feed.degraded ?? null, received: feed.receivedAtSeconds ?? null, produced: feed.producerTimestampSeconds ?? null, rows: Array.isArray(feed.payload) ? feed.payload.length : null }));
    const reasons: VerificationReason[] = mismatch || feed.warnings?.includes('SCHEDULE_REALTIME_MISMATCH') ? ['SCHEDULE_REALTIME_MISMATCH'] :
      feed.degraded || !feed.version || freshness === 'expired' || freshness === 'unavailable' || receivedAtSeconds === undefined || receivedAtSeconds < (producerTimestampSeconds ?? Infinity) || !Array.isArray(feed.payload) ? ['REALTIME_UNAVAILABLE'] :
      freshness === 'stale' ? ['REALTIME_STALE'] : [];
    const usable = reasons.length === 0 || (kind === 'service_alerts' || kind === 'equipment_outages') && reasons[0] === 'REALTIME_STALE';
    return { ...feed, feedId, feedIds, reasons, warnings: [], producerTimestampSeconds, receivedAtSeconds, freshness,
      status: usable ? 'realtime' : kind === 'trip_updates' ? 'scheduled_only' : 'unavailable', payload: usable ? feed.payload : null };
  } catch (error) { signal.throwIfAborted(); if (error instanceof Error && error.name === 'AbortError') throw error; return missing(); }
}
const FRESHNESS_ORDER = ['fresh', 'stale', 'expired', 'unavailable'];
/** Reads the coverage's feeds (or only `feedIds`) in parallel and combines them; a coverage
 * with one feed reads exactly as before. */
export async function readFeed<T>(context: MetroMcpContext, data: TransitData, kind: RealtimeFeedKind, now: number, signal: AbortSignal, stopIds: string[] = [], feedIds?: readonly string[]): Promise<CoverageFeedRead<T[]>> {
  const capability = kind === 'trip_updates' ? 'realtimeDepartures' : kind === 'vehicle_positions' ? 'vehicles' : kind === 'equipment_outages' ? 'accessibility' : 'alerts';
  // A feed's realtime counts only once its schedule is part of the published artifact.
  const sources = effectiveCapabilities(context, data.coverage, false)[capability]
    ? getRealtimeSources(data.coverage.id).filter(source => (!feedIds || sourceFeedIds(source.policy).some(feed => feedIds.includes(feed))) && publishedKinds(source).has(kind) &&
      sourceFeedIds(source.policy).some(feed => data.version.sourceVersions[feed] !== undefined)) : [];
  const parts = await Promise.all(sources.map(source => readOwnedFeed<T>(context, data, source, kind, now, signal, stopIds)));
  const feedId = feedIds?.length === 1 ? feedIds[0]! : sources[0]?.policy.feedId ?? getRealtimeSources(data.coverage.id)[0]?.policy.feedId ?? data.manifest.sources[0]?.feedId ?? '';
  if (!parts.length) return { feedId, freshness: 'unavailable', status: kind === 'trip_updates' ? 'scheduled_only' : 'unavailable', payload: null, warnings: [], reasons: ['REALTIME_UNAVAILABLE'], parts: [] };
  if (parts.length === 1) return { ...parts[0]!, parts };
  const usable = parts.filter(part => part.payload !== null);
  const oldest = (key: 'producerTimestampSeconds' | 'receivedAtSeconds') => usable.length && usable.every(part => part[key] !== undefined) ? Math.min(...usable.map(part => part[key]!)) : undefined;
  return { feedId, parts, version: (usable[0] ?? parts[0]!).version, degraded: usable.some(part => part.degraded),
    // The combined snapshot is as old as its oldest usable feed.
    producerTimestampSeconds: oldest('producerTimestampSeconds'), receivedAtSeconds: oldest('receivedAtSeconds'),
    freshness: usable.length ? usable.map(part => part.freshness).sort((a, b) => FRESHNESS_ORDER.indexOf(a) - FRESHNESS_ORDER.indexOf(b)).at(-1)! : 'unavailable',
    status: usable.length ? 'realtime' : parts[0]!.status, payload: usable.length ? usable.flatMap(part => part.payload!) : null, warnings: [],
    reasons: [...new Set(parts.flatMap(part => part.reasons))] };
}
/** Platforms a step-free journey may use now, or why none can be claimed: the coverage
 * must publish station accessibility and a current (not stale) equipment report. */
export async function stepFreeAccess(context: MetroMcpContext, data: TransitData, now: number, signal: AbortSignal):
  Promise<{ usable: Set<string> | null; outages: EquipmentOutage[]; reasons: VerificationReason[]; sources: SourceStatus[] }> {
  if (!effectiveCapabilities(context, data.coverage, false).accessibility) return { usable: null, outages: [], reasons: ['ACCESSIBILITY_UNAVAILABLE'], sources: [] };
  const feed = await readFeed<EquipmentOutage>(context, data, 'equipment_outages', now, signal);
  const sources = realtimeSource(data, feed, 'equipment_outages', now);
  if (feed.status !== 'realtime' || feed.freshness !== 'fresh' || !feed.payload) return { usable: null, outages: feed.payload ?? [], reasons: ['ACCESSIBILITY_UNAVAILABLE', ...feed.reasons], sources };
  const usable = new Set<string>();
  for (const index of data.indexes) for (const ref of stepFreeStops(index, feed.payload, now)) usable.add(ref);
  return { usable, outages: feed.payload, reasons: [], sources };
}
/** Train numbers are observations, not schedule entities. Resolve one only from a fresh
 * vehicle feed, to the dated trip instance that train is running; never guess. */
export async function trainCandidates(context: MetroMcpContext, data: TransitData, query: string, signal: AbortSignal): Promise<{ candidates: Candidate[]; sources: SourceStatus[] }> {
  // A DC train number (`644`) or an NYCT train ID (`1A 1023 207/FAR`), compared case- and spacing-insensitively.
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toUpperCase();
  const number = normalize(query.replace(/^\s*train\s+/i, ''));
  // Every train number has a digit; a station name without one never waits on vehicle feeds.
  if (!/^[A-Z0-9 +/.-]{1,32}$/.test(number) || !/\d/.test(number) || !effectiveCapabilities(context, data.coverage, false).vehicles) return { candidates: [], sources: [] };
  const now = Math.floor(Date.now() / 1000);
  // Trains only: bus feeds (kept out of whole-feed planning) hold thousands of vehicles and no train numbers.
  const trainFeeds = data.coverage.feeds.filter(feed => !('planning' in feed && feed.planning === false)).map(feed => feed.id);
  const feed = await readFeed<NormalizedVehicle>(context, data, 'vehicle_positions', now, signal, [], trainFeeds);
  const maxAge = data.coverage.thresholds.vehiclePositions.realtimeSeconds;
  const candidates = new Map<string, Candidate>();
  for (const vehicle of feed.status === 'realtime' ? feed.payload ?? [] : []) {
    const age = vehicle.timestampSeconds === undefined ? Infinity : judgedAt(now, vehicle.timestampSeconds) - vehicle.timestampSeconds;
    if (!vehicle.tripInstanceRef || age < 0 || age > maxAge || ![vehicle.vehicleId, vehicle.label, vehicle.trainId].some(id => id !== undefined && normalize(id) === number)) continue;
    const instance = parseTransitRef(vehicle.tripInstanceRef);
    if (!instance || instance.kind !== 'trip') continue;
    candidates.set(vehicle.tripInstanceRef, { ref: vehicle.tripInstanceRef, kind: 'trip', name: sanitizeTransitText(`Train ${vehicle.trainId ?? vehicle.vehicleId ?? vehicle.label}`),
      coverage: instance.coverage, feed: instance.feed, providerId: instance.id });
  }
  return { candidates: [...candidates.values()].sort((a, b) => a.ref.localeCompare(b.ref)), sources: candidates.size ? realtimeSource(data, feed, 'vehicle_positions', now) : [] };
}
/** Rows the schedule planner and validator may use: calls of canonical trip instances. */
export function scheduledRealtimeRows<T extends { scheduleMatch?: string }>(rows: T[] | null): T[] | null {
  return rows && rows.filter(row => row.scheduleMatch === undefined || row.scheduleMatch === 'matched');
}
export function realtimeSource(data: TransitData, feed: OwnedFeedRead<unknown> & { parts?: OwnedFeedRead<unknown>[] }, kind: SourceStatus['kind'], now: number): SourceStatus[] {
  if (feed.parts && feed.parts.length > 1) return feed.parts.flatMap(part => realtimeSource(data, part, kind, now));
  const scheduleVersion = feed.version?.sourceVersions[feed.feedId];
  if (!scheduleVersion || feed.receivedAtSeconds === undefined) return [];
  return [{ feedId: feed.feedId, kind, producerTimestamp: feed.producerTimestampSeconds == null ? null : new Date(feed.producerTimestampSeconds * 1000).toISOString(),
    ingestedAt: new Date(feed.receivedAtSeconds * 1000).toISOString(), ageSeconds: feed.producerTimestampSeconds == null ? null : Math.max(0, now - feed.producerTimestampSeconds), scheduleVersion }];
}
export function inferCoverage(endpoint: z.infer<typeof endpointSchema>): string | undefined {
  if ('ref' in endpoint) return validRef(endpoint.ref, ['stop']).coverage;
  if ('latitude' in endpoint) {
    const matches = getCoverages().filter(coverage => {
      const bounds = coverage.bounds;
      return bounds && endpoint.longitude >= bounds[0] && endpoint.latitude >= bounds[1] && endpoint.longitude <= bounds[2] && endpoint.latitude <= bounds[3];
    });
    // Overlapping coverage bounds cannot establish identity by registry order.
    if (matches.length === 1) return matches[0]!.id;
  }
  return undefined;
}
export { judgedAt };
export const asTransitRef = (ref: string) => ref as TransitRef;
/** Rider-facing times read in the agency's own clock, with its offset ("18:32-04:00"), so a
 * model never quotes UTC as local time. Provenance (asOf, ingestedAt) stays UTC. */
export function localTime<T extends string | null>(instant: T, timezone: string | undefined): T {
  return (instant === null || !timezone ? instant : formatInstant(Date.parse(instant), timezone)) as T;
}
/** The coverage's clock when no single agency applies (its first agency's zone). */
export const coverageTimezone = (data: TransitData) => Object.values(data.manifest.agencyTimezones)[0];
