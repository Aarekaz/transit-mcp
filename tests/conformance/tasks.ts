import { acceptedContent, inputRequired, type McpServer } from '@modelcontextprotocol/server';
import {
  declaresTasksExtension, type TaskHandle, type TasksExtension,
} from '@modelcontextprotocol/server/ext/tasks';
import { z } from 'zod';

const reply = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const nameSchema = z.object({ name: z.string() });
const confirmation = z.object({ confirm: z.boolean() });
const askName = inputRequired.elicit({ message: 'What is your name?', requestedSchema: nameSchema });
const askConfirm = inputRequired.elicit({ message: 'Confirm the simulated operation?', requestedSchema: confirmation });
const compute = z.object({ seconds: z.number().int().min(0).max(60), label: z.string() });
const simulation = z.object({ filename: z.string() });

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timeout = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timeout); reject(signal.reason); }, { once: true });
  });
}

export async function executeTask(handle: TaskHandle, job: Record<string, unknown>) {
  switch (job.kind) {
    case 'delay': {
      const { seconds, label } = compute.parse(job);
      await sleep(seconds * 1000, handle.signal);
      return handle.complete(reply(label));
    }
    case 'tool_error':
      return handle.complete({ ...reply('Simulated tool error'), isError: true });
    case 'protocol_error':
      return handle.fail({ code: -32603, message: 'Simulated protocol error' });
    case 'confirmation': {
      const { filename } = simulation.parse(job);
      const responses = await handle.requireInput({ confirmation: askConfirm });
      const accepted = acceptedContent(responses, 'confirmation', confirmation)?.confirm;
      return handle.complete(reply(`${accepted ? 'Confirmed' : 'Declined'} simulation for ${filename}.`));
    }
    case 'multiple': {
      const responses = await handle.requireInput({ user_name: askName, confirmation: askConfirm });
      const user = acceptedContent(responses, 'user_name', nameSchema);
      const accepted = acceptedContent(responses, 'confirmation', confirmation)?.confirm;
      return handle.complete(reply(user && accepted ? `Confirmed for ${user.name}.` : 'Declined.'));
    }
    case 'greet':
      return handle.complete(reply(`Hello, ${nameSchema.parse(job).name}!`));
    default:
      throw new Error('Unknown task');
  }
}

export function registerTaskFixtures(server: McpServer, tasks: TasksExtension) {
  server.registerTool('greet', { description: 'Return a synchronous greeting.', inputSchema: nameSchema },
    ({ name }) => reply(`Hello, ${name}!`));
  server.registerTool('slow_compute', {
    description: 'Return the label after the requested delay.', inputSchema: compute,
  }, async ({ seconds, label }, ctx) => {
    if (declaresTasksExtension(ctx)) return tasks.create(ctx, { context: { kind: 'delay', seconds, label } });
    await sleep(seconds * 1000, ctx.mcpReq.signal);
    return reply(label);
  });
  server.registerTool('failing_job', { description: 'Complete with a tool execution error.' },
    ctx => tasks.create(ctx, { context: { kind: 'tool_error' } }));
  server.registerTool('protocol_error_job', { description: 'Fail with a protocol error.' },
    ctx => tasks.create(ctx, { context: { kind: 'protocol_error' } }));
  server.registerTool('confirm_delete', {
    description: 'Confirm a simulated deletion without accessing any files.', inputSchema: simulation,
  }, ({ filename }, ctx) => tasks.create(ctx, { context: { kind: 'confirmation', filename } }));
  server.registerTool('multi_input', { description: 'Wait for two independent elicitation responses.' },
    ctx => tasks.create(ctx, { context: { kind: 'multiple' } }));
  server.registerTool('test_tool_with_task', { description: 'Collect a name and then greet asynchronously.' }, ctx => {
    const user = acceptedContent(ctx.mcpReq.inputResponses, 'user_name', nameSchema);
    if (!user) return inputRequired({ inputRequests: { user_name: askName } });
    return tasks.create(ctx, { context: { kind: 'greet', name: user.name } });
  });
}
