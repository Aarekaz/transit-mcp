import type { ServerContext } from '@modelcontextprotocol/server';
import type { MetroMcpContext } from '../../context';
import type { SourceStatus } from '../../../transit/core/results';
import { parseTransitRef } from '../../../transit/core/refs';
import { loadScheduleWindow } from '../../../transit/planner/schedule-index';
import type { Itinerary, ValidationSource } from '../../../transit/planner/types';
import { validateItinerary } from '../../../transit/planner/validator';
import { planForRider, planInput, type Planned } from './plan';
import { scheduleForRoutes, TransitToolError, type TransitData } from './shared';
import type { Progress } from './progress';

type Recovery = { reasons: string[]; alternative?: Planned };
const endpoint = (value: Planned['origin']) => typeof value === 'string' ? { ref: value } : value;

/** A fresh origin search does not know which train the rider arrived on. Rejoin the
 * completed prefix and prove the transfer (including forbidden pairs) before offering it. */
async function validChange(data: TransitData, original: Planned, start: number, option: Planned, source: ValidationSource, signal: AbortSignal) {
  const prior = original.legs.slice(0, start);
  if (!prior.some(leg => leg.kind === 'transit')) return true;
  if (option.legs[0]?.kind !== 'transit' || option.legs[0].from !== original.legs[start]?.from) return false;
  const legs = [...prior, ...option.legs];
  const windowSeconds = original.arriveBy ? Math.ceil((Date.parse(original.arriveBy) - Date.parse(original.departAt)) / 1000)
    : original.requestedWindowSeconds ?? original.windowSeconds;
  const feedIds = [...new Set(legs.flatMap(leg => leg.kind === 'transit' ? [parseTransitRef(leg.tripInstanceRef)!.feed] : []))];
  const schedule = await loadScheduleWindow({ manifest: data.manifest, readShard: data.readObject, instant: original.departAt, windowSeconds, feedIds,
    ...scheduleForRoutes(data, legs.flatMap(leg => leg.kind === 'transit' ? [leg.routeRef] : [])) });
  if (schedule.status === 'unavailable') return false;
  const combined = { ...original, windowSeconds, legs, destination: option.destination, arrivalTime: option.arrivalTime,
    transfers: legs.filter(leg => leg.kind === 'transit' && !leg.continuation).length - 1,
    walkingMetres: legs.reduce((sum, leg) => sum + (leg.kind === 'walk' ? leg.distanceMetres : 0), 0),
    status: legs.every(leg => leg.kind === 'walk' || leg.status === 'realtime') ? 'realtime' : 'scheduled_only' };
  return (await validateItinerary(combined as Itinerary, { ...source, shards: schedule.shards.map(item => item.shard) }, signal)).valid;
}

export async function recoverTrip(context: MetroMcpContext, handler: ServerContext, data: TransitData, original: Planned,
  progress: Progress, source: ValidationSource, sources: SourceStatus[]): Promise<Recovery> {
  if (progress.stage === 'on_board') return { reasons: ['CONFIRM_NEXT_STOP'] };
  const start = progress.stage === 'at_stop' ? progress.legIndex : 0;
  const prior = original.legs.slice(0, start);
  const origin = progress.stage === 'at_stop' ? original.legs[start]!.from : original.requestedOrigin ?? original.origin;
  const from = Math.max(Date.parse(original.departAt), Date.now());
  const until = original.arriveBy ? Date.parse(original.arriveBy) :
    Date.parse(original.departAt) + (original.requestedWindowSeconds ?? original.windowSeconds) * 1000;
  const remainingWindow = Math.floor((until - from) / 1000);
  if (remainingWindow < 1) return { reasons: ['TIME_OUTSIDE_WINDOW'] };
  const request = planInput.safeParse({ origin: endpoint(origin), destination: endpoint(original.requestedDestination ?? original.destination),
    coverage: original.coverageId, routes: original.routes, accessibility: original.accessibility, boardingBufferSeconds: original.boardingBufferSeconds,
    maxTransfers: original.maxTransfers - prior.filter(leg => leg.kind === 'transit' && !leg.continuation).length,
    maxWalkMetres: original.maxWalkMetres - prior.reduce((sum, leg) => sum + (leg.kind === 'walk' ? leg.distanceMetres : 0), 0),
    windowSeconds: remainingWindow, arriveBy: original.arriveBy, departAt: original.arriveBy ? undefined : new Date(from).toISOString() });
  if (!request.success) return { reasons: ['INVALID_ITINERARY'] };
  try {
    const backup = await planForRider(context, request.data, handler, false);
    sources.push(...backup.sources);
    const alternative = backup.itineraries[0];
    if (!alternative) return { reasons: backup.reasons.length ? backup.reasons : ['NO_MATCH'] };
    if (!await validChange(data, original, start, alternative, source, handler.mcpReq.signal)) return { reasons: ['TRANSFER_UNVERIFIED'] };
    return { reasons: backup.reasons, alternative: { ...alternative, boardings: alternative.boardings?.map(row => ({ ...row, sharedWith: [] })) } };
  } catch (error) {
    handler.mcpReq.signal.throwIfAborted();
    return { reasons: [error instanceof TransitToolError ? error.code : 'PLANNING_UNAVAILABLE'] };
  }
}
