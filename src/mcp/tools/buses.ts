import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { WMATAError } from '../../error-handler';
import { formatEntityRef } from '../../transit/core/refs';
import { sanitizeTransitText } from '../../transit/gtfs/realtime/freshness';
import { getTransitClient } from '../../transit/registry';
import type { WMATAClient } from '../../transit/wmata-client';
import type { MetroMcpContext } from '../context';
import { TRANSIT_BOARD_TOOL_META } from '../apps';
import { departureBoard } from './global/departures';
import { guarded } from './global/shared';
import {
  complete,
  coordinatesSchema,
  readOnlyLive,
  withTransitErrors,
} from '../shared';

/** Register the four DC bus tools in wire-visible order. */
export function registerBusTools(
  server: McpServer,
  context: MetroMcpContext,
): void {
  server.registerTool(
    'get_bus_predictions',
    {
      title: 'Bus arrival predictions',
      description: 'Get real-time bus arrival predictions for a DC Metro bus stop.',
      annotations: readOnlyLive('Bus arrival predictions'),
      _meta: TRANSIT_BOARD_TOOL_META,
      inputSchema: z.object({
        stopId: z.string().regex(/^\d{7}$/, 'A WMATA bus stop ID is 7 digits, e.g. "1001195"; find one with find_transit.').describe(
          'DC Metro 7-digit regional bus stop ID (e.g., "1001195")',
        ),
      }),
      outputSchema: z.object({
        city: z.literal('dc'),
        stopId: z.string(),
        predictions: z.array(z.object({
          route: z.string(),
          direction: z.string(),
          minutesAway: z.number().int(),
          vehicleId: z.string().nullable(),
          tripId: z.string().nullable(),
        })),
      }),
    },
    async ({ stopId }, handlerContext) => withTransitErrors(async () => {
      const signal = handlerContext.mcpReq.signal;
      try {
        const client = getTransitClient('dc', context.env) as WMATAClient;
        const nextBus = await client.getBusPredictions(stopId, signal);
        const predictions = nextBus.map(prediction => ({
          route: prediction.RouteID,
          direction: prediction.DirectionText,
          minutesAway: prediction.Minutes,
          vehicleId: prediction.VehicleID ?? null,
          tripId: prediction.TripID ?? null,
        }));
        return complete({ city: 'dc' as const, stopId, predictions });
      } catch (error) {
        if (!(error instanceof WMATAError) || error.statusCode === undefined || error.statusCode < 500) throw error;
        // NextBus can fail independently of WMATA's GTFS-RT feed. Keep the original
        // error unless we can prove a live prediction at this exact boarding stop.
        const stopRef = formatEntityRef({ coverage: 'dc', feed: 'wmata_bus', kind: 'stop', id: stopId });
        const rows = await guarded(handlerContext, async () => {
          const board = await departureBoard(context, { stopRef, windowSeconds: 3600, selection: 'first', limit: 100 }, handlerContext);
          return board.status === 'realtime' ? board.departures : [];
        }, () => []);
        signal.throwIfAborted();
        if (!Array.isArray(rows)) throw error;
        const now = Date.now();
        const predictions = rows.flatMap(row => {
          // This compact result has no field for advance reservations or special pickup rules.
          if (row.stopRef !== stopRef || row.scheduleMatch !== 'matched' || row.pickupType !== 0
            || row.status !== 'realtime' || !row.predictedTime) return [];
          const minutesAway = Math.floor((Date.parse(row.predictedTime) - now) / 60_000);
          if (minutesAway < 0) return [];
          // GTFS trip references are not NextBus vehicle or trip identifiers.
          return [{ route: row.routeName, direction: sanitizeTransitText(row.headsign), minutesAway, vehicleId: null, tripId: null }];
        });
        if (!predictions.length) throw error;
        return complete({ city: 'dc' as const, stopId, predictions });
      }
    }, handlerContext.mcpReq.signal),
  );

  server.registerTool(
    'get_bus_routes',
    {
      title: 'All bus routes',
      description: 'Get all DC Metro bus routes with route IDs and descriptions.',
      annotations: readOnlyLive('All bus routes'),
      _meta: TRANSIT_BOARD_TOOL_META,
      inputSchema: z.object({}),
      outputSchema: z.object({
        city: z.literal('dc'),
        totalRoutes: z.number().int(),
        routes: z.array(z.object({
          id: z.string(),
          name: z.string(),
          description: z.string().nullable(),
        })),
      }),
    },
    async (_args, handlerContext) => withTransitErrors(async () => {
      const signal = handlerContext.mcpReq.signal;
      const routes = await (getTransitClient(
        'dc',
        context.env,
      ) as WMATAClient).getBusRoutes(signal);
      return complete({
        city: 'dc' as const,
        totalRoutes: routes.length,
        routes: routes.map(route => ({
          id: route.RouteID,
          name: route.Name,
          description: route.LineDescription ?? null,
        })),
      });
    }, handlerContext.mcpReq.signal),
  );

  server.registerTool(
    'get_bus_stops',
    {
      title: 'Bus stops',
      description: 'Get DC Metro bus stops. Returns all stops or filters by lat/lon/radius.',
      annotations: readOnlyLive('Bus stops'),
      _meta: TRANSIT_BOARD_TOOL_META,
      inputSchema: z.object({
        latitude: z.number().optional().describe('Center latitude for geographic search'),
        longitude: z.number().optional().describe('Center longitude for geographic search'),
        radius: z.number().optional().describe('Search radius in meters'),
      }),
      outputSchema: z.object({
        city: z.literal('dc'),
        totalStops: z.number().int(),
        searchLocation: z.object({
          lat: z.number(),
          lon: z.number(),
          radiusMeters: z.number().nullable(),
        }).nullable(),
        stops: z.array(z.object({
          id: z.string(),
          name: z.string(),
          coordinates: coordinatesSchema,
          routes: z.array(z.string()),
        })),
      }),
    },
    async ({ latitude, longitude, radius }, handlerContext) => withTransitErrors(async () => {
      const signal = handlerContext.mcpReq.signal;
      const stops = await (getTransitClient(
        'dc',
        context.env,
      ) as WMATAClient).getBusStops(latitude, longitude, radius, signal);
      return complete({
        city: 'dc' as const,
        totalStops: stops.length,
        searchLocation: latitude !== undefined && longitude !== undefined
          ? { lat: latitude, lon: longitude, radiusMeters: radius ?? null }
          : null,
        stops: stops.map(stop => ({
          id: stop.StopID,
          name: stop.Name,
          coordinates: { lat: stop.Lat, lon: stop.Lon },
          routes: stop.Routes,
        })),
      });
    }, handlerContext.mcpReq.signal),
  );

  server.registerTool(
    'get_bus_positions',
    {
      title: 'Live bus positions',
      description: 'Get real-time positions of DC Metro buses, optionally filtered by route.',
      annotations: readOnlyLive('Live bus positions'),
      _meta: TRANSIT_BOARD_TOOL_META,
      inputSchema: z.object({
        routeId: z.string().optional().describe(
          'Optional route ID filter (e.g., "30N"). Omit for all buses.',
        ),
      }),
      outputSchema: z.object({
        city: z.literal('dc'),
        routeFilter: z.string().nullable(),
        totalBuses: z.number().int(),
        buses: z.array(z.object({
          vehicleId: z.string(),
          route: z.string(),
          direction: z.string(),
          coordinates: coordinatesSchema,
          headsign: z.string().nullable(),
          deviation: z.number().nullable(),
          lastUpdated: z.string(),
        })),
      }),
    },
    async ({ routeId }, handlerContext) => withTransitErrors(async () => {
      const signal = handlerContext.mcpReq.signal;
      const positions = await (getTransitClient(
        'dc',
        context.env,
      ) as WMATAClient).getBusPositions(routeId, signal);
      return complete({
        city: 'dc' as const,
        routeFilter: routeId ?? null,
        totalBuses: positions.length,
        buses: positions.map(bus => ({
          vehicleId: bus.VehicleID,
          route: bus.RouteID,
          direction: bus.DirectionText,
          coordinates: { lat: bus.Lat, lon: bus.Lon },
          headsign: bus.TripHeadsign ?? null,
          deviation: bus.Deviation ?? null,
          lastUpdated: bus.DateTime,
        })),
      });
    }, handlerContext.mcpReq.signal),
  );
}
