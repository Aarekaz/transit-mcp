import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { MCP_PROTOCOL_VERSION } from '../../src/config';
import registry from '../../server.json';
import { legacyMcpRequest, modernMcpRequest, readMcpResponse, TEST_ORIGIN } from '../helpers/mcp-request';

const origin = 'https://transitmcp.com';
const catalog = '/.well-known/ai-catalog.json';
const card = '/server-card.json';
const skill = '/skills/transit-mcp/SKILL.md';
const fetchPublic = (path: string, method = 'GET') => SELF.fetch(new Request(new URL(path, TEST_ORIGIN), { method }));
type Entry = { type: string; url: string };

describe('Public discovery documents', () => {
  it('resolves the AI Catalog to the current Server Card and the exact installable skill', async () => {
    const response = await fetchPublic(catalog);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/ai-catalog+json');
    const listing = await response.json<{ entries: [Entry, Entry] }>();
    expect(listing).toEqual({ specVersion: '0.9', entries: [
      { identifier: 'urn:air:transitmcp.com:mcp:transit-mcp', type: 'application/mcp-server-card+json', url: origin + card },
      { identifier: 'urn:air:transitmcp.com:skill:transit-mcp', type: 'application/agent-skills+md', url: origin + skill },
    ] });
    const [server, guide] = await Promise.all([fetchPublic(listing.entries[0].url), fetchPublic(listing.entries[1].url)]);
    expect(server.headers.get('content-type')).toBe(listing.entries[0].type);
    expect(await server.json()).toEqual({
      ...registry,
      $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
      remotes: [{ type: 'streamable-http', url: origin + '/mcp',
        supportedProtocolVersions: expect.arrayContaining([MCP_PROTOCOL_VERSION, '2025-11-25']) }],
    });
    expect(guide.headers.get('content-type')).toBe(listing.entries[1].type);
    const resource = await SELF.fetch(await modernMcpRequest('resources/read', { uri: 'skill://transit-mcp/SKILL.md' },
      { headers: { 'CF-Connecting-IP': '203.0.113.180' } }));
    const text = new TextDecoder().decode(await guide.arrayBuffer());
    expect(await readMcpResponse(resource)).toMatchObject([{ result: { contents: [{ text }] } }]);
  });

  it.each([catalog, card, skill])('handles preflight and restricts %s to reads', async path => {
    const preflight = await fetchPublic(path, 'OPTIONS');
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, OPTIONS');
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    const blocked = await fetchPublic(path, 'POST');
    expect(blocked.status).toBe(405);
    expect(blocked.headers.get('allow')).toBe('GET, OPTIONS');
  });

  it('bootstraps a modern event cursor and keeps events off the legacy transport', async () => {
    const name = 'transit.service_changed';
    const poll = await modernMcpRequest('events/poll', { name, arguments: { coverage: 'dc' } },
      { headers: { 'Mcp-Name': name, 'CF-Connecting-IP': '203.0.113.181' } });
    const legacy = await legacyMcpRequest('events/list', {}, { headers: { 'CF-Connecting-IP': '203.0.113.182' } });
    expect(await readMcpResponse(await SELF.fetch(poll))).toMatchObject([{ result: {
      events: [], cursor: expect.any(String), truncated: false, hasMore: false,
    } }]);
    expect(await readMcpResponse(await SELF.fetch(legacy))).toMatchObject([{ error: { code: -32601 } }]);
  });
});
