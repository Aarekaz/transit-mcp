import { describe, expect, it, vi } from 'vitest';

const handleMcpRequest = vi.hoisted(() => vi.fn());

vi.mock('../../src/mcp/http-handler', () => ({
  handleMcpRequest,
}));

vi.mock('../../src/mcp-agent', () => ({
  MetroMcpAgent: class {},
}));

import worker from '../../src/index';
import { createMockEnv } from '../setup';

function executionContext(): ExecutionContext {
  return {
    passThroughOnException: vi.fn(),
    waitUntil: vi.fn(),
  } as unknown as ExecutionContext;
}

describe('Worker entry routing', () => {
  it('rewrites /sse before anonymous dispatch and applies outer security metadata', async () => {
    handleMcpRequest.mockResolvedValueOnce(Response.json({ ok: true }, { status: 202 }));
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const request = new Request('https://metro-mcp.anuragd.me/sse?trace=1', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer should-never-be-logged',
        'Content-Type': 'application/json',
        Host: 'metro-mcp.anuragd.me',
      },
      body: '{}',
    });
    const env = createMockEnv();
    const ctx = executionContext();

    const response = await worker.fetch(request, env, ctx);

    expect(handleMcpRequest).toHaveBeenCalledOnce();
    const [handlerRequest, handlerEnv] = handleMcpRequest.mock.calls[0]!;
    expect(new URL(handlerRequest.url).pathname).toBe('/mcp');
    expect(new URL(handlerRequest.url).search).toBe('?trace=1');
    expect(handlerEnv).toBe(env);
    expect(response.status).toBe(202);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('x-request-id')).toMatch(/^[A-Za-z0-9._:-]+$/);
    expect(info).toHaveBeenCalledOnce();
    expect(String(info.mock.calls[0]?.[0])).toContain('"alias":"/sse"');
    expect(String(info.mock.calls[0]?.[0])).not.toContain('should-never-be-logged');
  });

  it('rejects unsupported exact MCP methods before anonymous dispatch', async () => {
    handleMcpRequest.mockClear();

    const response = await worker.fetch(
      new Request('https://metro-mcp.anuragd.me/mcp?access_token=query-secret'),
      createMockEnv(),
      executionContext(),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST, OPTIONS');
    expect(handleMcpRequest).not.toHaveBeenCalled();
  });

  it('passes an accepted preflight through the assembled anonymous entry', async () => {
    const env = createMockEnv();
    handleMcpRequest.mockResolvedValueOnce(new Response(null, { status: 200, headers: {
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
    } }));

    const response = await worker.fetch(
      new Request('https://metro-mcp.anuragd.me/mcp', {
        method: 'OPTIONS',
        headers: {
          Host: 'metro-mcp.anuragd.me',
          Origin: 'https://metro-mcp.anuragd.me',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'MCP-Protocol-Version, Mcp-Method, Mcp-Name',
        },
      }),
      env,
      executionContext(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-methods'))
      .toBe('GET, POST, DELETE, OPTIONS');
    expect(response.headers.get('access-control-allow-headers'))
      .toBe('Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(env.MCP_RATE_LIMITER.limit).not.toHaveBeenCalled();
  });

  it('limits only normalized, fully trusted MCP POST requests immediately before dispatch', async () => {
    const env = createMockEnv();
    handleMcpRequest.mockResolvedValue(new Response(null, { status: 204 }));

    for (const request of [
      new Request('https://metro-mcp.anuragd.me/mcp', {
        method: 'POST',
        headers: { Host: 'metro-mcp.anuragd.me', 'CF-Connecting-IP': '198.51.100.10' },
      }),
      new Request('https://metro-mcp.anuragd.me/sse', {
        method: 'POST',
        headers: { Host: 'metro-mcp.anuragd.me', 'CF-Connecting-IP': '198.51.100.11' },
      }),
    ]) {
      await worker.fetch(request, env, executionContext());
    }

    expect(env.MCP_RATE_LIMITER.limit).toHaveBeenNthCalledWith(1, { key: '198.51.100.10' });
    expect(env.MCP_RATE_LIMITER.limit).toHaveBeenNthCalledWith(2, { key: '198.51.100.11' });
    expect(handleMcpRequest).toHaveBeenCalledTimes(2);
  });

  it('does not consume quota for public, invalid, unsupported, or session-like requests', async () => {
    const env = createMockEnv({
      ASSETS: { fetch: vi.fn().mockResolvedValue(new Response('asset')) } as unknown as Fetcher,
    });
    handleMcpRequest.mockResolvedValue(new Response(null, { status: 204 }));

    for (const [name, request] of [
      ['OPTIONS /mcp', new Request('https://metro-mcp.anuragd.me/mcp', { method: 'OPTIONS', headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['GET /info', new Request('https://metro-mcp.anuragd.me/info', { headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['GET /asset', new Request('https://metro-mcp.anuragd.me/apps/transit-board.html', { headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['GET /legal', new Request('https://metro-mcp.anuragd.me/legal', { headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['POST /mcp/', new Request('https://metro-mcp.anuragd.me/mcp/', { method: 'POST', headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['POST session path', new Request('https://metro-mcp.anuragd.me/mcp/session/abc', { method: 'POST', headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['GET /mcp', new Request('https://metro-mcp.anuragd.me/mcp', { headers: { Host: 'metro-mcp.anuragd.me' } })],
      ['POST invalid Host', new Request('https://metro-mcp.anuragd.me/mcp', { method: 'POST', headers: { Host: 'attacker.example' } })],
      ['POST invalid Origin', new Request('https://metro-mcp.anuragd.me/mcp', { method: 'POST', headers: { Host: 'metro-mcp.anuragd.me', Origin: 'https://attacker.example' } })],
      ['POST invalid URL origin', new Request('https://attacker.example/mcp', { method: 'POST', headers: { Host: 'metro-mcp.anuragd.me' } })],
    ]) {
      await worker.fetch(request as Request, env, executionContext()).catch(error => {
        throw new Error(`unexpected worker failure for ${name}`, { cause: error });
      });
    }

    expect(env.MCP_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(handleMcpRequest).toHaveBeenCalledOnce();
  });

  it('does not create an MCP handler after quota denial', async () => {
    const env = createMockEnv({
      MCP_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: false }) } as unknown as RateLimit,
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    handleMcpRequest.mockClear();
    let bodyPulled = false;
    let bodyCancelled = false;
    const body = new ReadableStream({
      type: 'bytes',
      pull() {
        bodyPulled = true;
      },
      cancel() {
        bodyCancelled = true;
      },
    } as UnderlyingByteSource);

    const response = await worker.fetch(new Request('https://metro-mcp.anuragd.me/mcp', {
      method: 'POST',
      headers: {
        Host: 'metro-mcp.anuragd.me',
        'CF-Connecting-IP': '198.51.100.12',
        'Content-Length': '16777477',
      },
      body,
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }), env, executionContext());

    expect(response.status).toBe(429);
    expect(await response.clone().text()).not.toContain('198.51.100.12');
    expect(String(info.mock.calls[0]?.[0])).not.toContain('198.51.100.12');
    expect(bodyPulled).toBe(false);
    expect(bodyCancelled).toBe(false);
    expect(handleMcpRequest).not.toHaveBeenCalled();
  });

  it('fails closed with the existing generic correlated 500 when the limiter binding throws', async () => {
    const env = createMockEnv({
      MCP_RATE_LIMITER: { limit: vi.fn().mockRejectedValue(new Error('binding failed')) } as unknown as RateLimit,
    });
    handleMcpRequest.mockClear();

    const response = await worker.fetch(new Request('https://metro-mcp.anuragd.me/mcp', {
      method: 'POST',
      headers: { Host: 'metro-mcp.anuragd.me' },
    }), env, executionContext());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_server_error' });
    expect(response.headers.get('x-request-id')).toMatch(/^[A-Za-z0-9._:-]+$/);
    expect(handleMcpRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/authorize'],
    ['POST', '/authorize/decision'],
    ['GET', '/callback'],
    ['POST', '/token'],
    ['POST', '/register'],
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/oauth-protected-resource'],
    ['GET', '/.well-known/oauth-protected-resource/mcp'],
  ])('returns 404 for former OAuth routes through public routing for %s %s', async (method, path) => {
    handleMcpRequest.mockClear();
    const env = createMockEnv({ ASSETS: { fetch: vi.fn().mockResolvedValue(new Response('Not Found', { status: 404 })) } as unknown as Fetcher });

    const response = await worker.fetch(
      new Request(`https://metro-mcp.anuragd.me${path}`, {
        method,
        headers: { Host: 'metro-mcp.anuragd.me' },
      }),
      env,
      executionContext(),
    );

    expect(response.status).toBe(404);
    expect(handleMcpRequest).not.toHaveBeenCalled();
  });

  describe('with multiple allowlisted production custom domains', () => {
    const multiDomainEnv = () => createMockEnv({
      MCP_PUBLIC_ORIGIN: 'https://transitmcp.com',
      MCP_ALLOWED_HOSTNAMES: 'transitmcp.com,metro-mcp.anuragd.me',
      MCP_ALLOWED_ORIGIN_HOSTNAMES: 'transitmcp.com,metro-mcp.anuragd.me',
    });

    it.each(['transitmcp.com', 'metro-mcp.anuragd.me'])(
      'dispatches trusted MCP requests arriving via %s',
      async hostname => {
        handleMcpRequest.mockClear();
        handleMcpRequest.mockResolvedValue(new Response(null, { status: 204 }));

        for (const path of ['/mcp', '/sse']) {
          const response = await worker.fetch(new Request(`https://${hostname}${path}`, {
            method: 'POST',
            headers: { Host: hostname, Origin: `https://${hostname}` },
          }), multiDomainEnv(), executionContext());
          expect(response.status, path).toBe(204);
        }

        expect(handleMcpRequest).toHaveBeenCalledTimes(2);
      },
    );

    it('rejects unknown, insecure, non-default-port, and cross-host requests', async () => {
      for (const request of [
        new Request('https://attacker.example/mcp', {
          method: 'POST',
          headers: { Host: 'attacker.example' },
        }),
        new Request('https://attacker.example/mcp', {
          method: 'POST',
          headers: { Host: 'transitmcp.com' },
        }),
        new Request('http://transitmcp.com/mcp', {
          method: 'POST',
          headers: { Host: 'transitmcp.com' },
        }),
        new Request('https://metro-mcp.anuragd.me:8443/mcp', {
          method: 'POST',
          headers: { Host: 'metro-mcp.anuragd.me:8443' },
        }),
        new Request('https://transitmcp.com/mcp', {
          method: 'POST',
          headers: { Host: 'attacker.example' },
        }),
        new Request('https://transitmcp.com/mcp', {
          method: 'POST',
          headers: { Host: 'transitmcp.com', Origin: 'https://attacker.example' },
        }),
      ]) {
        handleMcpRequest.mockClear();

        const response = await worker.fetch(request, multiDomainEnv(), executionContext());

        expect(response.status, `${request.url} Host=${request.headers.get('Host')}`).toBe(403);
        expect(handleMcpRequest).not.toHaveBeenCalled();
      }
    });
  });

  it.each([
    {
      name: 'production',
      origin: 'https://metro-mcp.anuragd.me',
      env: createMockEnv(),
    },
    {
      name: 'preview',
      origin: 'https://metro-mcp-preview.anuragd.me',
      env: createMockEnv({
        MCP_PUBLIC_ORIGIN: 'https://metro-mcp-preview.anuragd.me',
        MCP_ALLOWED_HOSTNAMES: 'metro-mcp-preview.anuragd.me',
        MCP_ALLOWED_ORIGIN_HOSTNAMES: 'metro-mcp-preview.anuragd.me',
        ENVIRONMENT: 'preview',
      }),
    },
  ])('never invokes anonymous MCP dispatch for non-canonical $name request origins', async deployment => {
    const hostname = new URL(deployment.origin).hostname;
    const insecureOrigin = deployment.origin.replace('https://', 'http://');

    for (const request of [
      new Request(`${insecureOrigin}/mcp`, {
        method: 'POST',
        headers: { Host: hostname },
      }),
      new Request(`${insecureOrigin}/sse`, {
        method: 'POST',
        headers: { Host: hostname },
      }),
      new Request('https://attacker.example/mcp', {
        method: 'POST',
        headers: { Host: hostname },
      }),
    ]) {
      handleMcpRequest.mockClear();

      const response = await worker.fetch(request, deployment.env, executionContext());

      expect(response.status).toBe(403);
      expect(handleMcpRequest).not.toHaveBeenCalled();
    }
  });
});

describe('public page discovery', () => {
  const production = () => createMockEnv({
    MCP_PUBLIC_ORIGIN: 'https://transitmcp.com',
    MCP_ALLOWED_HOSTNAMES: 'transitmcp.com,metro-mcp.anuragd.me',
    MCP_ALLOWED_ORIGIN_HOSTNAMES: 'transitmcp.com,metro-mcp.anuragd.me',
    ASSETS: { fetch: vi.fn(async () => new Response('asset')) } as unknown as Fetcher,
  });

  it.each([
    ['http://transitmcp.com/', '/'],
    ['https://metro-mcp.anuragd.me/docs/?ref=test', '/docs/?ref=test'],
    ['https://transitmcp.com/docs/index.html', '/docs/'],
    ['https://transitmcp.com/index.html', '/'],
    ['https://metro-mcp.anuragd.me/index', '/'],
    ['https://metro-mcp.anuragd.me/docs/index', '/docs/'],
    ['http://metro-mcp.anuragd.me/support', '/support/'],
    ['https://transitmcp.com/terms.html', '/terms/'],
    ['https://metro-mcp.anuragd.me/privacy/', '/privacy/'],
  ])('permanently consolidates %s in one hop for GET and HEAD', async (from, to) => {
    for (const method of ['GET', 'HEAD']) {
      const response = await worker.fetch(new Request(from, { method }), production(), executionContext());
      expect(response.status).toBe(308);
      expect(response.headers.get('location')).toBe('https://transitmcp.com' + to);
    }
  });

  it('keeps the Workers development host readable but out of search', async () => {
    const response = await worker.fetch(new Request('https://metro-mcp.example.workers.dev/docs/'), production(), executionContext());
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    expect(await response.text()).toBe('asset');
  });

  it('serves the canonical page and marks diagnostic responses as non-indexable', async () => {
    const env = production();
    for (const url of ['https://transitmcp.com/docs/', 'https://metro-mcp.anuragd.me/docs/example.js']) {
      const response = await worker.fetch(new Request(url), env, executionContext());
      expect(await response.text()).toBe('asset');
    }
    for (const path of ['/info', '/.well-known/openai-apps-challenge']) {
      const response = await worker.fetch(new Request('https://transitmcp.com' + path), env, executionContext());
      expect(response.status).toBe(200);
      expect(response.headers.get('x-robots-tag')).toBe('noindex');
    }
  });
});
