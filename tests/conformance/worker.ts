// Only the local referee build uses this entrypoint. Production has no import
// path to the diagnostic catalog or runtime switch that could enable it.
import { DurableObject } from 'cloudflare:workers';
import { InMemoryTaskStore, type TaskStore } from '@modelcontextprotocol/server/ext/tasks';
import worker from '../../src/index';
import type { Env } from '../../src/types';
import { createDiagnosticServer } from './fixtures';
import { executeTask } from './tasks';

export { RegionFeedHub, JourneyTask } from '../../src/index';

// SDK task timers, input promises and cancellation signals must all belong
// to one I/O context. A local Durable Object owns those for one referee run.
export class DiagnosticTaskStore extends DurableObject implements TaskStore {
  readonly #store = new InMemoryTaskStore({ createTaskId: () => `fixture-${crypto.randomUUID()}` });
  async create(...args: Parameters<TaskStore['create']>) {
    const task = await this.#store.create(...args);
    const handle = this.#store.handle(task.taskId);
    this.ctx.waitUntil(executeTask(handle, args[0].context ?? {}).catch(async () => {
      if (!handle.signal.aborted) await handle.fail({ code: -32603, message: 'Diagnostic task failed' });
    }));
    return task;
  }
  get(...args: Parameters<TaskStore['get']>) { return this.#store.get(...args); }
  cancel(...args: Parameters<TaskStore['cancel']>) { return this.#store.cancel(...args); }
  update(...args: Parameters<TaskStore['update']>) { return this.#store.update(...args); }
}

type DiagnosticEnv = Env & { DIAGNOSTIC_TASKS: DurableObjectNamespace<DiagnosticTaskStore> };

export default {
  fetch(request: Request, env: DiagnosticEnv, ctx: ExecutionContext): Promise<Response> {
    if (env.ENVIRONMENT !== 'development' || new URL(request.url).hostname !== '127.0.0.1') {
      return Promise.resolve(new Response(null, { status: 403 }));
    }
    // Use the unmodified product entrypoint for subscriptions and rider task
    // follow-ups. The SDK still validates the routing header against the body.
    const method = request.headers.get('Mcp-Method');
    const taskLookup = method?.startsWith('tasks/');
    if (method === 'subscriptions/listen' || (taskLookup && !request.headers.get('Mcp-Name')?.startsWith('fixture-'))) {
      return worker.fetch(request, env, ctx);
    }
    return worker.fetch(request, env, ctx, context => createDiagnosticServer({
      ...context, taskLookup, taskStore: env.DIAGNOSTIC_TASKS.get(env.DIAGNOSTIC_TASKS.idFromName('local')),
    }));
  },
};
