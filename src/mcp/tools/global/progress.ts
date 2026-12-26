import { acceptedContent, CLIENT_CAPABILITIES_META_KEY, inputRequired, inputResponse, type RequestStateCodec, type ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { MetroMcpContext, MetroRequestState } from '../../context';
import { canonicalJson, sha256 } from '../../../transit/gtfs/static/shards';
import { TransitToolError } from './shared';
import type { Planned } from './plan';

export const progressSchema = z.discriminatedUnion('stage', [
  z.strictObject({ stage: z.literal('not_started') }),
  z.strictObject({ stage: z.literal('on_board'), legIndex: z.number().int().min(0).max(99) }),
  z.strictObject({ stage: z.literal('at_stop'), legIndex: z.number().int().min(0).max(99) }),
]);
export type Progress = z.infer<typeof progressSchema>;

/** Only recovery requires a rider's location. Keep it out of signed request state.
 * All other hosts get a conversational needsProgress result. */
export async function confirmProgress(context: MetroMcpContext, handler: ServerContext, codec: RequestStateCodec<MetroRequestState>,
  itinerary: Planned | undefined, recover?: boolean, progress?: Progress) {
  const state = handler.mcpReq.requestState<MetroRequestState>();
  const capabilities = (handler.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY];
  const supported = context.era === 'modern' && z.object({ elicitation: z.object({ form: z.object({}) }) }).safeParse(capabilities).success;
  if (!itinerary || !recover || progress || !supported) {
    if (state) throw new TransitToolError('INVALID_ARGUMENTS');
    return { progress };
  }
  const digest = await sha256(new TextEncoder().encode(canonicalJson(itinerary)));
  const choices = new Map<string, Progress>([['not_started', { stage: 'not_started' }]]);
  const labels = ['not_started = at the origin'];
  for (const [legIndex, leg] of itinerary.legs.entries()) {
    if (leg.kind !== 'transit' || leg.continuation) continue;
    choices.set('at_stop_' + legIndex, { stage: 'at_stop', legIndex });
    choices.set('on_board_' + legIndex, { stage: 'on_board', legIndex });
    labels.push(`at_stop_${legIndex} / on_board_${legIndex} = at platform / riding the ${leg.departureTime.slice(11, 16)} departure`);
  }
  const schema = z.object({ position: z.enum([...choices.keys()] as [string, ...string[]]).describe(labels.join('. ')) });
  if (!state) return { request: inputRequired({
    inputRequests: { progress: inputRequired.elicit({ message: 'Where are you on this trip? This determines which connections can still work.', requestedSchema: schema }) },
    requestState: await codec.mint({ phase: 'progress', tool: 'get_service_status', digest }, handler),
  }) };
  if (state.phase !== 'progress' || state.digest !== digest) throw new TransitToolError('INVALID_ARGUMENTS');
  const responses = handler.mcpReq.inputResponses;
  const answer = inputResponse(responses, 'progress');
  if (answer.kind !== 'elicit' || answer.action !== 'accept') throw new TransitToolError('INVALID_ARGUMENTS', [], 'Progress confirmation declined or cancelled. No recovery attempted.');
  const accepted = acceptedContent(responses, 'progress', schema);
  if (!accepted || !choices.has(accepted.position)) throw new TransitToolError('INVALID_ARGUMENTS');
  return { progress: choices.get(accepted.position)! };
}
