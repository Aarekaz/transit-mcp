import {
  acceptedContent, CLIENT_CAPABILITIES_META_KEY, completable, createRequestStateCodec,
  inputRequired, inputResponse, ResourceTemplate,
  type McpServer, type ServerContext,
} from '@modelcontextprotocol/server';
import { z } from 'zod';
import { TasksExtension, type TaskStore } from '@modelcontextprotocol/server/ext/tasks';
import { registerTaskFixtures } from './tasks';
import { registerSchemaFixtures } from './schemas';
import type { MetroMcpContext } from '../../src/mcp/context';
import { createMetroMcpServer } from '../../src/mcp/server';

// Content samples prescribed by the frozen server scenarios. One red pixel
// and eight silent PCM samples keep the media checks deterministic and offline.
const image = {
  type: 'image', mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
} as const;
const audio = {
  type: 'audio', mimeType: 'audio/wav',
  data: 'UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==',
} as const;
const text = (value: string) => ({ type: 'text' as const, text: value });
const reply = (value: string) => ({ content: [text(value)] });
const prompt = (value: string) => ({ messages: [{ role: 'user' as const, content: text(value) }] });
const embedded = (uri: string, value: string, mimeType = 'text/plain') =>
  ({ type: 'resource' as const, resource: { uri, mimeType, text: value } });

function registerContent(server: McpServer) {
  server.registerTool('test_simple_text', { description: 'Return a plain text sample.' }, () => reply('This is a simple text response for testing.'));
  server.registerTool('test_image_content', { description: 'Return a one-pixel PNG.' }, () => ({ content: [image] }));
  server.registerTool('test_audio_content', { description: 'Return eight silent PCM samples as a WAV.' }, () => ({ content: [audio] }));
  server.registerTool('test_embedded_resource', { description: 'Return embedded text.' }, () => ({
    content: [embedded('test://embedded-resource', 'This is an embedded resource content.')],
  }));
  server.registerTool('test_multiple_content_types', { description: 'Return text, a PNG and a JSON resource.' }, () => ({
    content: [text('Multiple content types test:'), image,
      embedded('test://mixed-content-resource', JSON.stringify({ test: 'data', value: 123 }), 'application/json')],
  }));
  server.registerTool('test_error_handling', { description: 'Exercise a tool execution failure.' }, () => {
    throw new Error('This tool intentionally returns an error for testing');
  });
  server.registerTool('test_logging_tool', { description: 'Write an informational message at the requested log level.' }, async ({ mcpReq }) => {
    await mcpReq.log('info', 'Diagnostic message');
    return reply('Logging complete.');
  });
  server.registerTool('test_tool_with_progress', { description: 'Report three progress updates.' }, async ({ mcpReq }) => {
    const progressToken = mcpReq._meta?.progressToken;
    for (const progress of [0, 50, 100]) {
      if (progress) await new Promise(resolve => setTimeout(resolve, 50));
      if (progressToken !== undefined) await mcpReq.notify({
        method: 'notifications/progress', params: { progressToken, progress, total: 100 },
      });
    }
    return reply('Progress complete.');
  });

  server.registerResource('test-text', 'test://static-text', { mimeType: 'text/plain' }, uri => ({
    contents: [{ uri: uri.href, mimeType: 'text/plain', text: 'This is the content of the static text resource.' }],
  }));
  server.registerResource('test-binary', 'test://static-binary', { mimeType: image.mimeType }, uri => ({
    contents: [{ uri: uri.href, mimeType: image.mimeType, blob: image.data }],
  }));
  server.registerResource('test-template', new ResourceTemplate('test://template/{id}/data', { list: undefined }),
    { mimeType: 'application/json' }, (uri, { id }) => ({
      contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({
        id, templateTest: true, data: `Data for ID: ${id}`,
      }) }],
    }));

  server.registerPrompt('test_simple_prompt', { description: 'Return a text prompt.' }, () => prompt('This is a simple prompt for testing.'));
  server.registerPrompt('test_prompt_with_arguments', {
    description: 'Interpolate two arguments.',
    argsSchema: z.object({
      arg1: completable(z.string(), value => ['testValue1', 'testValue2'].filter(item => item.startsWith(value))),
      arg2: z.string(),
    }),
  }, ({ arg1, arg2 }) => prompt(`Prompt with arguments: arg1='${arg1}', arg2='${arg2}'`));
  server.registerPrompt('test_prompt_with_embedded_resource', {
    description: 'Request analysis of embedded text.',
    argsSchema: z.object({ resourceUri: z.string() }),
  }, ({ resourceUri }) => ({
    messages: [
      { role: 'user', content: embedded(resourceUri, 'Embedded resource content for testing.') },
      { role: 'user', content: text('Please process the embedded resource above.') },
    ],
  }));
  server.registerPrompt('test_prompt_with_image', { description: 'Request analysis of a PNG.' }, () => ({
    messages: [{ role: 'user', content: image }, { role: 'user', content: text('Please analyze the image above.') }],
  }));
}

const nameSchema = z.object({ name: z.string() });
const confirmation = z.object({ ok: z.boolean() });
const colorSchema = z.object({ color: z.string() });
const contextSchema = z.object({ context: z.string() });
const askName = inputRequired.elicit({ message: 'What is your name?', requestedSchema: nameSchema });
const sample = (question: string, maxTokens: number) => inputRequired.createMessage({
  messages: [{ role: 'user', content: text(question) }], maxTokens,
});
const question = sample('What is the capital of France?', 100);
const roots = inputRequired.listRoots();

function elicitName({ mcpReq }: ServerContext) {
  const answer = acceptedContent(mcpReq.inputResponses, 'user_name', nameSchema);
  return answer ? reply(`Hello, ${answer.name}!`) : inputRequired({ inputRequests: { user_name: askName } });
}

function sampleAnswer({ mcpReq }: ServerContext) {
  const answer = inputResponse(mcpReq.inputResponses, 'capital_question');
  if (answer.kind === 'sampling') {
    const content = answer.result.content;
    if (!Array.isArray(content) && content?.type === 'text' && typeof content.text === 'string') return reply(content.text);
  }
  return inputRequired({ inputRequests: { capital_question: question } });
}

type Step = { phase: 'confirm' | 'multiple' | 'name' } | { phase: 'color'; name: string };

export function createDiagnosticServer(context: MetroMcpContext & { taskStore: TaskStore; taskLookup?: boolean }): McpServer {
  const tool = context.toolRequest?.name;
  const state = createRequestStateCodec<Step>({
    key: context.env.MCP_REQUEST_STATE_KEY, ttlSeconds: 300,
    bind: handler => `${handler.mcpReq.method}/${tool}`,
  });
  // Transit tools retain their production verifier. Only the fixture tools
  // have a separate state namespace bound to their method and tool name.
  const diagnosticTasks = new TasksExtension(context.taskStore, { defaultTtlMs: 120_000, defaultPollIntervalMs: 100 });
  // Keep the public extension and plan_trip behavior intact. Only fixture
  // handlers create jobs here. Only their follow-ups use this store for lookups.
  const server = createMetroMcpServer(context, tool?.startsWith('test_') ? state.verify : undefined,
    context.taskLookup ? [diagnosticTasks] : undefined);
  registerContent(server);
  registerTaskFixtures(server, diagnosticTasks);
  registerSchemaFixtures(server);
  server.registerTool('test_streaming_elicitation', { description: 'Elicit a name on a request stream.' }, elicitName);
  server.registerTool('test_missing_capability', { description: 'Require the sampling capability.' }, sampleAnswer);
  server.registerTool('test_input_required_result_elicitation', { description: 'Elicit a name and reply with a greeting.' }, elicitName);
  server.registerTool('test_input_required_result_sampling', { description: 'Sample a client answer to a geography question.' }, sampleAnswer);
  server.registerTool('test_input_required_result_list_roots', { description: 'Request and echo client roots.' }, ({ mcpReq }) => {
    const answer = inputResponse(mcpReq.inputResponses, 'client_roots');
    return answer.kind === 'roots' ? reply(JSON.stringify(answer.roots))
      : inputRequired({ inputRequests: { client_roots: roots } });
  });
  server.registerTool('test_input_required_result_capabilities', { description: 'Choose an input method supported by the client.' }, handler => {
    const envelope = handler.mcpReq.envelope as Record<string, unknown> | undefined;
    const capabilities = z.object({
      sampling: z.object({}).optional(), elicitation: z.object({}).optional(),
    }).parse(envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? {});
    if (capabilities.sampling) return sampleAnswer(handler);
    if (capabilities.elicitation) return elicitName(handler);
    return reply('No sampling or elicitation capability declared.');
  });
  for (const name of ['test_input_required_result_request_state', 'test_input_required_result_tampered_state']) {
    server.registerTool(name, { description: 'Verify echoed state before confirming.' }, async handler => {
      const { mcpReq } = handler;
      const answer = acceptedContent(mcpReq.inputResponses, 'confirm', confirmation);
      if (mcpReq.requestState<Step>()?.phase === 'confirm' && answer) {
        return reply(answer.ok ? 'state-ok' : 'Declined');
      }
      return inputRequired({
        inputRequests: { confirm: inputRequired.elicit({ message: 'Please confirm', requestedSchema: confirmation }) },
        requestState: await state.mint({ phase: 'confirm' }, handler),
      });
    });
  }
  server.registerTool('test_input_required_result_multiple_inputs', { description: 'Request elicitation, sampling and roots together.' }, async handler => {
    const { mcpReq } = handler;
    const name = acceptedContent(mcpReq.inputResponses, 'user_name', nameSchema);
    const greeting = inputResponse(mcpReq.inputResponses, 'greeting');
    const files = inputResponse(mcpReq.inputResponses, 'client_roots');
    if (mcpReq.requestState<Step>()?.phase === 'multiple' && name && greeting.kind === 'sampling' && files.kind === 'roots') {
      return reply(JSON.stringify({ name: name.name, greeting: greeting.result.content, roots: files.roots }));
    }
    return inputRequired({
      inputRequests: { user_name: askName, greeting: sample('Generate a greeting', 50), client_roots: roots },
      requestState: await state.mint({ phase: 'multiple' }, handler),
    });
  });
  server.registerTool('test_input_required_result_multi_round', { description: 'Elicit a name and color across two retries.' }, async handler => {
    const { mcpReq } = handler;
    const step = mcpReq.requestState<Step>();
    const name = step?.phase === 'color' ? step.name : step?.phase === 'name'
      ? acceptedContent(mcpReq.inputResponses, 'step1', nameSchema)?.name : undefined;
    if (name === undefined) return inputRequired({
      inputRequests: { step1: askName }, requestState: await state.mint({ phase: 'name' }, handler),
    });
    const answer = step?.phase === 'color' && acceptedContent(mcpReq.inputResponses, 'step2', colorSchema);
    if (answer) return reply(`${name}'s favorite color is ${answer.color}.`);
    return inputRequired({
      inputRequests: { step2: inputRequired.elicit({ message: 'What is your favorite color?', requestedSchema: colorSchema }) },
      requestState: await state.mint({ phase: 'color', name }, handler),
    });
  });
  server.registerPrompt('test_input_required_result_prompt', { description: 'Elicit context before returning a prompt.' }, ({ mcpReq }) => {
    const answer = acceptedContent(mcpReq.inputResponses, 'user_context', contextSchema);
    return answer ? prompt(answer.context) : inputRequired({
      inputRequests: { user_context: inputRequired.elicit({ message: 'Provide context', requestedSchema: contextSchema }) },
    });
  });
  return server;
}
