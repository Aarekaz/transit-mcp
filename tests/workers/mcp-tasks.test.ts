import { evictDurableObject, runDurableObjectAlarm, runInDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { TASKS_EXTENSION_ID } from '@modelcontextprotocol/server/ext/tasks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { journeyTaskStub } from '../../src/mcp/public-extensions';
import type { Env } from '../../src/types';
import { legacyMcpRequest, modernMcpRequest, readMcpResponse } from '../helpers/mcp-request';

const plan = { name: 'plan_trip', arguments: { origin: { query: 'private-origin-canary' }, destination: { query: 'Dupont Circle' }, coverage: 'dc' } };
const meta = { [CLIENT_CAPABILITIES_META_KEY]: { extensions: { [TASKS_EXTENSION_ID]: {} } } };
const namespace = (env as Env).JOURNEY_TASKS!;
let client = 0;
const headers = () => ({ 'CF-Connecting-IP': `192.0.2.${++client}` });

async function request(method: string, params: Record<string, unknown>, optIn = true) {
  const named = typeof params.taskId === 'string' ? { ...headers(), 'Mcp-Name': params.taskId } : headers();
  const result = await SELF.fetch(await modernMcpRequest(method, params, { headers: named, meta: optIn ? meta : {} }));
  if (method.startsWith('tasks/') || params.name === 'plan_trip') {
    expect(result.headers.get('cache-control')).toBe('private, no-store');
  }
  const [message] = await readMcpResponse(result);
  return message as { result?: { taskId?: string }; error?: { code: number } };
}

async function start() {
  const response = await request('tools/call', plan);
  expect(response).toMatchObject({ result: { resultType: 'task', status: 'working', taskId: expect.stringMatching(/^[a-f0-9]{64}$/), ttlMs: 300_000 } });
  return response.result!.taskId!;
}

afterEach(() => { vi.restoreAllMocks(); });

it('completes public transit prompt arguments without diagnostic fixtures', async () => {
  const complete = (name: string, value: string) => request('completion/complete', {
    ref: { type: 'ref/prompt', name }, argument: { name: 'city', value },
  }, false);
  expect(await complete('commute-planner', 'SF')).toMatchObject({ result: { completion: { values: ['sfbay'] } } });
  expect(await complete('service-briefing', '')).toMatchObject({ result: { completion: { values: ['dc', 'nyc'] } } });
  expect(await complete('service-briefing', 'sf')).toMatchObject({ result: { completion: { values: [] } } });
  expect(await complete('test_prompt_with_arguments', '')).not.toHaveProperty('result.completion.values.0');
});

describe('public planning tasks', () => {
  it('creates a private plan_trip task and retrieves the encrypted result across requests', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    expect(await request('server/discover', {})).toMatchObject({ result: { capabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } } } });
    const taskId = await start();
    const stub = await journeyTaskStub(namespace, taskId);
    await runDurableObjectAlarm(stub);
    await evictDurableObject(stub);
    expect(await request('tasks/get', { taskId })).toMatchObject({
      result: { taskId, status: 'completed', result: { resultType: 'complete', structuredContent: { outcome: 'data_unavailable', itineraries: [] } } },
    });
    const row = await runInDurableObject(stub, async (_, state) => state.storage.get('task'));
    expect(row).toEqual({ status: 'completed', created: expect.any(Number), updated: expect.any(Number),
      payload: { iv: expect.any(Uint8Array), bytes: expect.any(ArrayBuffer) } });
    expect(JSON.stringify(info.mock.calls)).not.toContain(taskId);
    expect(JSON.stringify(info.mock.calls)).not.toContain('private-origin-canary');
    expect(await request('tasks/update', { taskId, inputResponses: {} })).toMatchObject({ result: { resultType: 'complete' } });
    expect(await request('tasks/cancel', { taskId })).toMatchObject({ result: { resultType: 'complete' } });
    expect(await request('tasks/get', { taskId })).toMatchObject({ result: { status: 'completed' } });
  });

  it('keeps ordinary, legacy and unrelated tool calls synchronous', async () => {
    expect(await request('tools/call', plan, false)).toMatchObject({ result: { resultType: 'complete', structuredContent: { itineraries: [] } } });
    expect(await request('tools/call', { name: 'find_transit', arguments: { query: 'DC' } })).toMatchObject({ result: { resultType: 'complete' } });
    const legacy = await SELF.fetch(await legacyMcpRequest('tools/call', plan, { headers: headers() }));
    expect(await readMcpResponse(legacy)).toMatchObject([{ result: { structuredContent: { itineraries: [] } } }]);
    const unsupported = await SELF.fetch(await legacyMcpRequest('tasks/get', { taskId: 'missing' }, { headers: headers() }));
    expect(await readMcpResponse(unsupported)).toMatchObject([{ error: { code: -32601 } }]);
  });

  it('cancels queued work and rejects missing capability, wrong ID and expired records', async () => {
    const taskId = await start();
    expect(await request('tasks/cancel', { taskId })).toMatchObject({ result: { resultType: 'complete' } });
    const stub = await journeyTaskStub(namespace, taskId);
    await runDurableObjectAlarm(stub);
    expect(await request('tasks/get', { taskId })).toMatchObject({ result: { status: 'cancelled' } });
    expect(await request('tasks/get', { taskId }, false)).toMatchObject({ error: { code: -32021 } });
    const wrongId = (taskId.startsWith('0') ? '1' : '0') + taskId.slice(1);
    for (const method of ['tasks/get', 'tasks/cancel', 'tasks/update']) {
      expect(await request(method, { taskId: wrongId, inputResponses: {} })).toMatchObject({ error: { code: -32602 } });
    }
    await runInDurableObject(stub, async (_, state) => {
      const record = await state.storage.get<object>('task');
      expect(record).toEqual({ created: expect.any(Number), updated: expect.any(Number), status: 'cancelled' });
      await state.storage.put('task', { ...record, created: Date.now() - 300_001 });
    });
    expect(await request('tasks/get', { taskId })).toMatchObject({ error: { code: -32602 } });
    const expired = await request('subscriptions/listen', { notifications: { taskIds: [taskId] } });
    expect(JSON.stringify(expired)).not.toContain(taskId);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runInDurableObject(stub, async (_, state) => (await state.storage.list()).size)).toBe(0);
  });

  it('streams acknowledged task IDs, status changes and a complete result over SSE', async () => {
    const taskId = await start();
    const unknown = 'f'.repeat(64);
    const subscription = await modernMcpRequest('subscriptions/listen', {
      notifications: { taskIds: [taskId, unknown, taskId] },
    }, { id: 'watch', headers: headers(), meta });
    const stream = await SELF.fetch(subscription);
    expect(stream.headers.get('cache-control')).toBe('private, no-store, no-transform');
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const _meta = { 'io.modelcontextprotocol/subscriptionId': 'watch' };
    const messages = await readMcpResponse(stream);
    expect(messages[0]).toMatchObject({ method: 'notifications/subscriptions/acknowledged',
      params: { notifications: { taskIds: [taskId] }, _meta } });
    expect(messages.at(-2)).toMatchObject({ method: 'notifications/tasks', params: { taskId, status: 'completed', _meta,
      result: { resultType: 'complete', structuredContent: { itineraries: [] } } } });
    expect(messages.at(-1)).toMatchObject({ id: 'watch', result: { resultType: 'complete', _meta } });
    expect(JSON.stringify(messages)).not.toContain(unknown);
    // The planner can finish before this client opens the stream.
    expect([3, 4]).toContain(messages.length);
    if (messages.length === 4) expect(messages[1]).toMatchObject({ method: 'notifications/tasks', params: { taskId, status: 'working', _meta } });
  });

  it('rejects task subscriptions without the extension or with mismatched routing', async () => {
    const notifications = { taskIds: ['0'.repeat(64)] };
    const missing = await request('subscriptions/listen', { notifications }, false);
    expect(missing).toMatchObject({ error: { code: -32021, data: { requiredCapabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } } } } });
    const invalid = await modernMcpRequest('subscriptions/listen', { notifications }, { meta, headers: headers() });
    invalid.headers.set('Mcp-Method', 'tools/list');
    expect(await readMcpResponse(await SELF.fetch(invalid))).toMatchObject([{ error: { code: -32020 } }]);
    expect(await request('subscriptions/listen', { notifications: { taskIds: [12] } })).toMatchObject({ error: { code: -32602 } });
    expect(await request('subscriptions/listen', { notifications: { taskIds: Array(5).fill('x') } })).toMatchObject({ error: { code: -32602 } });
    const unknown = await SELF.fetch(await modernMcpRequest('subscriptions/listen', { notifications }, { headers: headers(), meta }));
    expect(await readMcpResponse(unknown)).toMatchObject([
      { method: 'notifications/subscriptions/acknowledged', params: { notifications: {} } },
      { id: 1, result: { resultType: 'complete' } },
    ]);
  });

  it('stops a disconnected subscription without cancelling the underlying plan', async () => {
    const taskId = await start();
    const stream = await SELF.fetch(await modernMcpRequest('subscriptions/listen', {
      notifications: { taskIds: [taskId] },
    }, { headers: headers(), meta }));
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('notifications/subscriptions/acknowledged');
    await reader.cancel();
    await runDurableObjectAlarm(await journeyTaskStub(namespace, taskId));
    expect(await request('tasks/get', { taskId })).toMatchObject({ result: { status: 'completed' } });
  });
});
