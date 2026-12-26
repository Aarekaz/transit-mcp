import { createExecutionContext, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';

import worker from '../../src/index';
import { compileSchedule } from '../../src/transit/gtfs/static/compiler';
import { StaticArtifactStore } from '../../src/transit/gtfs/realtime/snapshot-store';
import { SFBAY_COVERAGE } from '../../src/regions/sfbay';
import { corpus, corpusRef, sfBayCorpusFixture } from '../helpers/sfbay-corpus';

import {
  legacyMcpRequest,
  modernEnvelope,
  modernMcpRequest,
  readMcpResponse,
  TEST_ORIGIN,
} from '../helpers/mcp-request';
import {
  EXPECTED_PROMPT_NAMES,
  EXPECTED_RESOURCE_NAMES,
  EXPECTED_SERVER_INFO,
  EXPECTED_TOOL_NAMES,
  EXPECTED_CATALOG_TOOL_NAMES,
  TRANSIT_BOARD_MIME,
  TRANSIT_BOARD_RESOURCE_CONTRACT,
  TRANSIT_BOARD_RESOURCE_META,
  TRANSIT_BOARD_TOOL_META,
  TRANSIT_BOARD_URI,
} from '../fixtures/mcp-contracts';

const RATE_LIMIT_PERIOD_MS = 10_000;
const RATE_LIMIT_EPOCH_SAFETY_MS = 1_000;
const RATE_LIMIT_HEARTBEAT_MS = 250;
const MCP_REQUEST_BODY_LIMIT_BYTES = 1024 * 1024;
let nextTestClient = 1;
function workerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const pathname = new URL(request.url).pathname;
  if (
    request.method === 'POST'
    && (pathname === '/mcp' || pathname === '/sse')
    && !request.headers.has('CF-Connecting-IP')
  ) {
    request.headers.set('CF-Connecting-IP', `198.51.100.${nextTestClient++}`);
  }
  return SELF.fetch(request);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function paddedModernDiscoverRequest(path: '/mcp' | '/sse', byteLength: number): Request {
  const canary = 'metro-task6-oversized-body-canary';
  const envelope = JSON.stringify(modernEnvelope('server/discover', { canary }));
  if (envelope.length > byteLength) throw new Error('requested body is too small');
  const body = envelope + ' '.repeat(byteLength - envelope.length);
  return new Request(`${TEST_ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      Host: 'metro-mcp.anuragd.me',
      'Content-Type': 'application/json',
      'Content-Length': String(byteLength),
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'server/discover',
    },
    body,
  });
}

async function waitUntilWithPublicHeartbeats(targetTime: number): Promise<void> {
  while (Date.now() < targetTime) {
    const response = await workerFetch(`${TEST_ORIGIN}/info`, {
      headers: { Host: 'metro-mcp.anuragd.me' },
    });
    expect(response.status).toBe(200);
    await sleep(Math.min(RATE_LIMIT_HEARTBEAT_MS, Math.max(0, targetTime - Date.now())));
  }
}

async function enterFreshRateLimitEpoch(): Promise<number> {
  while (true) {
    const now = Date.now();
    const currentEpoch = Math.floor(now / RATE_LIMIT_PERIOD_MS);
    const remaining = RATE_LIMIT_PERIOD_MS - (now % RATE_LIMIT_PERIOD_MS);
    if (remaining >= RATE_LIMIT_EPOCH_SAFETY_MS) {
      return currentEpoch;
    }
    const nextEpochAt = now - (now % RATE_LIMIT_PERIOD_MS) + RATE_LIMIT_PERIOD_MS;
    await waitUntilWithPublicHeartbeats(nextEpochAt + 25);
    const enteredAt = Date.now();
    const enteredRemaining = RATE_LIMIT_PERIOD_MS - (enteredAt % RATE_LIMIT_PERIOD_MS);
    if (enteredRemaining >= RATE_LIMIT_EPOCH_SAFETY_MS) {
      return Math.floor(enteredAt / RATE_LIMIT_PERIOD_MS);
    }
  }
}

function record(value: unknown): Record<string, unknown> {
  expect(value).toBeTypeOf('object');
  expect(value).not.toBeNull();
  return value as Record<string, unknown>;
}

function onlyResult(messages: unknown[]): Record<string, unknown> {
  expect(messages).toHaveLength(1);
  return record(record(messages[0]).result);
}

function failUnmatchedFetch(): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    throw new Error(`Unmatched outbound request: ${new Request(input).url}`);
  });
}

beforeEach(() => {
  failUnmatchedFetch();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('assembled MCP Worker', () => {
  it('resolves reviewed SF names and validates a synthetic airport journey through the assembled Worker', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(corpus.now));
    const fixture = await sfBayCorpusFixture('scheduled', env.TRANSIT_ARTIFACTS);
    const sfEnv = { ...env, SFBAY_MODE: 'on' as const, REGION_FEED_HUB: fixture.hub };
    const request = async (name: string, args: Record<string, unknown>, mode: 'on' | 'dark' = 'on') => {
      const response = await worker.fetch(await modernMcpRequest('tools/call', { name, arguments: args }, {
        headers: { 'CF-Connecting-IP': `203.0.113.${nextTestClient++}` },
      }), { ...sfEnv, SFBAY_MODE: mode }, createExecutionContext());
      expect(response.status).toBe(200);
      return onlyResult(await readMcpResponse(response));
    };
    for (const query of ['SF', 'San Francisco', 'Bay Area']) {
      const found = await request('find_transit', { query });
      expect(record(found.structuredContent).coverages).toMatchObject([{ id: 'sfbay', available: true }]);
    }
    expect(record((await request('find_transit', { query: 'SFO' })).structuredContent).candidates)
      .toMatchObject([{ providerId: 'syn_airport_rail', name: 'San Francisco International Airport' }]);
    const planArgs = { coverage: 'SF', origin: { query: 'Pier 39' }, destination: { query: 'SFO' }, departAt: corpus.now, maxWalkMetres: 100 };
    const planned = await request('plan_trip', planArgs);
    expect(record(planned.structuredContent).itineraries).toMatchObject([{
      arrivalTime: '2026-10-19T09:45:00-07:00', transfers: 1,
      legs: [
        { kind: 'transit', tripRef: corpusRef('trip', 'syn_muni_trip'), mode: 'tram', validatorOutcome: 'valid' },
        { kind: 'walk', pathwayId: 'syn_emb_path', validatorOutcome: 'valid' },
        { kind: 'transit', tripRef: corpusRef('trip', 'syn_bart_air_trip'), mode: 'subway', validatorOutcome: 'valid' },
      ],
    }]);
    const compact = record((await request('plan_trip', { ...planArgs, detail: 'compact' })).structuredContent);
    const option = record((compact.options as unknown[])[0]);
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(planned.structuredContent).length);
    expect(option.steps).toHaveLength(3);
    const recheck = record((await request('get_service_status', { recheckRef: option.recheckRef, progress: { stage: 'not_started' } })).structuredContent);
    expect(recheck).toMatchObject({ journeyValid: true, recheck: { outcome: 'valid', remainingBoardings: [{ legIndex: 0 }, { legIndex: 2 }] } });
    // The same populated artifact must remain inaccessible with production's dark mode.
    for (const [name, args, collection] of [
      ['find_transit', { query: 'SFO' }, 'candidates'],
      ['plan_trip', planArgs, 'itineraries'],
      ['get_departures', { stopRef: corpusRef('stop', 'syn_pier') }, 'departures'],
      ['get_service_status', { coverage: 'SF' }, 'alerts'],
      ['get_vehicle_status', { ref: corpusRef('route', 'syn_muni_route') }, 'vehicles'],
    ] as const) {
      const hidden = record((await request(name, args, 'dark')).structuredContent);
      expect(hidden.status).toBe('unavailable');
      expect(hidden[collection]).toEqual([]);
    }
  });

  it('simulates Bay Area tool discovery and a station search through the MCP wire', async () => {
    const artifact = await compileSchedule({ coverage: SFBAY_COVERAGE, feedId: 'sf511',
      window: { startDate: '20260101', endDate: '20261231' }, source: { url: 'https://511.org/open-data/transit', retrievedAt: '2026-10-18T00:00:00Z' },
      files: {
        'agency.txt': 'agency_id,agency_name,agency_url,agency_timezone\nA,BART,https://bart.gov,America/Los_Angeles\n',
        'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\nS1,Montgomery Street,37.789,-122.401\nS2,Montgomery Street,37.789,-122.401\n',
        'routes.txt': 'route_id,agency_id,route_short_name,route_long_name,route_type\nBART,A,Yellow,Antioch-SFO,2\n',
        'trips.txt': 'route_id,service_id,trip_id\nBART,D,T\n',
        'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nT,08:00:00,08:00:00,S1,1\n',
        'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nD,1,1,1,1,1,1,1,20260101,20261231\n',
      } });
    await env.TRANSIT_ARTIFACTS!.put(artifact.manifest.discoveries[0]!.key, artifact.discoveryBytes);
    await env.TRANSIT_ARTIFACTS!.put(artifact.manifest.places![0]!.key, artifact.placesBytes);
    await env.TRANSIT_ARTIFACTS!.put(artifact.manifest.shards[0]!.key, artifact.shardBytes);
    await new StaticArtifactStore(env.TRANSIT_ARTIFACTS!).publish(artifact.manifest);
    const sfEnv = { ...env, SFBAY_MODE: 'on' as const };
    const context = createExecutionContext();

    const listResponse = await worker.fetch(await modernMcpRequest('tools/list', {}, {
      headers: { 'CF-Connecting-IP': '198.51.100.240' },
    }), sfEnv, context);
    const listed = onlyResult(await readMcpResponse(listResponse));
    expect((listed.tools as Array<{ name: string }>).map(tool => tool.name)).toEqual(
      EXPECTED_CATALOG_TOOL_NAMES,
    );

    const callResponse = await worker.fetch(await modernMcpRequest('tools/call', {
      name: 'find_transit',
      arguments: { query: 'montgomery', coverage: 'sfbay', limit: 5 },
    }, {
      headers: { 'CF-Connecting-IP': '198.51.100.240' },
    }), sfEnv, context);
    const called = onlyResult(await readMcpResponse(callResponse));
    expect(called.structuredContent).toMatchObject({
      status: 'scheduled_only',
      candidates: [{ providerId: 'S1', name: 'Montgomery Street', coverage: 'sfbay' }, { providerId: 'S2' }],
      attribution: [{ text: expect.stringContaining('511 SF Bay') }],
    });
    const args = { coverage: 'sfbay', origin: { query: 'Montgomery Street' }, destination: { query: 'Montgomery Street' } };
    const meta = { [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } } };
    const requestOptions = { meta, headers: { 'CF-Connecting-IP': '198.51.100.241' } };
    // Even a client that can show forms gets an answer, never a form of stop IDs.
    const planned = onlyResult(await readMcpResponse(await worker.fetch(await modernMcpRequest('tools/call', { name: 'plan_trip', arguments: args }, requestOptions), sfEnv, context)));
    expect(planned.resultType).not.toBe('input_required');
    expect(planned.requestState).toBeUndefined();
    const stray = await readMcpResponse(await worker.fetch(await modernMcpRequest('tools/call', {
      name: 'plan_trip', arguments: args, requestState: 'v1.not-ours',
      inputResponses: { endpoints: { action: 'accept', content: { origin: 'tr:sfbay:sf511:stop:UzE' } } },
    }, requestOptions), sfEnv, context));
    expect(stray[0]).toMatchObject({ error: { code: -32602 } });
  });

  it('serves anonymous modern server/discover without an authentication challenge', async () => {
    const response = await workerFetch(await modernMcpRequest('server/discover'));

    expect(response.status).toBe(200);
    expect(response.headers.has('www-authenticate')).toBe(false);
  });

  it.each(['/mcp', '/sse'] as const)(
    'rejects a body above 1 MiB through the shared %s handler without logging its canary',
    async path => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      const response = await workerFetch(paddedModernDiscoverRequest(
        path,
        MCP_REQUEST_BODY_LIMIT_BYTES + 1,
      ));

      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'MCP request body exceeds 1048576-byte limit' },
        id: null,
      });
      expect(String(info.mock.calls[0]?.[0]))
        .not.toContain('metro-task6-oversized-body-canary');
    },
  );

  it('admits a legitimate modern request exactly at the 1 MiB boundary', async () => {
    const response = await workerFetch(paddedModernDiscoverRequest(
      '/mcp',
      MCP_REQUEST_BODY_LIMIT_BYTES,
    ));

    expect(response.status).toBe(200);
  });

  it('serves modern server/discover without initialize', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const response = await workerFetch(await modernMcpRequest('server/discover'));
    const messages = await readMcpResponse(response);

    expect(response.status).toBe(200);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        resultType: 'complete',
        ttlMs: 86_400_000,
        cacheScope: 'public',
        supportedVersions: ['2026-07-28'],
        capabilities: {
          extensions: {
            'io.modelcontextprotocol/ui': {
              mimeTypes: [TRANSIT_BOARD_MIME],
            },
          },
          tools: {},
          prompts: {},
          resources: {},
        },
      },
    });
  });

  it('exposes 13 legacy and 5 global tools, 4 transit templates, the skill template and 3 prompts with modern cache hints', async () => {
    const [toolsResponse, resourcesResponse, promptsResponse] = await Promise.all([
      workerFetch(await modernMcpRequest('tools/list')),
      workerFetch(await modernMcpRequest('resources/templates/list')),
      workerFetch(await modernMcpRequest('prompts/list')),
    ]);

    const tools = onlyResult(await readMcpResponse(toolsResponse));
    const resources = onlyResult(await readMcpResponse(resourcesResponse));
    const prompts = onlyResult(await readMcpResponse(promptsResponse));

    expect((tools.tools as Array<{ name: string }>).map(tool => tool.name))
      .toEqual(EXPECTED_CATALOG_TOOL_NAMES);
    for (const tool of (tools.tools as Array<{ _meta?: unknown }>).slice(0, EXPECTED_TOOL_NAMES.length)) {
      expect(tool._meta).toEqual(TRANSIT_BOARD_TOOL_META);
    }
    expect((resources.resourceTemplates as Array<{ name: string }>).map(item => item.name))
      .toEqual(['io.modelcontextprotocol/skills', ...EXPECTED_RESOURCE_NAMES, 'entity']);
    expect((prompts.prompts as Array<{ name: string }>).map(prompt => prompt.name))
      .toEqual(EXPECTED_PROMPT_NAMES);
    for (const result of [tools, resources, prompts]) {
      expect(result).toMatchObject({
        resultType: 'complete',
        ttlMs: 86_400_000,
        cacheScope: 'public',
      });
    }
  });

  it('lists and reads the committed Transit Board asset through anonymous MCP', async () => {
    const publicAssetResponse = await workerFetch(`${TEST_ORIGIN}/apps/transit-board.html`, {
      headers: { Host: 'metro-mcp.anuragd.me' },
    });
    const [listResponse, readResponse] = await Promise.all([
      workerFetch(await modernMcpRequest('resources/list')),
      workerFetch(await modernMcpRequest('resources/read', { uri: TRANSIT_BOARD_URI })),
    ]);
    const listed = onlyResult(await readMcpResponse(listResponse));
    const read = onlyResult(await readMcpResponse(readResponse));
    const publicHtml = await publicAssetResponse.text();

    expect(publicAssetResponse.status).toBe(200);
    expect(publicHtml).toMatch(/^<!doctype html>/i);
    expect(new TextEncoder().encode(publicHtml).byteLength).toBeLessThanOrEqual(1_048_576);
    expect((listed.resources as unknown[])[0]).toEqual({
      uri: TRANSIT_BOARD_URI,
      name: TRANSIT_BOARD_RESOURCE_CONTRACT.name,
      mimeType: TRANSIT_BOARD_MIME,
      _meta: TRANSIT_BOARD_RESOURCE_META,
    });
    expect(read).toEqual({
      resultType: 'complete',
      ttlMs: 86_400_000,
      cacheScope: 'public',
      _meta: {
        'io.modelcontextprotocol/serverInfo': EXPECTED_SERVER_INFO,
      },
      contents: [{
        uri: TRANSIT_BOARD_URI,
        mimeType: TRANSIT_BOARD_MIME,
        text: publicHtml,
        _meta: TRANSIT_BOARD_RESOURCE_META,
      }],
    });
  });

  it('serves Transit Board resource reads without a token', async () => {
    const request = new Request(`${TEST_ORIGIN}/mcp`, {
      method: 'POST',
      headers: {
        Host: 'metro-mcp.anuragd.me',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'resources/read',
        'Mcp-Name': TRANSIT_BOARD_URI,
      },
      body: JSON.stringify(modernEnvelope('resources/read', { uri: TRANSIT_BOARD_URI })),
    });

    const response = await workerFetch(request);

    expect(response.status).toBe(200);
    expect(response.headers.has('www-authenticate')).toBe(false);
  });

  it('serves representative modern tool, resource, and prompt calls', async () => {
    const [toolResponse, resourceResponse, promptResponse] = await Promise.all([
      workerFetch(await modernMcpRequest('tools/call', {
        name: 'search_stations',
        arguments: { city: 'nyc', query: 'Times Sq' },
      })),
      workerFetch(await modernMcpRequest('resources/read', {
        uri: 'transit://stations/nyc/127',
      })),
      workerFetch(await modernMcpRequest('prompts/get', {
        name: 'service-briefing',
        arguments: { city: 'dc' },
      })),
    ]);

    const tool = onlyResult(await readMcpResponse(toolResponse));
    const resource = onlyResult(await readMcpResponse(resourceResponse));
    const prompt = onlyResult(await readMcpResponse(promptResponse));

    expect(tool).toMatchObject({
      resultType: 'complete',
      structuredContent: { city: 'nyc', query: 'Times Sq' },
    });
    const structuredContent = record(tool.structuredContent);
    expect(tool.content).toEqual([{
      type: 'text',
      text: JSON.stringify(structuredContent),
    }]);
    expect(tool).not.toHaveProperty('ttlMs');
    expect(resource).toMatchObject({
      resultType: 'complete',
      ttlMs: 86_400_000,
      cacheScope: 'public',
    });
    expect(record((resource.contents as unknown[])[0])).toMatchObject({
      uri: 'transit://stations/nyc/127',
      mimeType: 'application/json',
    });
    expect(prompt).toMatchObject({ resultType: 'complete' });
    expect(prompt).not.toHaveProperty('ttlMs');
  });

  it('completes modern ambiguous-station MRTR through the assembled Worker', async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = new Request(input);
      if (request.url.startsWith('https://api-endpoint.mta.info/')) {
        // A complete empty board requires a successful, valid feed. Failures are
        // errors and are covered separately by provider completeness regressions.
        return new Response(GtfsRealtimeBindings.transit_realtime.FeedMessage.encode({
          header: { gtfsRealtimeVersion: '1.0', timestamp: 1792339200 }, entity: [],
        }).finish());
      }
      throw new Error(`Unmatched outbound request: ${request.url}`);
    });

    const arguments_ = { city: 'nyc', stationName: 'Times Sq' };
    const mrtrMeta = {
      [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } },
    };
    const ambiguousResponse = await workerFetch(await modernMcpRequest('tools/call', {
      name: 'get_station_predictions',
      arguments: arguments_,
    }, { meta: mrtrMeta }));
    const ambiguousMessages = await readMcpResponse(ambiguousResponse);
    expect(ambiguousResponse.status, JSON.stringify(ambiguousMessages)).toBe(200);
    const ambiguous = onlyResult(ambiguousMessages);
    const inputRequests = record(ambiguous.inputRequests);
    const stationRequest = record(inputRequests.station);
    const stationParams = record(stationRequest.params);
    const requestedSchema = record(stationParams.requestedSchema);
    const stationProperty = record(record(requestedSchema.properties).stationId);

    expect(ambiguous).toMatchObject({ resultType: 'input_required' });
    expect(ambiguous.requestState).toMatch(/^v1\./);
    expect(stationRequest.method).toBe('elicitation/create');
    expect(stationParams.message).toBe('Multiple stations match "Times Sq". Choose one.');
    expect(stationProperty.enum).toEqual(['127', '725', '902', 'R16']);

    const completionResponse = await workerFetch(await modernMcpRequest('tools/call', {
      name: 'get_station_predictions',
      arguments: arguments_,
      inputResponses: {
        station: { action: 'accept', content: { stationId: '127' } },
      },
      requestState: ambiguous.requestState,
    }, { id: 2, meta: mrtrMeta }));
    const completionMessages = await readMcpResponse(completionResponse);
    expect(completionResponse.status, JSON.stringify(completionMessages)).toBe(200);
    const completion = onlyResult(completionMessages);
    const structuredContent = {
      city: 'nyc',
      station: '127',
      predictions: [],
    };

    expect(completion).toEqual({
      resultType: 'complete',
      structuredContent,
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      _meta: {
        'io.modelcontextprotocol/serverInfo': EXPECTED_SERVER_INFO,
      },
    });
  });

  it('keeps ordinary 2025 stateless list/call behavior and legacy ambiguity guidance', async () => {
    const [listResponse, callResponse, ambiguousResponse] = await Promise.all([
      workerFetch(await legacyMcpRequest('tools/list')),
      workerFetch(await legacyMcpRequest('tools/call', {
        name: 'search_stations',
        arguments: { city: 'nyc', query: 'Times Sq' },
      })),
      workerFetch(await legacyMcpRequest('tools/call', {
        name: 'get_station_predictions',
        arguments: { city: 'nyc', stationName: 'Broadway' },
      })),
    ]);

    const list = onlyResult(await readMcpResponse(listResponse));
    const call = onlyResult(await readMcpResponse(callResponse));
    const ambiguous = onlyResult(await readMcpResponse(ambiguousResponse));
    expect((list.tools as Array<{ name: string }>).map(tool => tool.name))
      .toEqual(EXPECTED_CATALOG_TOOL_NAMES);
    for (const tool of (list.tools as Array<{ _meta?: unknown }>).slice(0, EXPECTED_TOOL_NAMES.length)) {
      expect(tool._meta).toEqual(TRANSIT_BOARD_TOOL_META);
    }
    expect(call).toMatchObject({ structuredContent: { city: 'nyc', query: 'Times Sq' } });
    expect(call.content).toEqual([{
      type: 'text',
      text: JSON.stringify(record(call.structuredContent)),
    }]);
    expect(ambiguous).toMatchObject({ isError: true });
    expect(JSON.stringify(ambiguous)).toContain('please call get_station_predictions again');
  });

  it('keeps /sse as an exact POST alias and rejects unsupported MCP methods before dispatch', async () => {
    const aliasResponse = await workerFetch(await modernMcpRequest(
      'server/discover',
      {},
      { path: '/sse' },
    ));
    expect(aliasResponse.status).toBe(200);

    for (const [path, method] of [
      ['/mcp', 'GET'],
      ['/mcp', 'DELETE'],
      ['/mcp/', 'POST'],
      ['/mcp/tools', 'POST'],
      ['/sse', 'GET'],
      ['/sse', 'DELETE'],
      ['/sse/', 'POST'],
      ['/sse/events', 'POST'],
    ] as const) {
      const response = await workerFetch(`${TEST_ORIGIN}${path}`, {
        method,
        headers: { Host: 'metro-mcp.anuragd.me' },
      });
      expect(response.status, `${method} ${path}`).toBe(405);
      expect(response.headers.get('allow')).toBe('POST, OPTIONS');
    }
  });

  it('does not create an authentication path for query-string credentials', async () => {
    for (const query of ['access_token=not-a-token', 'token=not-a-token']) {
      const request = await modernMcpRequest('server/discover');
      const url = new URL(request.url);
      url.search = query;
      const response = await workerFetch(new Request(url, request));
      expect(response.status).toBe(200);
      expect(response.headers.has('www-authenticate')).toBe(false);
    }
  });

  it('returns SDK-defined errors for version, method, and name mismatches', async () => {
    const cases = [
      new Request(`${TEST_ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          Host: 'metro-mcp.anuragd.me',
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'MCP-Protocol-Version': '2026-07-28',
          'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      }),
      new Request(`${TEST_ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          Host: 'metro-mcp.anuragd.me',
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'MCP-Protocol-Version': '2025-11-25',
          'Mcp-Method': 'tools/list',
        },
        body: JSON.stringify(modernEnvelope('tools/list')),
      }),
      await modernMcpRequest('tools/list'),
      await modernMcpRequest('tools/call', {
        name: 'search_stations',
        arguments: { city: 'nyc', query: 'Times Sq' },
      }),
    ];
    cases[2]!.headers.set('Mcp-Method', 'prompts/list');
    cases[3]!.headers.set('Mcp-Name', 'wrong_tool');

    const responses = await Promise.all(cases.map(request => workerFetch(request)));
    for (const response of responses) {
      expect(response.status).toBe(400);
    }
    expect(record(await responses[0]!.json()).error).toMatchObject({ code: -32602 });
    for (const response of responses.slice(1)) {
      expect(record(await response.json()).error).toMatchObject({ code: -32020 });
    }
  });

  it('rejects modern metadata when the protocol version mirror header is missing', async () => {
    const request = await modernMcpRequest('server/discover');
    request.headers.delete('MCP-Protocol-Version');

    const response = await workerFetch(request);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32020 },
    });
  });

  it('keeps ordinary 2025 stateless requests headerless', async () => {
    const request = await legacyMcpRequest('tools/list');
    expect(request.headers.has('MCP-Protocol-Version')).toBe(false);

    const response = await workerFetch(request);

    expect(response.status).toBe(200);
    const result = onlyResult(await readMcpResponse(response));
    expect((result.tools as Array<{ name: string }>).map(tool => tool.name))
      .toEqual(EXPECTED_CATALOG_TOOL_NAMES);
  });

  it('enforces Host and browser Origin while allowing Origin-less desktop requests', async () => {
    const allowed = await workerFetch(await modernMcpRequest('server/discover', {}, {
      headers: { Origin: TEST_ORIGIN },
    }));
    const desktop = await workerFetch(await modernMcpRequest('server/discover'));
    const badOrigin = await workerFetch(await modernMcpRequest('server/discover', {}, {
      headers: { Origin: 'https://attacker.example' },
    }));
    const malformedOrigin = await workerFetch(await modernMcpRequest('server/discover', {}, {
      headers: { Origin: 'not a url' },
    }));
    const badHostRequest = await modernMcpRequest('server/discover');
    badHostRequest.headers.set('Host', 'attacker.example');
    const badHost = await workerFetch(badHostRequest);
    const insecureRequest = await modernMcpRequest('server/discover');
    const insecureUrl = new URL(insecureRequest.url);
    insecureUrl.protocol = 'http:';
    const insecureOrigin = await workerFetch(new Request(insecureUrl, insecureRequest));

    expect(allowed.status).toBe(200);
    expect(desktop.status).toBe(200);
    expect(badOrigin.status).toBe(403);
    expect(malformedOrigin.status).toBe(403);
    expect(badHost.status).toBe(403);
    expect(insecureOrigin.status).toBe(403);
  });

  it('accepts every allowlisted custom domain and rejects unknown hosts', async () => {
    async function viaHost(hostname: string, origin?: string): Promise<Response> {
      const template = await modernMcpRequest('server/discover');
      const request = new Request(`https://${hostname}/mcp`, template);
      request.headers.set('Host', hostname);
      if (origin) request.headers.set('Origin', origin);
      return workerFetch(request);
    }

    for (const hostname of ['transitmcp.com', 'metro-mcp.anuragd.me']) {
      const response = await viaHost(hostname, `https://${hostname}`);
      expect(response.status, hostname).toBe(200);
    }
    expect((await viaHost('attacker.example')).status).toBe(403);
    expect((await viaHost('transitmcp.com', 'https://attacker.example')).status).toBe(403);
  });

  it('serves canonical preflight without consuming an authentication boundary', async () => {
    const response = await workerFetch(`${TEST_ORIGIN}/mcp`, {
      method: 'OPTIONS',
      headers: {
        Host: 'metro-mcp.anuragd.me',
        Origin: TEST_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'MCP-Protocol-Version, Mcp-Method, Mcp-Name',
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-methods'))
      .toBe('GET, POST, DELETE, OPTIONS');
    expect(response.headers.has('www-authenticate')).toBe(false);
  });

  it.each([
    ['GET', '/authorize'],
    ['POST', '/authorize/decision'],
    ['GET', '/callback'],
    ['POST', '/token'],
    ['POST', '/register'],
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/oauth-protected-resource'],
    ['GET', '/.well-known/oauth-protected-resource/mcp'],
  ])('returns 404 for former OAuth endpoint %s %s', async (method, pathname) => {
    const response = await workerFetch(`${TEST_ORIGIN}${pathname}`, {
      method,
      headers: { Host: 'metro-mcp.anuragd.me' },
    });

    expect(response.status).toBe(404);
  });

  it('accepts a stale Authorization header as anonymous input', async () => {
    const request = await modernMcpRequest('server/discover', {}, {
      token: 'canary-do-not-log',
    });

    const response = await workerFetch(request);

    expect(response.status).toBe(200);
    expect(response.headers.has('www-authenticate')).toBe(false);
  });

  it('streams request-scoped progress before the final result', async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url === 'https://api.wmata.com/Rail.svc/json/jStations') {
        return Response.json({ Stations: [] });
      }
      throw new Error(`Unmatched outbound request: ${request.url}`);
    });

    const response = await workerFetch(await modernMcpRequest('tools/call', {
      name: 'get_all_stations',
      arguments: { city: 'dc' },
    }, {
      meta: { progressToken: 'progress-1' },
      headers: { Accept: 'text/event-stream' },
    }));
    const messages = await readMcpResponse(response);

    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(messages.map(message => record(message).method ?? 'result')).toEqual([
      'notifications/progress',
      'notifications/progress',
      'result',
    ]);
    expect(record(record(messages[0]).params)).toMatchObject({ progress: 0, total: 2 });
    expect(record(record(messages[1]).params)).toMatchObject({ progress: 1, total: 2 });
  });

  it('aborts mocked upstream when the response stream is cancelled', async () => {
    let upstreamAborted = false;
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== 'https://api.wmata.com/Rail.svc/json/jStations') {
        throw new Error(`Unmatched outbound request: ${request.url}`);
      }
      return new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => {
          upstreamAborted = true;
          reject(request.signal.reason);
        }, { once: true });
      });
    });

    const response = await worker.fetch(await modernMcpRequest('tools/call', {
      name: 'get_all_stations',
      arguments: { city: 'dc' },
    }, {
      meta: { progressToken: 'cancel-progress' },
      headers: { Accept: 'text/event-stream' },
    }), env, createExecutionContext());
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('notifications/progress');
    await reader.cancel('client stopped reading');
    await vi.waitFor(() => expect(upstreamAborted).toBe(true));
  });

  it('enforces and recovers a Workerd limiter quota at the public MCP boundary', async () => {
    const rateLimitKey = '198.51.100.250';
    const request = async () => {
      const next = await modernMcpRequest('server/discover');
      next.headers.set('CF-Connecting-IP', rateLimitKey);
      return workerFetch(next);
    };

    const deniedEpoch = await enterFreshRateLimitEpoch();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await request()).status).toBe(200);
    }
    const denied = await request();
    expect(denied.status).toBe(429);
    expect(Math.floor(Date.now() / RATE_LIMIT_PERIOD_MS)).toBe(deniedEpoch);
    expect(await denied.json()).toEqual({
      jsonrpc: '2.0',
      error: { code: -32029, message: 'Rate limit exceeded' },
      id: null,
    });

    await waitUntilWithPublicHeartbeats((deniedEpoch + 1) * RATE_LIMIT_PERIOD_MS + 25);
    expect(Math.floor(Date.now() / RATE_LIMIT_PERIOD_MS)).toBeGreaterThan(deniedEpoch);
    expect((await request()).status).toBe(200);
  }, 35_000);
});
