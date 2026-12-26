import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { traced } from '../../../transit/trace';
import type { MetroMcpContext } from '../../context';
import { readOnlyLive } from '../../shared';
import { formatEntityRef, parseTransitRef } from '../../../transit/core/refs';
import { getCoverage } from '../../../transit/core/coverage';
import type { NormalizedStopUpdate, NormalizedVehicle } from '../../../transit/gtfs/realtime/decode';
import { sanitizeTransitText } from '../../../transit/gtfs/realtime/freshness';
import { complete, MAX_DISCOVERY_CANDIDATES, closestStops, judgedAt, localTime, coverageTimezone, TransitToolError, boundedText, checkState, complexStations, coordinatesSchema, coverageSchema, guarded, instantSchema, knownEntity, loadTripIdsFor, loadData, metadata, readFeed, realtimeSource, resultShape, routeName, scheduledRealtimeRows, stopPlaces, ambiguousPlaces, unavailable, validRef, type TransitData } from './shared';

const STOP_STATUS = { STOPPED_AT: 'stopped_at', INCOMING_AT: 'incoming_at', IN_TRANSIT_TO: 'in_transit_to' } as const;

const predictedStop = z.strictObject({
  tripInstanceRef: z.string(), routeRef: z.string(), routeName: z.string(), stopRef: z.string(), stopName: z.string(),
  predictedArrival: instantSchema.nullable(), predictedDeparture: instantSchema.nullable(),
});

export function registerVehicleStatusTool(server: McpServer, context: MetroMcpContext): void {
  server.registerTool('get_vehicle_status', {
    title: 'Where trains are now',
    description: 'Give a dated tripInstanceRef, route or station as ref for observed vehicles. For bare train numbers use find_transit. BART predictedStops are time estimates only. Never infer a train location from predictions or assume rider progress.',
    annotations: readOnlyLive('Where trains are now'),
    inputSchema: z.strictObject({
      ref: boundedText.optional().describe('Route, dated trip or stop/station reference. Give this or stop.'),
      stop: boundedText.optional().describe('Station name, with coverage. Give this or ref.'), coverage: coverageSchema.optional(),
      limit: z.number().int().min(1).max(100).default(20),
    }),
    outputSchema: z.strictObject({ ...resultShape, notice: z.string().optional(),
      predictedStops: z.array(predictedStop).optional().describe('When BART positions are unavailable, the next predicted call per trip, scoped to the requested station for station queries.'),
      vehicles: z.array(z.strictObject({ id: z.string(),
      trainId: z.string().nullable().describe('The agency\'s train identifier: an NYCT train ID such as "1A 1023 207/FAR" (line, scheduled origin time, origin/destination) or the label WMATA publishes. find_transit resolves it to this train\'s trip.'),
      tripInstanceRef: z.string().nullable(), routeRef: z.string().nullable(),
      routeName: z.string().nullable().describe('Public route name, e.g. "A" or "Red".'), headsign: z.string().nullable(),
      stopStatus: z.enum(['stopped_at', 'incoming_at', 'in_transit_to']).nullable().describe('Relation to stopRef: stopped there, arriving, or travelling towards it.'),
      stopRef: z.string().nullable(), stopName: z.string().nullable(),
      previousStopRef: z.string().nullable().describe('The scheduled stop before stopRef while the train is between stops; null when stopped or off its scheduled pattern.'),
      previousStopName: z.string().nullable(),
      coordinates: coordinatesSchema.nullable(), coordinatesSource: z.enum(['vehicle', 'stop']).nullable(),
      bearing: z.number().nullable(), speedMetersPerSecond: z.number().nullable(), observedAt: instantSchema, ageSeconds: z.number().nonnegative() })) }),
  }, async (args, handler) => guarded(handler, () => traced('get_vehicle_status', async () => {
    checkState(handler);
    if (!args.ref === !args.stop) throw new TransitToolError('INVALID_TRANSIT_REF');
    let ref = args.ref, data: TransitData | null = null, members: string[] = [];
    if (args.stop) {
      const coverageId = getCoverage(args.coverage ?? '')?.id;
      if (!coverageId) throw new TransitToolError('ENTITY_NOT_FOUND');
      data = await loadData(context, coverageId, handler.mcpReq.signal);
      if (!data) return complete({ ...unavailable(coverageId), vehicles: [] });
      const places = stopPlaces(data, args.stop);
      if (!places.length) throw new TransitToolError('ENTITY_NOT_FOUND', closestStops(data, args.stop));
      if (places.length > MAX_DISCOVERY_CANDIDATES) return complete({ ...unavailable(coverageId, data, ['SCOPE_LIMIT_EXCEEDED']), vehicles: [] });
      if (places.length > 1) throw ambiguousPlaces(args.stop, places);
      ref = places[0]!.candidate.ref; members = places[0]!.members;
    }
    const parsed = validRef(ref!, ['route', 'trip', 'stop'], true);
    data ??= await loadData(context, parsed.coverage, handler.mcpReq.signal);
    if (!data) return complete({ ...unavailable(parsed.coverage), vehicles: [] });
    await loadTripIdsFor(data, ref!);
    knownEntity(data, ref!);
    const stopIndex = data.indexes.flatMap(index => index.stops), byRef = new Map(stopIndex.map(stop => [stop.ref as string, stop]));
    // A station covers its complex, and a named place its other stations in this network.
    const within = parsed.kind === 'stop' ? new Set([ref!, ...complexStations(data, ref!), ...members.filter(member => parseTransitRef(member)!.feed === parsed.feed)]) : undefined;
    const atStop = within && new Set(stopIndex.filter(stop => within.has(stop.ref) || stop.parentStationRef !== undefined && within.has(stop.parentStationRef)).map(stop => stop.providerId));
    const now = Math.floor(Date.now() / 1000), feed = await readFeed<NormalizedVehicle>(context, data, 'vehicle_positions', now, handler.mcpReq.signal, [], [parsed.feed]);
    const fresh = (feed.feedIds ?? [feed.feedId]).includes(parsed.feed) && feed?.status === 'realtime' && feed.producerTimestampSeconds !== undefined && judgedAt(now, feed.producerTimestampSeconds) >= feed.producerTimestampSeconds && judgedAt(now, feed.producerTimestampSeconds) - feed.producerTimestampSeconds <= data.coverage.thresholds.vehiclePositions.realtimeSeconds;
    const index = data.indexes.find(index => index.feedId === parsed.feed), routes = index?.routes ?? [];
    const stopRef = (providerId: string | undefined) => {
      const candidate = providerId === undefined ? undefined : formatEntityRef({ coverage: parsed.coverage, feed: parsed.feed, kind: 'stop', id: providerId });
      return candidate !== undefined && byRef.has(candidate) ? candidate : null;
    };
    // Riders know platforms by their station's name.
    const stopName = (ref: string | null) => {
      const stop = ref === null ? undefined : byRef.get(ref), parent = stop?.parentStationRef ? byRef.get(stop.parentStationRef) : undefined;
      return stop ? sanitizeTransitText(parent?.name ?? stop.name, 200) : null;
    };
    const order = { STOPPED_AT: 0, INCOMING_AT: 1, IN_TRANSIT_TO: 2 } as const;
    const vehicles = (fresh ? feed.payload ?? [] : []).filter(vehicle => (parsed.kind === 'trip' ? vehicle.tripInstanceRef === ref : parsed.kind === 'route' ? vehicle.routeId === parsed.id : vehicle.stopId !== undefined && atStop!.has(vehicle.stopId)) &&
      vehicle.timestampSeconds !== undefined && judgedAt(now, vehicle.timestampSeconds) >= vehicle.timestampSeconds && judgedAt(now, vehicle.timestampSeconds) - vehicle.timestampSeconds <= data.coverage.thresholds.vehiclePositions.realtimeSeconds)
      .sort((a, b) => parsed.kind === 'stop' ? order[a.currentStatus ?? 'IN_TRANSIT_TO'] - order[b.currentStatus ?? 'IN_TRANSIT_TO'] || b.timestampSeconds! - a.timestampSeconds! : 0)
      .slice(0, args.limit).map(vehicle => {
        const route = routes.find(route => route.providerId === vehicle.routeId), at = stopRef(vehicle.stopId), previous = stopRef(vehicle.previousStopId);
        const station = at === null ? undefined : byRef.get(at), stationParent = station?.parentStationRef ? byRef.get(station.parentStationRef) : undefined;
        const stationLatitude = station?.latitude ?? stationParent?.latitude, stationLongitude = station?.longitude ?? stationParent?.longitude;
        const coordinates = vehicle.latitude !== undefined && vehicle.longitude !== undefined ? { coordinates: { latitude: vehicle.latitude, longitude: vehicle.longitude }, coordinatesSource: 'vehicle' as const } :
          vehicle.currentStatus === 'STOPPED_AT' && stationLatitude != null && stationLongitude != null ? { coordinates: { latitude: stationLatitude, longitude: stationLongitude }, coordinatesSource: 'stop' as const } :
          { coordinates: null, coordinatesSource: null };
        const trainId = vehicle.trainId ?? vehicle.label;
        return { id: vehicle.vehicleId ?? vehicle.entityId, trainId: trainId ? sanitizeTransitText(trainId, 40) : null, tripInstanceRef: vehicle.tripInstanceRef ?? null, routeRef: route?.ref ?? null,
          routeName: route ? routeName(route) : null, headsign: vehicle.headsign ? sanitizeTransitText(vehicle.headsign, 200) : null,
          stopStatus: at !== null && vehicle.currentStatus ? STOP_STATUS[vehicle.currentStatus] : null, stopRef: at, stopName: stopName(at),
          previousStopRef: previous, previousStopName: stopName(previous), ...coordinates,
          bearing: vehicle.bearing ?? null, speedMetersPerSecond: vehicle.speedMetersPerSecond ?? null,
          observedAt: localTime(new Date(vehicle.timestampSeconds! * 1000).toISOString(), coverageTimezone(data)), ageSeconds: judgedAt(now, vehicle.timestampSeconds) - vehicle.timestampSeconds! };
      });
    const meta = metadata(parsed.coverage, data, new Date(now * 1000).toISOString());
    const sources = [...meta.sources, ...realtimeSource(data, feed, 'vehicle_positions', now)];
    // 511's regional position feed can be fresh for buses while BART supplies only trip updates.
    // Keep predictions separate from observations, even when the next call is seconds away.
    if ((!vehicles.length || atStop) && parsed.coverage === 'sfbay' && parsed.feed === 'sf511' && index &&
        (parsed.kind !== 'trip' || parsed.id.startsWith('BA:'))) {
      const bart = routes.filter(route => route.mode === 'subway' && parseTransitRef(route.agencyRef)?.id === 'BA' &&
        (parsed.kind !== 'route' || route.ref === ref));
      const lines = new Set(bart.map(route => route.ref));
      const stops = new Map(index.stops.filter(stop => (!atStop || atStop.has(stop.providerId)) &&
        index.stopRoutes[stop.ref]?.some(line => lines.has(line))).map(stop => [stop.providerId, stop.ref]));
      // An observed bus at a shared station says nothing about its BART trains.
      if (stops.size && !vehicles.some(vehicle => vehicle.routeRef && lines.has(vehicle.routeRef))) {
        const updates = await readFeed<NormalizedStopUpdate>(context, data, 'trip_updates', now, handler.mcpReq.signal,
          stops.size <= 200 ? [...stops.keys()] : [], [parsed.feed]);
        const next = new Map<string, { time: number; call: z.infer<typeof predictedStop> }>();
        const upcoming = (time?: number) => time !== undefined && time >= now ? localTime(new Date(time * 1000).toISOString(), coverageTimezone(data)) : null;
        for (const row of scheduledRealtimeRows(updates.payload) ?? []) {
          const trip = row.tripInstanceRef, stop = stops.get(row.stopId);
          if (!trip || !stop || row.status !== 'realtime' || row.scheduleRelationship !== 'SCHEDULED' ||
              (parsed.kind === 'trip' && trip !== ref)) continue;
          const route = bart.find(line => line.providerId === row.routeId);
          const time = row.arrivalTimeSeconds !== undefined && row.arrivalTimeSeconds >= now ? row.arrivalTimeSeconds : row.departureTimeSeconds;
          if (!route || time === undefined || time < now || time >= (next.get(trip)?.time ?? Infinity)) continue;
          next.set(trip, { time, call: { tripInstanceRef: trip, routeRef: route.ref, routeName: routeName(route), stopRef: stop, stopName: stopName(stop)!,
            predictedArrival: upcoming(row.arrivalTimeSeconds), predictedDeparture: upcoming(row.departureTimeSeconds) } });
        }
        const predictedStops = [...next.values()].sort((a, b) => a.time - b.time).slice(0, args.limit).map(entry => entry.call);
        const notice = 'No observed BART position is available. ' + (!predictedStops.length ? 'No current stop prediction is available either.'
          : atStop ? 'Times are estimates for this station.' : 'Each trip shows its next predicted stop. Its current location is unknown.');
        const reasons = new Set([...feed.reasons, ...updates.reasons]);
        if (!vehicles.length) reasons.add('REALTIME_UNAVAILABLE');
        return complete({ ...meta, sources: [...sources, ...realtimeSource(data, updates, 'trip_updates', now)],
          status: vehicles.length ? 'realtime' as const : 'unavailable' as const, reasons: [...reasons], vehicles, notice, predictedStops });
      }
    }
    const available = fresh && (parsed.kind !== 'trip' || vehicles.length > 0);
    return complete({ ...meta, sources,
      status: available ? 'realtime' as const : 'unavailable' as const, reasons: feed.reasons.length ? feed.reasons : available ? [] : ['REALTIME_UNAVAILABLE' as const], vehicles });
  }), () => complete({ ...unavailable(args.ref ? parseTransitRef(args.ref)?.coverage : getCoverage(args.coverage ?? '')?.id, undefined, ['REALTIME_UNAVAILABLE']), vehicles: [] })));
}
