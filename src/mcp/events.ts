import { EventsError, EventsExtension } from '@modelcontextprotocol/server/ext/events';
import { z } from 'zod';
import { currentOutage, outageStations, type EquipmentOutage } from '../transit/accessibility/equipment';
import { getCoverages } from '../transit/core/coverage';
import { parseTransitRef } from '../transit/core/refs';
import { matchesAlertSelector, type AlertScope } from '../transit/gtfs/realtime/alert-match';
import type { NormalizedAlert } from '../transit/gtfs/realtime/decode';
import { canonicalJson, sha256 } from '../transit/gtfs/static/shards';
import type { MetroMcpContext } from './context';
import { loadData, readFeed, type OwnedFeedRead, type TransitData } from './tools/global/shared';

const TTL_MS = 30 * 60_000;
const scopeSchema = z.strictObject({
  coverage: z.enum(getCoverages().map(region => region.id)),
  routeRef: z.string().min(1).max(256).optional().describe('Public route ref from find_transit. Omit for the whole region.'),
});
type Scope = z.infer<typeof scopeSchema>;
const freshness = z.enum(['current', 'stale', 'partial', 'unavailable']);
const payloadSchema = scopeSchema.extend({ alerts: freshness, equipment: freshness.or(z.literal('not_offered')) });

function status(parts: OwnedFeedRead<unknown>[]): z.infer<typeof freshness> {
  if (!parts.some(part => part.payload !== null)) return 'unavailable';
  if (parts.some(part => part.payload === null)) return 'partial';
  return parts.some(part => part.freshness !== 'fresh') ? 'stale' : 'current';
}

/** A route can serve both a platform and the parent station named in an alert. */
function lineScope(data: TransitData, routeRef: string) {
  const index = data.indexes.find(index => index.feedId === parseTransitRef(routeRef)?.feed);
  const route = index?.routes.find(route => route.ref === routeRef);
  if (!index || !route) throw new EventsError('invalidParams', 'Use a known public routeRef from find_transit.');
  const stations = new Set<string>(), stopIds = new Set<string>();
  for (const stop of index.stops) {
    if (!index.stopRoutes[stop.ref]?.includes(route.ref)) continue;
    stations.add(stop.parentStationRef ?? stop.ref);
    stopIds.add(stop.providerId);
    if (stop.parentStationRef) stopIds.add(parseTransitRef(stop.parentStationRef)!.id);
  }
  const scope: AlertScope = { feedId: index.feedId, agencyId: parseTransitRef(route.agencyRef)!.id,
    routeId: route.providerId, routeType: route.routeType, stopIds };
  return { scope, index, stations };
}

function alertKey(alert: NormalizedAlert, now: number, scope?: AlertScope) {
  // This is an invalidation hint. Cover both directions and include possible trip-only
  // matches without decoding a whole day of timetable shards on every poll.
  if (scope && alert.selectors.length && !alert.selectors.some(({ agencyId, routeId, routeType, stopId, trip }) =>
    matchesAlertSelector({ agencyId, routeId: routeId ?? trip?.routeId, routeType, stopId }, scope))) return [];
  const periods = alert.activePeriods ?? [];
  const active = (end: number) => !periods.length || periods.some(p => (p.start ?? -Infinity) <= end && (p.end ?? Infinity) > now);
  if (!active(now + 86400)) return [];
  return [canonicalJson([alert, active(now)])];
}

async function snapshot(context: MetroMcpContext, args: Scope, now: number, signal: AbortSignal) {
  const ref = args.routeRef && parseTransitRef(args.routeRef);
  if (args.routeRef && (!ref || ref.kind !== 'route' || ref.coverage !== args.coverage)) {
    throw new EventsError('invalidParams', 'Use a routeRef in the requested coverage.');
  }
  const data = await loadData(context, args.coverage, signal);
  if (!data) return { data: { coverage: args.coverage, alerts: 'unavailable', equipment: 'unavailable' } as const };
  const line = args.routeRef ? lineScope(data, args.routeRef) : undefined;
  const feeds = line ? [line.scope.feedId] : undefined;
  const offersEquipment = data.coverage.feeds.some(feed => (!feeds || feeds.includes(feed.id))
    && feed.realtime.some(source => source.kind === 'equipment_outages'));
  const [alerts, equipment] = await Promise.all([
    readFeed<NormalizedAlert>(context, data, 'service_alerts', now, signal, [], feeds),
    readFeed<EquipmentOutage>(context, data, 'equipment_outages', now, signal, [], feeds),
  ]);
  signal.throwIfAborted();
  // Ignore ingestion clocks and row order. A correction under the same agency ID,
  // an alert becoming active, and loss of any source are all meaningful changes.
  return {
    data: { ...args, alerts: status(alerts.parts), equipment: offersEquipment ? status(equipment.parts) : 'not_offered' as const },
    alerts: alerts.parts.map(part => [part.feedId, status([part]), part.payload?.flatMap(row => alertKey(row, now, line?.scope)).sort()]),
    equipment: equipment.parts.map(part => [part.feedId, status([part]), part.payload?.flatMap(row => {
      const active = currentOutage(row, now);
      if (!active && !(row.upcoming && row.sinceSeconds !== null && row.sinceSeconds <= now + 86400)) return [];
      if (line && !outageStations(row, line.index).some(ref => line.stations.has(ref))) return [];
      return [canonicalJson([row, active])];
    }).sort()]),
  };
}

const digest = (value: unknown) => sha256(new TextEncoder().encode(canonicalJson(value)));

/** The cursor is a comparison point for public data, never a credential or a stored watch.
 * One net change fits every maxEvents. An intervening change that reverted is invisible. */
export function createTransitEvents({ env, era }: MetroMcpContext): EventsExtension {
  const events = new EventsExtension({ pollSubscriptionTtlMs: TTL_MS, defaultNextPollMs: 120_000 });
  events.registerEvent('transit.service_changed', {
    description: 'Public alert, equipment or freshness changes since the previous poll. Includes possible line matches. Read get_service_status initially and after a change or gap. Only net changes are visible. Stop polling to cancel. Cursors expire after 30 minutes.',
    delivery: { push: false, webhook: false },
    inputSchema: scopeSchema,
    payloadSchema,
    async check({ signal, maxAgeMs }, args, cursor) {
      const now = Date.now();
      const latest = await snapshot({ env, era }, args, now / 1000, signal);
      const [scope, state] = await Promise.all([digest(args), digest(latest)]);
      const next = (position: string) => `v1.${now}.${scope}.${state}.${position}`;
      const previous = cursor?.match(/^v1\.(\d{13})\.([a-f0-9]{64})\.([a-f0-9]{64})\.([a-f0-9]{64})$/);
      const age = now - Number(previous?.[1]);
      if (!previous || previous[2] !== scope || age < 0 || age >= TTL_MS || (maxAgeMs !== undefined && age > maxAgeMs)) {
        return { cursor: next(state), events: [], truncated: cursor !== null };
      }
      // Quiet polls renew the TTL without changing the last event's identity.
      // Chain changes so a second outage after a recovery is a distinct event.
      const position = previous[4]!;
      if (previous[3] === state) return { cursor: next(position), events: [] };
      const eventId = await digest([position, state]);
      return { cursor: next(eventId), events: [{ eventId, timestamp: new Date(now).toISOString(), data: latest.data }] };
    },
  });
  return events;
}
