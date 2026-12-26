import { declaresTasksExtension } from '@modelcontextprotocol/server/ext/tasks';
import type { PlanTasks } from '../../public-extensions';
import { TRANSIT_BOARD_TOOL_META } from '../../apps';
import { boardings, leaveBy } from '../../../transit/planner/boarding';
import type { Itinerary } from '../../../transit/planner/types';
import { issueRef } from './recheck-ref';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { sanitizeTransitText } from '../../../transit/gtfs/realtime/freshness';
import { z } from 'zod';
import { traced } from '../../../transit/trace';
import type { MetroMcpContext } from '../../context';
import { readOnlyLive } from '../../shared';
import { getCoverage, networkPlanning, planningFeedIds, planningWithheld } from '../../../transit/core/coverage';
import { parseTransitRef } from '../../../transit/core/refs';
import { planNetworkJourney } from '../../../transit/planner/network-plan';
import { planJourney } from '../../../transit/planner/plan';
import type { JourneyEndpoint } from '../../../transit/planner/types';
import type { TransitRef } from '../../../transit/core/refs';
import type { SourceStatus, VerificationReason } from '../../../transit/core/results';
import type { NormalizedStopUpdate } from '../../../transit/gtfs/realtime/decode';
import { DecodedShardCache, selectScheduleWindow } from '../../../transit/planner/schedule-index';
import { complete, MAX_DISCOVERY_CANDIDATES, closestStops, residentShards, TransitToolError, asTransitRef, boundedText, routeHints, routeHintsSchema, routeName, effectiveCapabilities, journeyAgencies, validRef, checkState, coordinatesSchema, coverageSchema, endpointSchema, guarded, inferCoverage, instantSchema, knownEntity, loadData, metadata, scheduleNotes, readFeed, realtimeSource, resultShape, stopPlaces, refPlace, placeLabel, scheduledRealtimeRows, sourceSchema, stepFreeAccess, unavailable, localTime, coverageTimezone, describeCandidate, type TransitData } from './shared';

const journeyEndpoint = z.union([z.string(), coordinatesSchema]);
const transitLeg = z.strictObject({ kind: z.literal('transit'), from: z.string(), to: z.string(), tripRef: z.string(), tripInstanceRef: z.string(), serviceDate: z.string(), instanceStartSeconds: z.number(),
  routeRef: z.string(), directionId: z.number().int().nullable(), headsign: z.string(), boardSequence: z.number().int(), alightSequence: z.number().int(), scheduleVersion: z.string(),
  scheduledDepartureTime: instantSchema, scheduledArrivalTime: instantSchema, departureTime: instantSchema, arrivalTime: instantSchema, status: z.enum(['realtime', 'scheduled_only']),
  realtimeTimestampSeconds: z.number().optional(), continuation: z.boolean(), mode: z.string(), agencyRef: z.string(), intermediateStopCount: z.number().int().nonnegative(),
  minimumTransferSeconds: z.number().int().nonnegative().optional(), transferRequired: z.boolean(), sources: z.array(sourceSchema), validatorOutcome: z.literal('valid') });
const walkLeg = z.strictObject({ kind: z.literal('walk'), from: journeyEndpoint, to: journeyEndpoint, departureTime: instantSchema, arrivalTime: instantSchema, distanceMetres: z.number(),
  verification: z.enum(['pathway', 'unverified']), estimated: z.boolean(), pathwayId: z.string().optional(), validatorOutcome: z.literal('valid') });
/** The rider's view of an itinerary: consecutive walks (station walkways, street) merged, every
 * stop and line named. `legs` stay exact for rechecking with get_service_status. */
const stepSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('walk'), fromName: z.string().nullable(), toName: z.string().nullable(), departureTime: instantSchema, arrivalTime: instantSchema,
    distanceMetres: z.number().nonnegative(), minutes: z.number().int().nonnegative(), throughStation: z.boolean().describe('Includes walkways inside a station (published pathways).') }),
  z.strictObject({ kind: z.literal('ride'), routeName: z.string(), headsign: z.string(), mode: z.string(), fromName: z.string(), toName: z.string(), departureTime: instantSchema, arrivalTime: instantSchema,
    status: z.enum(['realtime', 'scheduled_only']), intermediateStopCount: z.number().int().nonnegative(), tripInstanceRef: z.string() }),
]).describe('fromName/toName null means the caller\'s own map point.');
const buffer = z.number().int().min(0).max(1800);
const boardingSchema = z.strictObject({ legIndex: z.number().int(), marginSeconds: z.number().int(), walkVerified: z.boolean(),
  sharedWith: z.array(z.number().int()).describe('Other options using this same dated ride, numbered from 1.'), boardBy: instantSchema });
const accessSchema = z.enum(['no_preference', 'step_free']);
export const itinerarySchema = z.strictObject({
  boardings: z.array(boardingSchema).optional(), leaveBy: instantSchema.optional(),
  routes: z.array(boundedText).min(1).max(4).optional(), accessibility: accessSchema.optional(),
  boardingBufferSeconds: buffer.optional(), arriveBy: instantSchema.optional(), requestedWindowSeconds: z.number().int().min(1).max(604800).optional(),
  requestedOrigin: journeyEndpoint.optional(), requestedDestination: journeyEndpoint.optional(),
  accessEvidence: z.enum(['platforms_only', 'unverified_walk']).optional(),
  coverageId: z.string(), artifactVersion: z.string(), origin: journeyEndpoint, destination: journeyEndpoint, departAt: instantSchema, windowSeconds: z.number().int(),
  maxWalkMetres: z.number(), maxTransfers: z.number().int(), departureTime: instantSchema, arrivalTime: instantSchema, walkingMetres: z.number(), transfers: z.number().int(),
  status: z.enum(['realtime', 'scheduled_only']), legs: z.array(z.union([transitLeg, walkLeg])), steps: z.array(stepSchema).optional(),
  reading: z.strictObject({ origin: z.string().nullable(), destination: z.string().nullable() }).optional()
    .describe('When a name means several places: the place this trip is from and to (null: as given).') });
export type Planned = z.infer<typeof itinerarySchema>;
const compactSchema = itinerarySchema.pick({ departureTime: true, arrivalTime: true, walkingMetres: true, transfers: true, status: true,
  steps: true, boardings: true, leaveBy: true, accessibility: true, accessEvidence: true, arriveBy: true, reading: true }).extend({ recheckRef: z.string() });
const outcomeSchema = z.enum(['options_found', 'choose_place', 'no_match', 'data_unavailable', 'refine_search', 'access_unverified']);
const actionSchema = z.enum(['choose_place', 'retry_with_routes', 'stop', 'verify_access', 'recheck_before_boarding']);
export const planOutput = z.strictObject({ ...resultShape, outcome: outcomeSchema, nextAction: actionSchema,
  ranking: z.enum(['latest_found_in_window', 'earliest_arrival_then_margin']).optional(),
  search: z.strictObject({ from: instantSchema, until: instantSchema }).optional(),
  itineraries: z.array(itinerarySchema).max(3), options: z.array(compactSchema).max(3).optional(), routeHints: routeHintsSchema.optional(), notice: z.string().optional() });
type Plan = z.infer<typeof planOutput>;

/** What a journey endpoint stands for: where to plan from, the rest of its place, and how a rider names it. */
type Reading = { endpoint: JourneyEndpoint; stops: TransitRef[]; label?: string };
/** Readings of an ambiguous journey planned, at most: each is a full search. */
const MAX_READINGS = 3;

export const planInput = z.strictObject({ origin: endpointSchema, destination: endpointSchema, coverage: coverageSchema.optional(), departAt: instantSchema.optional(),
  arriveBy: instantSchema.optional().describe('Arrival deadline with offset instead of departAt. Searches the preceding window from no earlier than now.'),
  boardingBufferSeconds: buffer.default(0).describe('Extra seconds needed before each boarding, after walking and transfer minimums.'),
  detail: z.enum(['full', 'compact']).default('full').describe('compact returns options with steps and a private recheckRef instead of full itineraries.'),
  windowSeconds: z.number().int().min(1).max(604800).default(7200), maxWalkMetres: z.number().min(0).default(800).describe('Total walking budget, capped at 800 metres.'), maxTransfers: z.number().int().min(0).max(4).default(3),
  accessibility: accessSchema.default('no_preference').describe('step_free checks platforms and equipment. Estimated walks remain unverified.'),
  routes: z.array(boundedText).min(1).max(4).optional().describe('Restrict to route refs from routeHints or find_transit.') });

export function registerPlanTool(server: McpServer, context: MetroMcpContext, tasks?: PlanTasks): void {
  server.registerTool('plan_trip', {
    title: 'Plan a transit journey',
    description: 'Plan A to B with place names or refs. Use arriveBy for deadlines, step_free to avoid stairs. Compare up to three validated options, boarding margins and shared rides. Resolve ambiguous readings with the rider. Only on retry_with_routes use routeHints to retry with routes once. Never build a journey from departures. Recheck with get_service_status.',
    annotations: readOnlyLive('Plan a transit journey'),
    _meta: TRANSIT_BOARD_TOOL_META,
    inputSchema: planInput,
    outputSchema: planOutput,
  }, async (input, handler) => {
    checkState(handler);
    if (tasks && declaresTasksExtension(handler)) {
      handler.mcpReq.signal.throwIfAborted();
      return tasks.create(handler, { context: input });
    }
    return runPlan(context, input, handler);
  });
}

type PlanInvocation = { mcpReq: Pick<ServerContext['mcpReq'], 'signal'> };

export function runPlan(context: MetroMcpContext, input: z.infer<typeof planInput>, handler: PlanInvocation) {
  return guarded(handler, () => traced('plan_trip', async () => {
    return complete(await planForRider(context, input, handler));
  }), () => complete<Plan>({ ...unavailable(input.coverage), itineraries: [], outcome: 'data_unavailable', nextAction: 'stop' }));
}

export async function planForRider(context: MetroMcpContext, input: z.infer<typeof planInput>, handler: PlanInvocation, allowGuided = true): Promise<Plan> {
  if (input.arriveBy && input.departAt) throw new TransitToolError('INVALID_ARGUMENTS', [], 'Give arriveBy or departAt, never both.');
  const now = new Date().toISOString();
  const deadline = input.arriveBy ? Date.parse(input.arriveBy) : undefined;
  const from = deadline ? Math.max(Date.parse(now), deadline - input.windowSeconds * 1000) : Date.parse(input.departAt ?? now);
  if (input.arriveBy && (!deadline || deadline <= from)) throw new TransitToolError('TIME_OUTSIDE_WINDOW', [], 'The arrival deadline must be in the future.');
  const args = { ...input, maxWalkMetres: Math.min(800, input.maxWalkMetres), departAt: input.departAt ?? new Date(from).toISOString(),
    windowSeconds: deadline ? Math.ceil((deadline - from) / 1000) : input.windowSeconds };
  const search = { from: args.departAt, until: args.arriveBy ?? new Date(from + args.windowSeconds * 1000).toISOString() };
  const format = async (result: Omit<Plan, 'nextAction' | 'outcome'>): Promise<Plan> => {
    const { reasons, routeHints: hints, ...rest } = result;
    const unavailable = reasons.some(r => ['SCHEDULE_EXPIRED', 'SCHEDULE_REALTIME_MISMATCH', 'COVERAGE_UNAVAILABLE'].includes(r));
    const access = reasons.some(r => ['ACCESSIBILITY_UNAVAILABLE', 'ENDPOINT_NOT_STEP_FREE'].includes(r));
    const choices = hints && (hints.direct.length || hints.origin.length && hints.destination.length);
    const retry = !unavailable && !access && !args.routes && choices && (reasons.includes('SCOPE_LIMIT_EXCEEDED') || reasons.includes('PLANNING_UNAVAILABLE'));
    const found = result.itineraries.length > 0;
    const ambiguous = !!result.notice;
    const incomplete = unavailable || reasons.some(r => ['PLANNING_UNAVAILABLE', 'VALIDATOR_REJECTED', 'SCOPE_LIMIT_EXCEEDED'].includes(r))
      || reasons.includes('REALTIME_UNAVAILABLE') && !hints;
    const outcome = ambiguous ? 'choose_place' : found ? 'options_found' : access ? 'access_unverified'
      : retry ? 'refine_search' : incomplete ? 'data_unavailable' : 'no_match';
    const verifyAccess = args.accessibility === 'step_free' && result.itineraries.some(option => option.accessEvidence === 'unverified_walk');
    const nextAction = ambiguous ? 'choose_place' : verifyAccess || access ? 'verify_access' : found ? 'recheck_before_boarding' : retry ? 'retry_with_routes' : 'stop';
    const response: Plan = { ...rest, reasons, outcome, nextAction, search, ...(hints && !unavailable && !access && !ambiguous && !found ? { routeHints: hints } : {}) };
    if (!found) return response;
    response.ranking = args.arriveBy ? 'latest_found_in_window' : 'earliest_arrival_then_margin';
    const options = response.itineraries as Itinerary[];
    const margin = (item: Itinerary) => Math.min(...boardings(item, []).map(b => b.marginSeconds));
    if (!args.arriveBy && !ambiguous) options.sort((a,b) => Date.parse(a.arrivalTime) - Date.parse(b.arrivalTime) || margin(b) - margin(a));
    for (const [i, option] of options.entries()) {
      const trip = response.itineraries[i]!;
      const zone = getCoverage(option.coverageId)?.timezone;
      trip.boardings = boardings(option, options).map(row => ({ ...row, boardBy: localTime(row.boardBy, zone) }));
      trip.leaveBy = localTime(new Date(leaveBy(option)).toISOString(), zone);
    }
    if (args.detail === 'compact') {
      const refs = await Promise.all(response.itineraries.map(trip => issueRef(trip, context.env.MCP_REQUEST_STATE_KEY)));
      if (refs.every(Boolean)) {
        response.options = response.itineraries.map(({ departureTime, arrivalTime, walkingMetres, transfers, status, steps, boardings, leaveBy, accessibility, accessEvidence, arriveBy, reading }, i) =>
          ({ departureTime, arrivalTime, walkingMetres, transfers, status, steps, boardings, leaveBy, accessibility, accessEvidence, arriveBy, reading, recheckRef: refs[i]! }));
        response.itineraries = [];
      }
    }
    return response;
  };
  const originCoverage = inferCoverage(args.origin), destinationCoverage = inferCoverage(args.destination);
  const coverageId = originCoverage ?? destinationCoverage ?? getCoverage(args.coverage ?? '')?.id ?? args.coverage;
  const noData = () => format({ ...unavailable(coverageId), itineraries: [] });
  if (!coverageId || originCoverage && destinationCoverage && originCoverage !== destinationCoverage) return noData();
  const data = await loadData(context, coverageId, handler.mcpReq.signal);
  if (!data) return noData();
  const planningData: TransitData = data, planningCoverage: string = coverageId;
  // Proposed routes keep the search to a few lines, so it runs even where an open
  // search is withheld (SF Bay) and on feeds too large to search whole (buses).
  const viaRoutes = args.routes?.map(ref => {
    const parsed = validRef(ref, ['route']);
    if (parsed.coverage !== coverageId) throw new TransitToolError('INVALID_TRANSIT_REF');
    knownEntity(data, ref);
    return asTransitRef(ref);
  });
  // What an endpoint stands for: a point, a stop with its complex, or each place a name means.
  const readings = (endpoint: 'origin' | 'destination'): Reading[] | null => {
    const value = args[endpoint];
    if ('latitude' in value) return [{ endpoint: value, stops: [] }];
    if ('ref' in value) { knownEntity(data, value.ref); return [{ endpoint: asTransitRef(value.ref), stops: refPlace(data, value.ref).slice(1) }]; }
    const places = stopPlaces(data, value.query);
    if (!places.length) throw new TransitToolError('ENTITY_NOT_FOUND', closestStops(data, value.query));
    if (places.length > MAX_DISCOVERY_CANDIDATES) return null;
    return places.map(place => ({ endpoint: asTransitRef(place.candidate.ref), stops: place.members.filter(ref => ref !== place.candidate.ref), label: placeLabel(place.candidate) }));
  };
  const origins = readings('origin'), destinations = readings('destination');
  if (!origins || !destinations) return format({ ...unavailable(coverageId, data, ['SCOPE_LIMIT_EXCEEDED']), itineraries: [], notice: 'Narrow the origin or destination to a specific station.' });
  // A name meaning different places is planned from each (the likeliest few), every trip
  // labelled, so the model picks by the conversation or asks the rider. One at a time:
  // each search holds its own working set.
  const pairs = origins.flatMap((origin, i) => destinations.map((destination, j) => ({ origin, destination, rank: i + j }))).sort((a, b) => a.rank - b.rank).slice(0, MAX_READINGS);
  if (pairs.length === 1) {
    const single = await format(await planPair(pairs[0]!.origin, pairs[0]!.destination));
    if (allowGuided && single.nextAction === 'retry_with_routes' && single.routeHints?.direct.length === 1 && single.reasons.includes('SCOPE_LIMIT_EXCEEDED')) {
      return planForRider(context, { ...input, routes: [single.routeHints.direct[0]!.ref] }, handler);
    }
    return single;
  }
  const planned: Awaited<ReturnType<typeof planPair>>[] = [];
  for (const { origin, destination } of pairs) planned.push(await planPair(origin, destination));
  const found = planned.filter(result => result.itineraries.length);
  const named = (list: Reading[], endpoint: 'origin' | 'destination') => list.length > 1 ? `"${sanitizeTransitText((args[endpoint] as { query: string }).query, 80)}" is ${list.length} different places (${list.slice(0, 5).map(reading => reading.label).join('; ')}${list.length > 5 ? '; …' : ''})` : null;
  const notice = `${[named(origins, 'origin'), named(destinations, 'destination')].filter(Boolean).join(' and ')}. ${found.length ? 'The best trip for each reading follows, labelled in reading; use the one the conversation points to, or ask the rider which they mean.' : 'No reading has a trip: ask the rider which they mean.'}`;
  const sources = [...new Map(planned.flatMap(result => result.sources).map(source => [JSON.stringify(source), source])).values()];
  return format({ ...(found[0] ?? planned[0]!), sources, status: found.some(result => result.status === 'realtime') ? 'realtime' as const : found.length ? 'scheduled_only' as const : 'unavailable' as const,
    reasons: [...new Set(planned.flatMap(result => result.reasons))], itineraries: found.map(result => result.itineraries[0]!), notice });

  async function planPair(origin: Reading, destination: Reading) {
    const result = await searchPair(origin, destination);
    if (!planningData.manifest.calendarSupplement) return result;
    // The network planner can return early with only route hints when a day
    // is missing. Apply the same source and holiday rules to both paths.
    const routes = new Set<string>(result.itineraries.flatMap(option =>
      option.legs.flatMap(leg => leg.kind === 'transit' ? [leg.routeRef] : [])));
    if (!result.itineraries.length && 'routeHints' in result) {
      for (const route of result.routeHints?.direct ?? []) {
        if (!args.routes || args.routes.includes(route.ref)) routes.add(route.ref);
      }
    }
    const notes = scheduleNotes(planningData, args.departAt, args.windowSeconds, routes);
    result.attribution.push(...notes.attribution);
    if (notes.unconfirmed && !result.itineraries.length && !result.reasons.includes('COVERAGE_UNAVAILABLE')) {
      result.reasons.push('COVERAGE_UNAVAILABLE');
    }
    return result;
  }

  async function searchPair(origin: Reading, destination: Reading) {
    const data = planningData, coverageId = planningCoverage;
    const resolved = { origin: origin.endpoint, destination: destination.endpoint };
    const label = (reading: Reading) => reading.label ?? (typeof reading.endpoint === 'string' ? null : 'your point');
    // Labelled only when a name has several readings: the trip says which it is.
    const reading = pairs.length > 1 ? { origin: label(origin), destination: label(destination) } : undefined;
    // Without an itinerary, say which lines could carry the journey so the model can propose them.
    const walkMetres = Math.min(800, args.maxWalkMetres ?? 800);
    const hinted = (reasons: VerificationReason[]) => ({ ...unavailable(coverageId, data, reasons), itineraries: [] as Planned[], routeHints: routeHints(data, resolved.origin!, resolved.destination!, walkMetres) });
    if (!viaRoutes && !effectiveCapabilities(context, data.coverage, false).planning) {
      const { window } = selectScheduleWindow({ manifest: data.manifest, instant: args.departAt, windowSeconds: args.windowSeconds });
      return hinted(window.status === 'unavailable' ? window.reasons : ['PLANNING_UNAVAILABLE']);
    }
    // The network planner searches every feed, buses included; the whole-feed router, only
    // what fits an isolate, and not at all where it is withheld (SF Bay).
    const network = !viaRoutes && networkPlanning(coverageId, context.env), wholeFeed = !planningWithheld(coverageId, context.env);
    // Only the published feeds a journey can ride: a bus feed's state says nothing about a rail plan.
    const planning = (viaRoutes ? [...new Set(viaRoutes.map(ref => parseTransitRef(ref)!.feed))] : planningFeedIds(data.coverage)).filter(feedId => data.version.sourceVersions[feedId] !== undefined);
    // Named lines need only their own stops' predictions, not a whole region's feed. A hub
    // filters at most 200 stops; beyond that read everything rather than drop rows.
    const routeStops = viaRoutes && new Set(data.indexes.flatMap(index => Object.entries(index.stopRoutes).filter(([, refs]) => refs.some(ref => viaRoutes.includes(ref))).map(([ref]) => ref)));
    const routeStopIds = routeStops && [...new Set(data.indexes.flatMap(index => index.stops).filter(stop => routeStops.has(stop.ref)).map(stop => stop.providerId))];
    // Read lazily: the network planner reads only its proposals' stops, and a whole region's
    // predictions (all of 511 SF Bay) cost seconds to move and parse.
    let wholeRead: ReturnType<typeof readFeed<NormalizedStopUpdate>> | undefined;
    const readPlanning = () => wholeRead ??= readFeed<NormalizedStopUpdate>(context, data, 'trip_updates', Date.parse(now) / 1000, handler.mcpReq.signal,
      routeStopIds && routeStopIds.length <= 200 ? routeStopIds : [], planning);
    type PlanningRead = Awaited<ReturnType<typeof readPlanning>>;
    const duplicated = (read: PlanningRead) => read.payload?.some(update => ['DUPLICATED', 'REPLACEMENT'].includes(update.scheduleRelationship ?? ''));
    // Step-free: board, alight and change only where access is step-free now. Without a
    // current equipment report, or with an endpoint cut off, refuse rather than guess.
    let stepFree: { usableStopRefs: ReadonlySet<TransitRef> } | undefined, accessSources: SourceStatus[] = [];
    if (args.accessibility === 'step_free') {
      const access = await stepFreeAccess(context, data, Date.parse(now) / 1000, handler.mcpReq.signal);
      accessSources = access.sources;
      const refuse = (reasons: VerificationReason[]) => ({ ...unavailable(coverageId, data, reasons), sources: [...metadata(coverageId, data).sources, ...accessSources], itineraries: [] as Planned[] });
      if (!access.usable) return refuse(access.reasons);
      const stops = data.indexes.flatMap(index => index.stops);
      for (const endpoint of [resolved.origin!, resolved.destination!]) {
        if (typeof endpoint === 'string' && !stops.some(stop => (stop.ref === endpoint || stop.parentStationRef === endpoint) && access.usable!.has(stop.ref))) return refuse(['ENDPOINT_NOT_STEP_FREE']);
      }
      stepFree = { usableStopRefs: access.usable as ReadonlySet<TransitRef> };
    }
    const refuseDuplicated = (read: PlanningRead) => ({ ...unavailable(coverageId, data, ['REALTIME_UNAVAILABLE']), sources: [...metadata(coverageId, data).sources, ...realtimeSource(data, read, 'trip_updates', Date.parse(now) / 1000)], itineraries: [] as Planned[] });
    // A stop the search cannot board or alight at (a Metrobus stop in an open search, or a stop
    // none of the named lines serve) is planned from its location: the journey walks from or to it.
    const allStops = data.indexes.flatMap(index => index.stops);
    // Remember what the rider asked for: an endpoint planned from its location keeps its name.
    const askedName = (endpoint: JourneyEndpoint | undefined) => {
      if (typeof endpoint !== 'string') return null;
      const stop = allStops.find(item => item.ref === endpoint), parent = stop?.parentStationRef ? allStops.find(item => item.ref === stop.parentStationRef) : undefined;
      return stop ? sanitizeTransitText(parent?.name ?? stop.name, 200) : null;
    };
    const asked = { origin: askedName(resolved.origin), destination: askedName(resolved.destination) };
    // The network planner rides every feed, so it plans between the stops as asked.
    const requested = { ...resolved };
    const servedByRoutes = (ref: string) => [ref, ...allStops.filter(stop => stop.parentStationRef === ref).map(stop => stop.ref)].some(stop => routeStops!.has(stop));
    for (const endpoint of ['origin', 'destination'] as const) {
      const value = resolved[endpoint], parsed = typeof value === 'string' ? parseTransitRef(value) : null;
      if (!parsed || planning.includes(parsed.feed) && (!routeStops || servedByRoutes(value as string))) continue;
      const stop = data.indexes.find(index => index.feedId === parsed.feed)?.stops.find(item => item.ref === value);
      if (stop?.latitude != null && stop.longitude != null) resolved[endpoint] = { latitude: stop.latitude, longitude: stop.longitude };
    }
    // One decode per shard: the planner fills this, and leg details read trips from it.
    const decoded = new DecodedShardCache(Number.MAX_SAFE_INTEGER);
    // Journeys come only from schedule data; observed-only rows cannot form legs.
    const plannerRealtime = (read: PlanningRead) => read.payload !== null && read.version && read.receivedAtSeconds !== undefined
      ? { ...read, payload: scheduledRealtimeRows(read.payload), version: read.version, receivedAtSeconds: read.receivedAtSeconds } : undefined;
    const realtimeReads: PlanningRead[] = [];
    let result: Awaited<ReturnType<typeof planJourney>> | null = null;
    let networkReasons: VerificationReason[] = ['PLANNING_UNAVAILABLE'];
    const constraints = { arriveBy: args.arriveBy, boardingBufferSeconds: args.boardingBufferSeconds };
    if (network) {
      try {
        result = await planNetworkJourney({ ...constraints, onUnavailable: reasons => { networkReasons = reasons; }, manifest: data.manifest, indexes: data.indexes, readShard: data.readObject, decoded, resident: residentShards, origin: requested.origin!, destination: requested.destination!,
          originStops: origin.stops, destinationStops: destination.stops,
          departAt: args.departAt ?? now, now, windowSeconds: args.windowSeconds, maxWalkMetres: args.maxWalkMetres, maxTransfers: args.maxTransfers,
          realtimeMaxAgeSeconds: data.coverage.thresholds.tripUpdates.realtimeSeconds, ...(stepFree ? { stepFree } : {}),
          networkFeedIds: data.manifest.sources.map(source => source.feedId).filter(feedId => data.version.sourceVersions[feedId] !== undefined),
          readCompact: async key => { const object = await context.env.TRANSIT_ARTIFACTS!.get(key); if (!object) return null; if (object.size > 32 * 1024 * 1024) throw new Error('Compact band too large'); return new Uint8Array(await object.arrayBuffer()); },
          // Each proposal reads its own lines' stops; past the hub's 200-stop filter, the whole read.
          realtimeFor: async (routeRefs, feedIds) => {
            const stops = new Set(data.indexes.flatMap(index => Object.entries(index.stopRoutes).filter(([, refs]) => refs.some(ref => routeRefs.has(ref))).map(([ref]) => ref)));
            const ids = [...new Set(allStops.filter(stop => stops.has(stop.ref)).map(stop => stop.providerId))];
            const read = ids.length > 200 && feedIds.every(feedId => planning.includes(feedId)) ? await readPlanning()
              : await readFeed<NormalizedStopUpdate>(context, data, 'trip_updates', Date.parse(now) / 1000, handler.mcpReq.signal, ids.length <= 200 ? ids : [], feedIds);
            if (duplicated(read)) return null;
            if (!realtimeReads.includes(read)) realtimeReads.push(read);
            return plannerRealtime(read);
          } }, handler.mcpReq.signal);
      } catch (error) {
        if (handler.mcpReq.signal.aborted || error instanceof Error && error.name === 'AbortError') throw error;
        // Never worse than before: an unexpected failure plans as if the network planner were off.
        console.warn(JSON.stringify({ event: 'network_plan_failed', coverage: coverageId, error: error instanceof Error ? error.name : 'unknown' }));
      }
      if (!result && !wholeFeed) {
        if (networkReasons.length === 1 && networkReasons[0] === 'REALTIME_UNAVAILABLE')
          return { ...unavailable(coverageId, data, networkReasons), itineraries: [] as Planned[] };
        return hinted(networkReasons);
      }
    }
    if (!result) {
    const feed = await readPlanning();
    if (duplicated(feed)) return refuseDuplicated(feed);
    realtimeReads.push(feed);
    const planned = planJourney({ ...constraints, manifest: data.manifest, feedIds: planning, readShard: data.readObject, decoded, resident: residentShards, origin: resolved.origin!, destination: resolved.destination!, departAt: args.departAt ?? now, now,
      windowSeconds: args.windowSeconds, maxWalkMetres: args.maxWalkMetres, maxTransfers: args.maxTransfers, realtimeMaxAgeSeconds: data.coverage.thresholds.tripUpdates.realtimeSeconds,
      // Journeys come only from schedule data; observed-only rows cannot form legs.
      realtime: plannerRealtime(feed),
      ...(stepFree ? { stepFree } : {}),
      // Agency-split schedules (SF Bay) decode only the agencies this journey can use.
      ...(viaRoutes ? { routeRefs: new Set(viaRoutes), agencyRefs: [...new Set(viaRoutes.map(ref => data.indexes.flatMap(index => index.routes).find(route => route.ref === ref)!.agencyRef))] }
        : (() => { const agencyRefs = journeyAgencies(data, [resolved.origin!, resolved.destination!], Math.min(800, args.maxWalkMetres ?? 800)); return agencyRefs ? { agencyRefs } : {}; })()) }, handler.mcpReq.signal);
    // A search too large for this isolate is a scope limit, not missing coverage.
    try { result = await planned; }
    catch (error) {
      if (error instanceof Error && error.message.startsWith('Planner working-set budget exceeded')) return hinted(['SCOPE_LIMIT_EXCEEDED']);
      throw error;
    }
    }
    const legTrips = new Set(result.candidates.flatMap(candidate => candidate.legs.flatMap(leg => leg.kind === 'transit' ? [leg.tripRef as string] : [])));
    const sequences = new Map<string, number[]>();
    for (const shard of decoded.shards()) for (const trip of shard.trips) if (legTrips.has(trip.ref)) sequences.set(trip.ref, trip.stopTimes.map(call => call.sequence));
    const meta = metadata(coverageId, data, now);
    for (const read of realtimeReads) meta.sources.push(...realtimeSource(data, read, 'trip_updates', Date.parse(now) / 1000));
    meta.sources.push(...accessSources);
    const routes = data.indexes.flatMap(index => index.routes);
    const stopRows = new Map(data.indexes.flatMap(index => index.stops).map(stop => [stop.ref as string, stop]));
    const placeName = (endpoint: unknown) => {
      if (typeof endpoint !== 'string') return null;
      const stop = stopRows.get(endpoint), parent = stop?.parentStationRef ? stopRows.get(stop.parentStationRef) : undefined;
      return sanitizeTransitText(parent?.name ?? stop?.name ?? '', 200);
    };
    type OutLeg = { kind: string; from: unknown; to: unknown; departureTime: string; arrivalTime: string; distanceMetres?: number; verification?: string; routeRef?: string; headsign?: string;
      mode?: string; status?: 'realtime' | 'scheduled_only'; intermediateStopCount?: number; tripInstanceRef?: string };
    // Two stations can share a name (34 St-Penn Station for the A and for the 1): a walk
    // between them names each by its lines.
    const withLines = (name: string, ref: unknown) => {
      const stop = typeof ref === 'string' ? stopRows.get(ref) : undefined, station = stop?.parentStationRef ?? stop?.ref;
      const lines = station ? describeCandidate(data, knownEntity(data, station)).routeNames ?? [] : [];
      return lines.length ? `${name} (${lines.slice(0, 6).join(', ')})` : name;
    };
    const riderSteps = (legs: OutLeg[]) => {
      const steps: z.infer<typeof stepSchema>[] = [], ends = new Map<z.infer<typeof stepSchema>, { from: unknown; to: unknown }>();
      for (const leg of legs) {
        const last = steps.at(-1);
        if (leg.kind === 'walk' && last?.kind === 'walk') {
          ends.get(last)!.to = leg.to;
          last.toName = placeName(leg.to); last.arrivalTime = leg.arrivalTime; last.distanceMetres += leg.distanceMetres ?? 0;
          last.throughStation ||= leg.verification === 'pathway';
        } else if (leg.kind === 'walk') {
          steps.push({ kind: 'walk', fromName: placeName(leg.from), toName: placeName(leg.to), departureTime: leg.departureTime, arrivalTime: leg.arrivalTime,
            distanceMetres: leg.distanceMetres ?? 0, minutes: 0, throughStation: leg.verification === 'pathway' });
          ends.set(steps.at(-1)!, { from: leg.from, to: leg.to });
        } else {
          const route = routes.find(item => item.ref === leg.routeRef);
          steps.push({ kind: 'ride', routeName: route ? routeName(route) : '', headsign: sanitizeTransitText(leg.headsign ?? '', 200), mode: leg.mode ?? '', fromName: placeName(leg.from) ?? '', toName: placeName(leg.to) ?? '',
            departureTime: leg.departureTime, arrivalTime: leg.arrivalTime, status: leg.status ?? 'scheduled_only', intermediateStopCount: leg.intermediateStopCount ?? 0, tripInstanceRef: leg.tripInstanceRef ?? '' });
        }
      }
      for (const step of steps) if (step.kind === 'walk') { step.distanceMetres = Math.round(step.distanceMetres); step.minutes = Math.round((Date.parse(step.arrivalTime) - Date.parse(step.departureTime)) / 60000); }
      // A zero-length walk (boarding where you stand) says nothing to a rider.
      const kept = steps.filter(step => step.kind === 'ride' || step.distanceMetres > 0), first = kept[0], final = kept.at(-1);
      if (first?.kind === 'walk' && first.fromName === null) first.fromName = asked.origin;
      if (final?.kind === 'walk' && final.toName === null) final.toName = asked.destination;
      for (const step of kept) if (step.kind === 'walk' && step.fromName !== null && step.fromName === step.toName) {
        const end = ends.get(step)!;
        step.fromName = withLines(step.fromName, typeof end.from === 'string' ? end.from : requested.origin);
        step.toName = withLines(step.toName!, typeof end.to === 'string' ? end.to : requested.destination);
      }
      return kept;
    };
    // Every rider-facing time in the agency's clock: walks are computed in UTC, rides in local time.
    const timezone = coverageTimezone(data), local = (instant: string) => localTime(instant, timezone);
    return { ...meta, status: result.status, reasons: [...new Set([...result.reasons, ...realtimeReads.flatMap(read => read.reasons)])], itineraries: result.candidates.map(candidate => ({ ...candidate,
      accessibility: args.accessibility, requestedWindowSeconds: input.windowSeconds,
      ...(args.routes ? { routes: args.routes } : {}),
      ...(candidate.origin !== requested.origin ? { requestedOrigin: requested.origin } : {}),
      ...(candidate.destination !== requested.destination ? { requestedDestination: requested.destination } : {}),
      ...(args.accessibility === 'step_free' ? { accessEvidence: candidate.legs.some(leg => leg.kind === 'walk' && leg.verification === 'unverified' && leg.distanceMetres > 0) ? 'unverified_walk' as const : 'platforms_only' as const } : {}),
      departureTime: local(candidate.departureTime), arrivalTime: local(candidate.arrivalTime), legs: candidate.legs.map((leg, index) => {
      if (leg.kind === 'walk') return { ...leg, departureTime: local(leg.departureTime), arrivalTime: local(leg.arrivalTime), validatorOutcome: 'valid' as const };
      const route = routes.find(route => route.ref === leg.routeRef)!;
      return { ...leg, mode: route.mode, agencyRef: route.agencyRef, intermediateStopCount: (sequences.get(leg.tripRef) ?? []).filter(sequence => sequence > leg.boardSequence && sequence < leg.alightSequence).length,
        transferRequired: candidate.legs.slice(0, index).some(prior => prior.kind === 'transit') && !leg.continuation, sources: meta.sources.filter(source => source.scheduleVersion === leg.scheduleVersion), validatorOutcome: 'valid' as const };
    }) })).map(({ departureTime, arrivalTime, status, transfers, walkingMetres, legs, ...rest }) => ({ departureTime, arrivalTime, status, transfers, walkingMetres,
      ...(reading ? { reading } : {}), steps: riderSteps(legs), ...rest, legs })), ...(result.candidates.length ? {} : { routeHints: routeHints(data, resolved.origin!, resolved.destination!, walkMetres) }) };
  }
}
