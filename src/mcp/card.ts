import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import registry from '../../server.json';
import skill from '../../skills/transit-mcp/SKILL.md' with { type: 'text' };
import { MCP_PROTOCOL_VERSION, type Config } from '../config';
import { SERVER_IDENTITY } from './server';

const card = { path: '/server-card.json', type: 'application/mcp-server-card+json' };
const guide = { path: '/skills/transit-mcp/SKILL.md', type: 'application/agent-skills+md' };
const catalog = { path: '/.well-known/ai-catalog.json', type: 'application/ai-catalog+json' };

/** SEP-2127 describes remote connectivity only. Discover primitives over MCP. */
function serverCard(resourceUri: string) {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    ...SERVER_IDENTITY,
    name: registry.name,
    repository: registry.repository,
    remotes: [{
      type: 'streamable-http', url: resourceUri,
      // The SDK exports the legacy negotiation list separately from modern revisions.
      supportedProtocolVersions: [MCP_PROTOCOL_VERSION, ...SUPPORTED_PROTOCOL_VERSIONS],
    }],
  };
}

function aiCatalog(origin: string) {
  return {
    specVersion: '0.9',
    entries: [
      { identifier: 'urn:air:transitmcp.com:mcp:transit-mcp', type: card.type, url: origin + card.path },
      { identifier: 'urn:air:transitmcp.com:skill:transit-mcp', type: guide.type, url: origin + guide.path },
    ],
  };
}

/** Only deployment configuration supplies connection URLs, even on an alias. */
export function discoveryResponse(request: Request, { mcp }: Config): Response | undefined {
  const { pathname } = new URL(request.url);
  const document = [card, guide, catalog].find(item => item.path === pathname);
  if (!document) return;
  const methods = 'GET, OPTIONS';
  const headers = { Allow: methods, 'Access-Control-Allow-Methods': methods };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'GET') return new Response(null, { status: 405, headers });
  const body = document === guide ? skill
    : JSON.stringify(document === card ? serverCard(mcp.resourceUri) : aiCatalog(mcp.publicOrigin));
  return new Response(body, { headers: { ...headers, 'Content-Type': document.type, 'Cache-Control': 'public, max-age=300' } });
}
