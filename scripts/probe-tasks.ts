import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TasksClientExtension, TASKS_EXTENSION_ID } from '@modelcontextprotocol/client/ext/tasks';

// Read-only MCP acceptance check. Never print bearer IDs or journey details.
const base = new URL(process.argv[2] ?? 'http://localhost:8787');
const tasks = new TasksClientExtension();
const client = new Client({ name: 'transit-tasks-probe', version: '1.0.0' }, {
  extensions: [tasks], versionNegotiation: { mode: { pin: '2026-07-28' } },
});
// SDK 2.6 handles task polling, but client.listen() only knows the core filters.
async function listen(taskId: string) {
  const method = 'subscriptions/listen', id = 'journey-check';
  const response = await fetch(new URL('/mcp', base), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params: {
      notifications: { taskIds: [taskId] },
      _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'transit-tasks-probe', version: '1.0.0' },
        'io.modelcontextprotocol/clientCapabilities': { extensions: { [TASKS_EXTENSION_ID]: {} } } },
    } }),
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')
    || !response.headers.get('cache-control')?.includes('no-store')) throw new Error();
  const events = (await response.text()).split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
  const terminal = events.at(-2);
  if (events[0]?.method !== 'notifications/subscriptions/acknowledged' || events[0].params.notifications.taskIds?.[0] !== taskId ||
    terminal?.method !== 'notifications/tasks' || terminal.params.taskId !== taskId || terminal.params.status !== 'completed' ||
    terminal.params.result?.resultType !== 'complete' || events.at(-1)?.id !== id || events.at(-1)?.result?.resultType !== 'complete'
    || events.some(event => (event.params ?? event.result)?._meta?.['io.modelcontextprotocol/subscriptionId'] !== id)) throw new Error();
  return events.length - 2;
}

let stage = 'server/discover';
try {
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers: { 'user-agent': 'transit-tasks-probe' } },
  }));
  if (!client.getServerCapabilities()?.extensions?.[TASKS_EXTENSION_ID]) throw new Error();
  stage = 'tools/list';
  await client.listTools();
  stage = 'plan_trip';
  const started = await tasks.callTool({ name: 'plan_trip', arguments: {
    coverage: 'dc', origin: { query: 'Dupont Circle' }, destination: { query: 'Metro Center' },
  } });
  if (started.kind !== 'task' || started.task.ttlMs !== 300_000) throw new Error();
  stage = 'subscriptions/listen';
  const notifications = await listen(started.task.taskId);
  stage = 'tasks/get';
  const task = await tasks.waitFor(started.task.taskId, { signal: AbortSignal.timeout(120_000) });
  if (task.status !== 'completed' || task.result.isError) throw new Error();
  const plan = task.result.structuredContent as { outcome?: string; itineraries?: unknown[] };
  if (!Array.isArray(plan.itineraries) || !plan.outcome) throw new Error();
  stage = 'tasks/cancel';
  await tasks.cancel(started.task.taskId);
  if ((await tasks.get(started.task.taskId)).status !== 'completed') throw new Error();
  console.info(JSON.stringify({ extension: TASKS_EXTENSION_ID, status: task.status, ttlMs: task.ttlMs, notifications,
    outcome: plan.outcome, itineraries: plan.itineraries.length, terminalCancel: 'idempotent' }));
} catch {
  console.error(`Task extension probe failed at ${stage}`);
  process.exitCode = 1;
} finally {
  await client.close();
}
