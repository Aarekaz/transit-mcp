import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { InMemoryTaskStore } from '@modelcontextprotocol/server/ext/tasks';
import { expect, it } from 'vitest';
import { handleMcpRequest } from '../../src/mcp/http-handler';
import { createDiagnosticServer } from '../conformance/fixtures';
import { modernMcpRequest, readMcpResponse } from '../helpers/mcp-request';
import { createMockEnv } from '../setup';

it('preserves every public catalog entry when adding the private fixtures', async () => {
  const env = createMockEnv();
  const taskStore = new InMemoryTaskStore();
  const list = async (method: string, field: string, fixtures: boolean) => {
    const response = await handleMcpRequest(await modernMcpRequest(method), env, undefined, undefined,
      fixtures ? context => createDiagnosticServer({ ...context, taskStore }) : undefined);
    const [message] = await readMcpResponse(response) as Array<{ result: Record<string, Array<{ name: string }>> }>;
    return message!.result[field]!;
  };
  for (const [method, field] of [
    ['tools/list', 'tools'], ['prompts/list', 'prompts'], ['resources/list', 'resources'],
    ['resources/templates/list', 'resourceTemplates'],
  ] as const) {
    const native = await list(method, field, false);
    const combined = await list(method, field, true);
    const names = new Set(native.map(item => item.name));
    expect(native.length).toBeGreaterThan(0);
    expect(combined.filter(item => names.has(item.name))).toEqual(native);
    expect(combined.length).toBeGreaterThan(native.length);
    expect(native.some(item => item.name.startsWith('test_') || item.name.startsWith('test-'))).toBe(false);
  }
});

it('binds diagnostic retries to the calling tool and keeps them out of the product server', async () => {
  const env = createMockEnv();
  const taskStore = new InMemoryTaskStore();
  const name = 'test_input_required_result_request_state';
  const call = async (tool: string, state?: string, diagnostics = true) => {
    const request = await modernMcpRequest('tools/call', {
      name: tool, arguments: {},
      ...(state && { requestState: state, inputResponses: { confirm: { action: 'accept', content: { ok: true } } } }),
    }, { meta: { [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } } } });
    const response = await handleMcpRequest(request, env, undefined, undefined, diagnostics ? context => createDiagnosticServer({ ...context, taskStore }) : undefined);
    return (await readMcpResponse(response))[0];
  };
  const first = await call(name) as { result: { requestState: string } };
  expect(first).toMatchObject({ result: { resultType: 'input_required', requestState: expect.any(String) } });
  const { requestState } = first.result;
  expect(await call(name, requestState)).toMatchObject({ result: { content: [{ text: 'state-ok' }] } });
  for (const other of ['test_input_required_result_tampered_state', 'get_station_predictions']) {
    expect(await call(other, requestState)).toMatchObject({ error: { code: -32602, data: { reason: 'invalid_request_state' } } });
  }
  expect(await call(name, undefined, false)).toMatchObject({ error: { message: expect.stringContaining('not found') } });
});

it('keeps all rider tools on JSON Schema 2020-12 without mandatory mirrored argument headers', async () => {
  const response = await handleMcpRequest(await modernMcpRequest('tools/list'), createMockEnv());
  const first = (await readMcpResponse(response))[0] as { result: { tools: Array<{
    inputSchema: Record<string, unknown>; outputSchema: Record<string, unknown>;
  }> } };
  expect(first.result.tools).toHaveLength(18);
  for (const { inputSchema, outputSchema } of first.result.tools) {
    expect(inputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(outputSchema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(JSON.stringify(inputSchema)).not.toContain('x-mcp-header');
  }
});

it('enforces the diagnostic contact schema and checks the mirrored string before dispatch', async () => {
  const taskStore = new InMemoryTaskStore();
  const call = async (name: string, args: Record<string, unknown>, headers: HeadersInit = {}) => {
    const request = await modernMcpRequest('tools/call', { name, arguments: args }, { headers });
    const response = await handleMcpRequest(request, createMockEnv(), undefined, undefined,
      context => createDiagnosticServer({ ...context, taskStore }));
    return (await readMcpResponse(response))[0];
  };
  const contact = 'json_schema_2020_12_tool';
  const email = 'test@example.org';
  expect(await call(contact, { contactMethod: 'phone', email })).toMatchObject({ result: { isError: true } });
  expect(await call(contact, { email })).toMatchObject({ result: { content: [{ text: JSON.stringify({ email }) }] } });
  const name = 'test_custom_header';
  expect(await call(name, { value: 'Bay' }, { 'Mcp-Param-value': 'DC' })).toMatchObject({ error: { code: -32020 } });
  expect(await call(name, { value: 'Bay' }, { 'Mcp-Param-value': 'Bay' })).toMatchObject({
    result: { content: [{ text: 'Bay' }] },
  });
});
