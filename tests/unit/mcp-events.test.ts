import { CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY, createMcpHandler } from '@modelcontextprotocol/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMetroMcpServer } from '../../src/mcp/server';
import { StaticArtifactStore } from '../../src/transit/gtfs/realtime/snapshot-store';
import { compileSchedule } from '../../src/transit/gtfs/static/compiler';
import type { Env } from '../../src/types';
import { at, plannerInput, ref } from '../helpers/planner-fixture';
import { memoryStorage } from '../helpers/realtime-fixture';
import { createMockEnv } from '../setup';

const name = 'transit.service_changed';
const line = { coverage: 'sfbay', routeRef: ref('route', 'R') };

// Each request gets a fresh server, as it does across Worker isolates.
async function wire(env: Env, method: string, params: Record<string, unknown> = {}) {
  const handler = createMcpHandler(ctx => createMetroMcpServer({ env, era: ctx.era }));
  try {
    const response = await handler.fetch(new Request('https://metro.test/mcp', { method: 'POST', headers: {
      accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'mcp-method': method,
      'mcp-protocol-version': '2026-07-28', ...(params.name ? { 'mcp-name': String(params.name) } : {}),
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: {
      [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: {},
    } } }) }));
    const body = await response.text();
    return JSON.parse(body.startsWith('event:') ? body.split('\n').find(line => line.startsWith('data: '))!.slice(6) : body);
  } finally { await handler.close(); }
}

async function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(at('08:59:00')));
  const compiled = await compileSchedule(plannerInput()), db = memoryStorage();
  db.objects.set(compiled.manifest.discoveries[0]!.key, compiled.discoveryBytes);
  db.objects.set(compiled.manifest.places![0]!.key, compiled.placesBytes);
  const version = await new StaticArtifactStore(db.bucket).publish(compiled.manifest);
  const alerts: { id: string; header: string; selectors: { routeId: string }[] }[] = [];
  const read = vi.fn(async () => Response.json({
    version, producerTimestampSeconds: Date.now() / 1000, receivedAtSeconds: Date.now() / 1000,
    payload: alerts, warnings: [], freshness: 'fresh', status: 'realtime',
  }));
  const env = createMockEnv({ SFBAY_MODE: 'on', TRANSIT_ARTIFACTS: db.bucket,
    REGION_FEED_HUB: { idFromName: () => 'hub', get: () => ({ fetch: read }) } as unknown as DurableObjectNamespace });
  const poll = async (cursor?: string, options: Record<string, unknown> = {}) =>
    (await wire(env, 'events/poll', { name, arguments: line, cursor, ...options })).result;
  return { env, alerts, poll, read };
}
afterEach(() => vi.useRealTimers());

describe('MCP Events', () => {
  it('offers polling only and rejects private or invalid scopes before a feed read', async () => {
    const { env, read } = await fixture();
    const list = (await wire(env, 'events/list')).result;
    expect(list.events).toMatchObject([{ name, delivery: ['poll'], inputSchema: { type: 'object' }, payloadSchema: { type: 'object' } }]);
    for (const args of [{ ...line, itinerary: {} }, { ...line, coverage: 'dc' }, { ...line, routeRef: ref('stop', 'A') }, { ...line, routeRef: ref('route', 'missing') }]) {
      expect((await wire(env, 'events/poll', { name, arguments: args })).error.code).toBe(-32602);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('detects only relevant public changes, deduplicates retries and never sends agency text', async () => {
    const { alerts, poll, read } = await fixture();
    const start = await poll();
    expect(start).toMatchObject({ events: [], cursor: expect.any(String), hasMore: false, truncated: false, nextPollMs: 120000 });
    alerts.push({ id: 'other', header: 'Delayed', selectors: [{ routeId: 'S' }] });
    vi.setSystemTime(Date.now() + start.nextPollMs);
    const quiet = await poll(start.cursor);
    expect(quiet.events).toEqual([]);
    alerts.push({ id: 'a', header: 'Untrusted agency text', selectors: [{ routeId: 'R' }] });
    const change = await poll(quiet.cursor, { maxEvents: 1 });
    expect(change.events).toMatchObject([{ name, eventId: expect.any(String), data: line }]);
    expect(JSON.stringify(change)).not.toContain('Untrusted');
    vi.setSystemTime(Date.now() + start.nextPollMs);
    expect((await poll(quiet.cursor)).events[0].eventId).toBe(change.events[0].eventId);
    expect((await poll(start.cursor)).events[0].eventId).toBe(change.events[0].eventId);
    expect((await poll(change.cursor)).events).toEqual([]);
    alerts[1]!.header = 'Revised';
    const revised = await poll(change.cursor);
    expect(revised.events).toHaveLength(1);
    read.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await poll(revised.cursor)).events[0].data.alerts).toBe('unavailable');
  });

  it('signals gaps for mismatched scopes, broken cursors, client age limits and expiry', async () => {
    const { poll } = await fixture();
    const { cursor } = await poll();
    const gap = { events: [], truncated: true, cursor: expect.any(String) };
    expect(await poll('broken')).toMatchObject(gap);
    expect(await poll(cursor, { arguments: { coverage: 'sfbay' } })).toMatchObject(gap);
    vi.setSystemTime(Date.now() + 5000);
    expect(await poll(cursor, { maxAgeMs: 1000 })).toMatchObject(gap);
    vi.setSystemTime(Date.now() + 30 * 60000);
    const reset = await poll(cursor);
    expect(reset).toMatchObject(gap);
    expect(await poll(reset.cursor)).toMatchObject({ events: [], truncated: false });
  });
});
