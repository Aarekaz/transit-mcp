import type { ServerExtension } from '@modelcontextprotocol/server';
import { TasksExtension, type TaskStore } from '@modelcontextprotocol/server/ext/tasks';
import type { MetroMcpContext } from './context';
import type { Env } from '../types';
import { sha256 } from '../transit/gtfs/static/shards';

type Namespace = NonNullable<Env['JOURNEY_TASKS']>;
const validId = /^[0-9a-f]{64}$/;

/** Anonymous bearer credential. Only its digest reaches the object's namespace. */
export async function journeyTaskStub(namespace: Namespace, taskId: string) {
  const name = await sha256(new TextEncoder().encode(taskId));
  return namespace.get(namespace.idFromName(name));
}

export function planStore(namespace: Namespace): TaskStore {
  const lookup = async (id: string, principal?: string) =>
    principal === undefined && validId.test(id) ? journeyTaskStub(namespace, id) : undefined;
  return {
    async create({ context, principal }) {
      // This public route removes Authorization. Fail closed if that changes.
      if (principal !== undefined || !context) throw new Error('Anonymous trip request required');
      const taskId = Array.from(crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join('');
      const task = await (await journeyTaskStub(namespace, taskId)).start(context);
      return { ...task, taskId };
    },
    async get(taskId, access) {
      const task = await (await lookup(taskId, access?.principal))?.read();
      return task && { ...task, taskId };
    },
    async cancel(taskId, access) {
      return (await lookup(taskId, access?.principal))?.cancel() ?? false;
    },
    async update(taskId, _answers, access) {
      // As in the SDK store, updates without pending questions are idempotent.
      return (await lookup(taskId, access?.principal))?.exists() ?? false;
    },
  };
}

/** Only this extension can dispatch rider work. Fixture stores are separate. */
export class PlanTasks extends TasksExtension {}

export function createPublicExtensions({ env, era }: MetroMcpContext): ServerExtension[] {
  return era === 'modern' && env.JOURNEY_TASKS ? [new PlanTasks(planStore(env.JOURNEY_TASKS))] : [];
}
