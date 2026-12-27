// Run with Bun to preview the landing page without local keys or feed snapshots.
import { examples, uptown, downtown, toolRequest } from '../public/live.js';

const origin = 'http://127.0.0.1:4177';
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 4177,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 403 });
    if (url.pathname === '/mcp' && request.method === 'POST') {
      if (request.headers.get('origin') !== origin) return new Response(null, { status: 403 });
      // Rebuild a known example. Never forward caller-supplied credentials or arbitrary tools.
      const body = await request.text();
      const query = [...Object.values(examples), uptown, downtown]
        .map(toolRequest)
        .find((query) => query.body === body);
      if (!query) return new Response(null, { status: 400 });
      const upstream = await fetch('https://transitmcp.com/mcp', { ...query, signal: request.signal });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { 'Content-Type': upstream.headers.get('content-type'), 'Cache-Control': 'no-store' },
      });
    }
    if (request.method === 'GET' && /^\/[\w./-]*$/.test(url.pathname) && !url.pathname.includes('..')) {
      const path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
      const file = Bun.file(import.meta.dir + '/../public' + path);
      if (await file.exists()) return new Response(file, { headers: { 'Cache-Control': 'no-store' } });
    }
    return new Response(null, { status: 404 });
  },
});

console.log('Live landing page preview', server.url.href);
