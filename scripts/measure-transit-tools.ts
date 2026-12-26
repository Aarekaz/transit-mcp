/** Offline discovery benchmark. Never sends rider data or calls an LLM. */
import { CLIENT_CAPABILITIES_META_KEY, PROTOCOL_VERSION_META_KEY, createMcpHandler } from '@modelcontextprotocol/server';
import { createMetroMcpServer } from '../src/mcp/server';
import type { Env } from '../src/types';

const primary = ['find_transit', 'plan_trip', 'get_departures', 'get_service_status', 'get_vehicle_status'];
const env = { MCP_REQUEST_STATE_KEY: crypto.randomUUID(), SFBAY_MODE: 'on' } as Env;
const server = createMcpHandler(ctx => createMetroMcpServer({ env, era: ctx.era }));
async function discover(method: string) {
  const response = await server.fetch(new Request('https://local.test/mcp', {
    method: 'POST', headers: { 'mcp-method': method, 'mcp-protocol-version': '2026-07-28',
      'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { _meta: {
      [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: {},
    } } }),
  }));
  const text = await response.text();
  return JSON.parse(text.startsWith('event:') ? text.split('\n').find(line => line.startsWith('data: '))!.slice(6) : text).result;
}
type Tool = { name: string; description: string; inputSchema: object };
const definition = ({ name, description, inputSchema }: Tool) => ({ name, description, inputSchema });
const bytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).byteLength;
try {
  const { tools }: { tools: Tool[] } = await discover('tools/list');
  const { instructions } = await discover('server/discover');
  const visible = tools.filter(tool => primary.includes(tool.name));
  if (visible.length !== primary.length) throw new Error('Primary tools missing');
  console.info(JSON.stringify({
    tools: tools.length, primary: visible.map(tool => tool.name),
    bytes: { catalog: bytes(tools), allDefinitions: bytes(tools.map(definition)), primaryDefinitions: bytes(visible.map(definition)),
      instructions: new TextEncoder().encode(instructions).byteLength },
  }, null, 2));
} finally { await server.close(); }
