import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { expect, it } from 'vitest';
import { handleMcpRequest } from '../../src/mcp/http-handler';
import { createDiagnosticServer } from '../conformance/fixtures';
import { modernMcpRequest, readMcpResponse } from '../helpers/mcp-request';
import { createMockEnv } from '../setup';

it('binds diagnostic retries to the calling tool and keeps them out of the product server', async () => {
  const env = createMockEnv();
  const name = 'test_input_required_result_request_state';
  const call = async (tool: string, state?: string, diagnostics = true) => {
    const request = await modernMcpRequest('tools/call', {
      name: tool, arguments: {},
      ...(state && { requestState: state, inputResponses: { confirm: { action: 'accept', content: { ok: true } } } }),
    }, { meta: { [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } } } });
    const response = await handleMcpRequest(request, env, undefined, undefined, diagnostics ? createDiagnosticServer : undefined);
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
