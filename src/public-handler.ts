import { countLanding } from './web-traffic';
import type { Config } from './config';
import { loadConfig } from './config';
import { getServerInfo } from './server-info';
import type { Env } from './types';
import { canaryHealthResponse } from './canary';
import { scheduleHealth } from './transit/schedule-readiness';

const OPENAI_APPS_CHALLENGE = 'A4dphR5uRWU44rm5ytkVkwHt8wj3aJmxoRja8nLMnsg';

const pagePaths = new Map<string, string>();
for (const path of ['/', '/docs/', '/privacy/', '/support/', '/terms/']) {
  const aliases = [path, path + 'index', path + 'index.html'];
  if (path !== '/') aliases.push(path.slice(0, -1), path.slice(0, -1) + '.html');
  for (const alias of aliases) pagePaths.set(alias, path);
}

/** Serve public server metadata and static assets. */
export async function handlePublicRequest(
  request: Request,
  env: Env,
  config: Config = loadConfig(env),
  ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const { pathname, origin, hostname, search } = url;

  // Only the five public documents have a preferred address. Never move a
  // transport, discovery endpoint, arbitrary asset, preview or local request.
  if ((request.method === 'GET' || request.method === 'HEAD') && config.app.environment === 'production'
    && config.mcp.allowedHostnames.includes(hostname)) {
    const path = pagePaths.get(pathname);
    if (path && (origin !== config.mcp.publicOrigin || pathname !== path)) {
      return Response.redirect(config.mcp.publicOrigin + path + search, 308);
    }
  }

  if (pathname === '/info' && request.method === 'GET') {
    const now = Date.now();
    const info = getServerInfo(config.mcp.publicOrigin, new Date(now).toISOString(), env);
    return new Response(JSON.stringify({ ...info, schedules: await scheduleHealth(env, now) }, null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    });
  }
  if (pathname === '/health/deep' && request.method === 'GET') return canaryHealthResponse(env);
  if (pathname === '/.well-known/openai-apps-challenge' && request.method === 'GET') {
    return new Response(OPENAI_APPS_CHALLENGE, {
      headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'X-Robots-Tag': 'noindex' },
    });
  }
  if (request.method === 'GET' || request.method === 'HEAD') {
    const asset = await env.ASSETS.fetch(request);
    if (hostname.endsWith('.workers.dev') || config.app.environment === 'preview') {
      const response = new Response(asset.body, asset);
      response.headers.set('X-Robots-Tag', 'noindex');
      return withByteRange(request, response);
    }
    const response = await withByteRange(request, asset);
    if (ctx && env.WEB_COUNTS && config.app.environment === 'production'
      && request.method === 'GET' && origin === config.mcp.publicOrigin && pagePaths.get(pathname) === pathname
      && response.status === 200 && response.headers.get('content-type')?.startsWith('text/html')) {
      ctx.waitUntil(countLanding(env.WEB_COUNTS, request, url, config.mcp.allowedHostnames).catch(() => {}));
    }
    return response;
  }
  return new Response('Not Found', { status: 404 });
}

/** The asset binding answers a Range request with the whole file. Apple's players
 * (iMessage link previews, Safari) will not play an MP4 without 206 Partial Content. */
async function withByteRange(request: Request, response: Response): Promise<Response> {
  if (response.status !== 200 || !response.body || response.headers.has('Content-Encoding')) return response;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range')?.trim() ?? '');
  if (!range) {
    if (!response.headers.get('Content-Type')?.startsWith('video/')) return response;
    const headers = new Headers(response.headers); headers.set('Accept-Ranges', 'bytes');
    return new Response(response.body, { status: 200, headers });
  }
  const body = new Uint8Array(await response.arrayBuffer()), size = body.length;
  const [, from, to] = range;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  const headers = new Headers(response.headers); headers.set('Accept-Ranges', 'bytes'); headers.delete('Content-Length');
  if ((!from && !to) || start > end || start >= size) {
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}
