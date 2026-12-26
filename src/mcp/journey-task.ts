import { DurableObject } from 'cloudflare:workers';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Env } from '../types';
import { planInput, planOutput, runPlan } from './tools/global/plan';

const TTL_MS = 5 * 60_000;
const POLL_MS = 2_000;
const utf8 = new TextEncoder();

type Sealed = { iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer };
type Terminal = { status: 'completed'; payload: Sealed } | { status: 'cancelled' | 'failed' };
type RecordState = { created: number; updated: number } & (Terminal | { status: 'working'; payload: Sealed });

function timing({ created, updated }: RecordState) {
  return {
    createdAt: new Date(created).toISOString(), lastUpdatedAt: new Date(updated).toISOString(),
    ttlMs: TTL_MS, pollIntervalMs: POLL_MS,
  };
}

/** One task per object. Never store its bearer credential or plaintext journey. */
export class JourneyTask extends DurableObject<Env> {
  private running?: AbortController;

  private async key() {
    const master = await crypto.subtle.importKey('raw', utf8.encode(this.env.MCP_REQUEST_STATE_KEY), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256', salt: utf8.encode(this.ctx.id.toString()), info: utf8.encode('transit-mcp/journey-task/v1'),
    }, master, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  private async seal(data: unknown): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.key(), utf8.encode(JSON.stringify(data)));
    return { iv, bytes };
  }

  private async open({ iv, bytes }: Sealed): Promise<unknown> {
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await this.key(), bytes);
    return JSON.parse(new TextDecoder().decode(clear));
  }

  async start(input: Record<string, unknown>) {
    const payload = await this.seal(input);
    const created = Date.now();
    const state = { status: 'working', created, updated: created, payload } as const;
    await this.ctx.storage.transaction(async tx => {
      if (await tx.get('task')) throw new Error('Task already exists');
      await tx.put('task', state);
      await tx.setAlarm(created + 100);
    });
    return { ...timing(state), status: state.status };
  }

  private async current() {
    const task = await this.ctx.storage.get<RecordState>('task');
    return task && Date.now() < task.created + TTL_MS ? task : undefined;
  }

  async exists() { return !!await this.current(); }

  async read() {
    const state = await this.current();
    if (!state) return;
    const base = timing(state);
    const status = state.status;
    if (status === 'completed') {
      try {
        const result = await this.open(state.payload) as CallToolResult;
        return { ...base, status, result } as const;
      } catch { /* A rotated key makes the old result inaccessible. */ }
    } else if (status !== 'failed') return { ...base, status };
    return { ...base, status: 'failed', statusMessage: 'Trip planning failed', error: { code: -32603, message: 'Trip planning failed' } } as const;
  }

  /** A cancelled plan stays cancelled even if a concurrent feed read ignores its abort. */
  private settle(result: Terminal) {
    return this.ctx.storage.transaction(async tx => {
      const state = await tx.get<RecordState>('task');
      if (!state || Date.now() >= state.created + TTL_MS) return false;
      if (state.status === 'working') await tx.put('task', { created: state.created, updated: Date.now(), ...result });
      return true;
    });
  }

  async cancel() {
    const accepted = await this.settle({ status: 'cancelled' });
    if (accepted) this.running?.abort();
    return accepted;
  }

  override async alarm() {
    const state = await this.current();
    if (!state) return this.ctx.storage.deleteAll();
    // Set the purge alarm first. Cancellation can arrive before or during planning.
    await this.ctx.storage.setAlarm(state.created + TTL_MS);
    if (state.status !== 'working') return;
    const controller = this.running = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(1, state.created + TTL_MS - Date.now()));
    let finished: Terminal;
    try {
      const input = planInput.parse(await this.open(state.payload));
      const answer = await runPlan({ env: this.env, era: 'modern' }, input, { mcpReq: { signal: controller.signal } });
      // A task handle bypasses the SDK's synchronous output-schema check.
      if (!('isError' in answer)) planOutput.parse(answer.structuredContent);
      finished = { status: 'completed', payload: await this.seal(answer) };
    } catch {
      finished = { status: 'failed' };
    } finally {
      clearTimeout(timeout);
      this.running = undefined;
    }
    await this.settle(finished);
  }
}
