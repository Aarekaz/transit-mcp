import { CLIENT_CAPABILITIES_META_KEY, SERVER_INFO_META_KEY, SUBSCRIPTION_ID_META_KEY } from '@modelcontextprotocol/server';
import { TASKS_EXTENSION_ID, type DetailedTask, type TaskStore } from '@modelcontextprotocol/server/ext/tasks';
import { z } from 'zod';
import { SERVER_IDENTITY } from './server';

const subscription = z.object({
  id: z.union([z.string(), z.number()]),
  params: z.object({
    _meta: z.object({ [CLIENT_CAPABILITIES_META_KEY]: z.object({ extensions: z.record(z.string(), z.unknown()).optional() }) }),
    notifications: z.object({ taskIds: z.unknown() }),
  }),
});
const ids = z.array(z.string().max(256)).max(4);
const encoder = new TextEncoder();
const frame = (event: object) => encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', ...event })}\n\n`);

async function snapshot(store: TaskStore, taskIds: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const rows = await Promise.all(taskIds.map(id => store.get(id)));
  return rows.filter((task): task is DetailedTask => task !== undefined);
}

/**
 * The SDK HTTP router validates subscriptions/listen before extension dispatch
 * and only honors core filters. Replace its successful stream for a task filter
 * on this server, which advertises no other subscription types.
 */
export async function taskSubscription(response: Response, request: unknown, store: TaskStore, signal: AbortSignal) {
  if (response.status !== 200 || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) return response;
  const parsed = subscription.safeParse(request);
  if (!parsed.success || parsed.data.params.notifications.taskIds === undefined) return response;
  await response.body?.cancel();
  const { id, params } = parsed.data;
  const reject = (code: number, message: string, data?: unknown) => {
    const headers = new Headers(response.headers);
    headers.set('Content-Type', 'application/json');
    return Response.json({ jsonrpc: '2.0', id, error: { code, message, data } }, { status: code === -32603 ? 500 : 400, headers });
  };
  if (!Object.hasOwn(params._meta[CLIENT_CAPABILITIES_META_KEY].extensions ?? {}, TASKS_EXTENSION_ID)) {
    return reject(-32021, 'Missing required client capability', { requiredCapabilities: { extensions: { [TASKS_EXTENSION_ID]: {} } } });
  }
  const filter = ids.safeParse(params.notifications.taskIds);
  if (!filter.success) return reject(-32602, 'Supply up to four task IDs.');
  let tasks: DetailedTask[];
  try {
    tasks = await snapshot(store, [...new Set(filter.data)], signal);
  } catch {
    return reject(-32603, 'Unable to read tasks');
  }
  const _meta = { [SUBSCRIPTION_ID_META_KEY]: id };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const notifications = tasks.length ? { taskIds: tasks.map(task => task.taskId) } : {};
      controller.enqueue(frame({ method: 'notifications/subscriptions/acknowledged', params: { notifications, _meta } }));
    },
    async pull(controller) {
      const seen = new Set<string>();
      while (!signal.aborted) {
        const watch: string[] = [];
        for (const task of tasks) {
          // The only nonterminal state is working. Send it once, then the terminal snapshot.
          if (task.status === 'working') {
            watch.push(task.taskId);
            if (seen.has(task.taskId)) continue;
            seen.add(task.taskId);
          }
          const details = task.status === 'completed' ? { ...task, result: { resultType: 'complete', ...task.result } } : task;
          controller.enqueue(frame({ method: 'notifications/tasks', params: { ...details, _meta } }));
        }
        if (!watch.length) break;
        await scheduler.wait(2_000, { signal });
        tasks = await snapshot(store, watch, signal);
      }
      if (signal.aborted) return;
      controller.enqueue(frame({ id, result: { resultType: 'complete', _meta: { ..._meta, [SERVER_INFO_META_KEY]: SERVER_IDENTITY } } }));
      controller.close();
    },
  });
  return new Response(stream, { headers: response.headers });
}
