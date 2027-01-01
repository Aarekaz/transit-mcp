import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { traced } from '../../../transit/trace';
import type { MetroMcpContext } from '../../context';
import { readOnlyLive } from '../../shared';
import { getCoverage, getCoverages } from '../../../transit/core/coverage';
import { getCoverageMode } from '../../../regions/manifest';
import { readScheduleReadiness, scheduleReadiness, SCHEDULE_STATES } from '../../../transit/schedule-readiness';
import { complete, MAX_DISCOVERY_CANDIDATES, closestStops, compareRanks, rankedCandidates, ambiguityCandidate, describeCandidate, boundedText, candidateSchema, candidates, checkState, coordinatesSchema, coverageSchema, detail, effectiveCapabilities, entities, guarded, trainCandidates, inferCoverage, loadData, metadata, resultShape, unavailable, validRef, TransitToolError, loadTripIds, mayBeTripId } from './shared';

export const entitySchema = candidateSchema.extend({ scheduleVersion: z.string(), resourceUri: z.string(), coordinates: coordinatesSchema.nullable(), routeRefs: z.array(z.string()),
  agencyRef: z.string().nullable(), mode: z.string().nullable(), patterns: z.array(z.strictObject({ id: z.string(), directionId: z.number().int().nullable(), stopRefs: z.array(z.string()) })),
  calls: z.array(z.strictObject({ stopRef: z.string(), sequence: z.number().int(), arrivalSeconds: z.number().int().nullable(), departureSeconds: z.number().int().nullable(), pickupType: z.number().int(), dropOffType: z.number().int() })),
  stepFree: z.enum(['accessible', 'partial', 'not_accessible', 'unknown']).nullable().describe('Step-free access from the street per the agency\'s station data (stops only; partial = some platforms, e.g. one direction). Live elevator outages are in get_service_status.') });
export const findOutput = z.strictObject({ ...resultShape, coverages: z.array(z.strictObject({ id: z.string(), displayName: z.string(), aliases: z.array(z.string()), supportedModes: z.array(z.string()),
  available: z.boolean().describe('Region enabled for discovery. Check scheduleReadiness for time-sensitive journeys.'),
  scheduleReadiness: z.strictObject({ localDate: z.string(), feeds: z.array(z.strictObject({
    feedId: z.string(), status: z.enum(SCHEDULE_STATES), through: z.string().nullable(),
  })), calendarSupplement: z.strictObject({ startDate: z.string(), endDate: z.string(), operators: z.array(z.string()),
    operatorEndDates: z.record(z.string(), z.string()).optional().describe('Inclusive operator-specific dates that override endDate.') })
    .optional().describe('Operator timetables used to fill gaps in the regional calendar, by agency ID and inclusive dates.') }).optional().describe('Published schedule dates (YYYYMMDD, inclusive). Expiring means today or tomorrow is the last day. Live data and actual trips require their own checks.'),
  capabilities: z.strictObject({ schedules: z.boolean(), realtimeDepartures: z.boolean(), alerts: z.boolean(), vehicles: z.boolean(), planning: z.boolean(), accessibility: z.boolean() }) })),
  candidates: z.array(candidateSchema), entities: z.array(entitySchema), clientCoordinates: coordinatesSchema.nullable(),
  suggestions: z.array(candidateSchema).optional().describe('When no name matches: the closest stop names, not matches. Confirm one with the rider, or retry with the official station name.') });
export async function findEntityResult(context: MetroMcpContext, ref: string, signal: AbortSignal, version?: string) {
  const parsed = validRef(ref, ['agency', 'route', 'stop', 'trip']);
  const data = await loadData(context, parsed.coverage, signal, version);
  if (!data) return { ...unavailable(parsed.coverage), coverages: [], candidates: [], entities: [], clientCoordinates: null };
  return { ...metadata(parsed.coverage, data, data.manifest.sources[0]!.retrievedAt), status: 'scheduled_only' as const, reasons: [], coverages: [], candidates: [], entities: [await detail(data, ref)], clientCoordinates: null };
}
export function registerFindTool(server: McpServer, context: MetroMcpContext): void {
  const common = { coverage: coverageSchema.optional(), context: z.strictObject({ coverage: coverageSchema.optional(), feed: boundedText.optional(), serviceDate: z.string().regex(/^\d{8}$/).optional() }).optional(), limit: z.number().int().min(1).max(50).default(20) };
  server.registerTool('find_transit', {
    title: 'Find transit entities', description: 'With no arguments or only coverage, list regions, configured capabilities and per-feed scheduleReadiness. Search agencies, routes, stations, stops, places like SFO and observed train numbers across regions. Compare ranked candidates by stopType, modes and routeNames. Confirm suggestions with the rider. Inspect an exact ref or find stops near coordinates. No address geocoding. Use plan_trip for journeys.',
    annotations: readOnlyLive('Find transit entities'),
    // One flat object: clients flatten a top-level union, often to its last branch, which
    // hid query from models. The one-selector rule is checked in the handler instead.
    inputSchema: z.strictObject({ ...common, ref: boundedText.optional().describe('Exact reference to inspect.'), query: boundedText.optional().describe('A name to search: station, stop, line, agency or train number.'),
      latitude: coordinatesSchema.shape.latitude.optional().describe('With longitude: stops near this point.'), longitude: coordinatesSchema.shape.longitude.optional() }),
    outputSchema: findOutput,
  }, async (args, handler) => {
    let resolvedCoverage = args.coverage;
    return guarded(handler, () => traced('find_transit', async () => {
      checkState(handler);
      if ((args.latitude === undefined) !== (args.longitude === undefined)) throw new TransitToolError('INVALID_ARGUMENTS', [], 'Give latitude and longitude together.');
      if ([args.ref, args.query, args.latitude].filter(value => value !== undefined).length > 1) throw new TransitToolError('INVALID_ARGUMENTS', [], 'Give only one of ref, query, or latitude with longitude.');
      if (args.ref) return complete(await findEntityResult(context, args.ref, handler.mcpReq.signal));
      const describe = (coverage: NonNullable<ReturnType<typeof getCoverage>>) => ({ id: coverage.id, displayName: coverage.displayName, aliases: [...coverage.aliases],
        supportedModes: [...coverage.supportedModes], available: getCoverageMode(coverage.id, context.env) === 'on', capabilities: effectiveCapabilities(context, coverage) });
      // Nothing to search: what is served, and what each region supports.
      if (!args.query && args.latitude === undefined) {
        const named = args.coverage ? getCoverage(args.coverage) : undefined;
        const now = Date.now();
        const coverages = await Promise.all((named ? [named] : getCoverages()).map(async coverage => ({
          ...describe(coverage), scheduleReadiness: await readScheduleReadiness(context.env, coverage, now),
        })));
        handler.mcpReq.signal.throwIfAborted();
        return complete({ ...metadata(undefined, undefined, new Date(now).toISOString()), status: 'scheduled_only' as const, reasons: [], coverages, candidates: [], entities: [], clientCoordinates: null });
      }
      // A name with no region: search every served region. When one region has matches it
      // answers as if named (ambiguity bounds, train numbers); several merge by rank.
      let unscoped: string | undefined;
      if (args.query && !args.coverage && !args.context?.coverage && !getCoverage(args.query)) {
        const loaded = (await Promise.all(getCoverages().filter(coverage => getCoverageMode(coverage.id, context.env) === 'on')
          .map(async coverage => ({ id: coverage.id, data: await loadData(context, coverage.id, handler.mcpReq.signal) })))).filter(item => item.data);
        if (mayBeTripId(args.query)) await Promise.all(loaded.map(({ data }) => loadTripIds(data!)));
        const ranked = loaded.flatMap(({ data }) => rankedCandidates(data!, args.query!))
          .sort((a, b) => compareRanks(a.rank, b.rank) || a.entity.ref.localeCompare(b.entity.ref));
        const used = loaded.filter(({ id }) => ranked.some(item => item.entity.coverage === id));
        // Nothing anywhere: the closest names in every region, so the model can recover.
        if (!used.length && loaded.length) return complete({ asOf: new Date().toISOString(), status: 'scheduled_only' as const, reasons: [], sources: loaded.flatMap(({ id, data }) => metadata(id, data!).sources),
          attribution: loaded.flatMap(({ id }) => metadata(id).attribution), coverages: [], candidates: [], entities: [], clientCoordinates: null,
          suggestions: loaded.flatMap(({ data }) => closestStops(data!, args.query!, 3)).slice(0, 6) });
        if (used.length <= 1) unscoped = used[0]?.id ?? loaded[0]?.id;
        else return complete({ asOf: new Date().toISOString(), status: (loaded.length ? 'scheduled_only' : 'unavailable') as 'scheduled_only' | 'unavailable', reasons: loaded.length ? [] : ['COVERAGE_UNAVAILABLE' as const],
          sources: used.flatMap(({ id, data }) => metadata(id, data!).sources), attribution: used.flatMap(({ id }) => metadata(id).attribution),
          coverages: [], candidates: ranked.slice(0, args.limit).map(item => item.entity), entities: [], clientCoordinates: null });
      }
      const match = args.query ? getCoverage(args.query) : undefined;
      const coordinateCoverage = args.latitude === undefined ? undefined : inferCoverage({ latitude: args.latitude, longitude: args.longitude! });
      // An exact coverage query identifies the coverage being inspected; a name-search
      // scope must not lend another coverage's availability or provenance to it.
      const id = match?.id ?? getCoverage(args.coverage ?? '')?.id ?? args.coverage ?? coordinateCoverage ?? unscoped ?? 'sfbay';
      resolvedCoverage = id;
      const data = await loadData(context, id, handler.mcpReq.signal);
      const base = { ...(data ? { ...metadata(id, data), status: 'scheduled_only' as const, reasons: [] } : unavailable(id)),
        coverages: match ? [{ ...describe(match), available: Boolean(data),
          scheduleReadiness: getCoverageMode(match.id, context.env) === 'on' ? scheduleReadiness(match, data?.manifest ?? null, Date.now()) : undefined }] : [],
        entities: [], clientCoordinates: args.latitude === undefined ? null : { latitude: args.latitude, longitude: args.longitude! } };
      if (data && !match && args.query && mayBeTripId(args.query)) await loadTripIds(data);
      let found = data && !match ? args.query ? candidates(data, args.query) : entities(data).filter(entity => entity.kind === 'stop').map(entity => describeCandidate(data, entity)) : [];
      const trains = data && !match && args.query ? await trainCandidates(context, data, args.query, handler.mcpReq.signal) : { candidates: [], sources: [] };
      if (trains.candidates.length) {
        base.sources.push(...trains.sources);
        // Every train carrying this number is a candidate; identity is never chosen here.
        return complete({ ...base, candidates: [...trains.candidates, ...found.filter(entity => !trains.candidates.some(train => train.ref === entity.ref))].slice(0, Math.max(args.limit, trains.candidates.length)) });
      }
      if (args.latitude !== undefined && data) {
        const latitude = args.latitude, longitude = args.longitude!;
        const distance = (ref: string) => { const stop = data.indexes.flatMap(index => index.stops).find(stop => stop.ref === ref); return stop?.latitude != null && stop.longitude != null ? Math.hypot(stop.latitude - latitude, (stop.longitude - longitude) * Math.cos(latitude * Math.PI / 180)) : Infinity; };
        found = found.filter(entity => distance(entity.ref) <= 0.02).sort((a, b) => distance(a.ref) - distance(b.ref) || a.ref.localeCompare(b.ref));
      }
      if (args.context) found.sort((a, b) => Number(b.coverage === args.context?.coverage) + Number(b.feed === args.context?.feed) - Number(a.coverage === args.context?.coverage) - Number(a.feed === args.context?.feed));
      const ambiguous = args.query && data ? found.filter(candidate => ambiguityCandidate(data, candidate, args.query!)) : [];
      if (ambiguous.length > MAX_DISCOVERY_CANDIDATES) return complete({ ...base, status: 'unavailable' as const, reasons: ['SCOPE_LIMIT_EXCEEDED' as const], candidates: [] });
      // Preserve material alternatives in their existing rank, including named place stops.
      const chosen = ambiguous.length > 1 ? ambiguous : found.slice(0, args.limit);
      return complete({ ...base, candidates: chosen, ...(!chosen.length && args.query && data ? { suggestions: closestStops(data, args.query) } : {}) });
    }), () => complete({ ...unavailable(resolvedCoverage), coverages: [], candidates: [], entities: [], clientCoordinates: null }));
  });
}
