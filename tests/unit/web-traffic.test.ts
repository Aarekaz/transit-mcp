import { describe, expect, it, vi } from 'vitest';
import { createMockEnv } from '../setup';

vi.mock('../../src/mcp-agent', () => ({ MetroMcpAgent: class {} }));
import worker from '../../src/index';

const origin = 'https://transitmcp.com';
const navigation = {
  'user-agent': 'Mozilla/5.0 Chrome/136.0.0.0 Safari/537.36',
  'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1',
};

async function visit({
  url = '/', headers = {}, method = 'GET', status = 200, type = 'text/html; charset=utf-8',
  cf = {}, preview = false, fail = false,
}: {
  url?: string; headers?: Record<string, string>; method?: string; status?: number;
  type?: string; cf?: object; preview?: boolean; fail?: boolean;
}) {
  const request = new Request(new URL(url, origin), { method, headers: { ...navigation, ...headers } });
  Object.defineProperty(request, 'cf', { value: cf });
  const run = vi.fn(async () => { if (fail) throw new Error('unavailable'); });
  const bind = vi.fn(() => ({ run }));
  const prepare = vi.fn(() => ({ bind }));
  const env = createMockEnv({
    MCP_PUBLIC_ORIGIN: origin, MCP_ALLOWED_HOSTNAMES: 'transitmcp.com,metro-mcp.anuragd.me',
    ENVIRONMENT: preview ? 'preview' : 'production',
    WEB_COUNTS: { prepare } as unknown as D1Database,
    ASSETS: { fetch: async () => new Response('unchanged', { status, headers: { 'content-type': type } }) } as unknown as Fetcher,
  });
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
  const response = await worker.fetch(request, env, ctx);
  await Promise.all(pending);
  return { response, prepare, bind, run };
}

describe('anonymous website totals', () => {
  it.each([
    ['https://www.google.co.uk/search?q=private', 'search'],
    ['https://www.bing.com/search?q=test', 'search'],
    ['https://duckduckgo.com/', 'search'],
    ['https://search.brave.com/', 'search'],
    ['https://gemini.google.com/app/private', 'ai'],
    ['https://chat.openai.com/', 'ai'],
    ['https://chatgpt.com/', 'ai'],
    ['https://www.perplexity.ai/', 'ai'],
    ['https://claude.ai/', 'ai'],
    ['https://copilot.microsoft.com/', 'ai'],
    ['https://mail.google.com/', 'other'],
    ['https://google.com.example.org/', 'other'],
    ['https://notchatgpt.com/', 'other'],
    ['https://chatgpt.com@example.org/', 'other'],
    ['junk', 'unknown'],
    ['', 'unknown'],
  ])('counts %s once without retaining the URL', async (referer, channel) => {
    const { run, prepare, bind } = await visit({ headers: { referer }, url: '/docs/?q=private' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining(channel + '_activated'));
    expect(bind).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(JSON.stringify(prepare.mock.calls)).not.toContain('private');
  });

  it.each<Parameters<typeof visit>[0] & { bucket: string }>([
    { url: '/?utm_source=chatgpt.com', bucket: 'ai_tag_activated' },
    { url: '/?utm_source=Google', bucket: 'search_tag_activated' },
    { url: '/?utm_source=other', bucket: 'unknown_activated' },
    { url: '/?utm_source=google', headers: { referer: 'https://claude.ai' }, bucket: 'ai_activated' },
    { url: '/terms/', headers: { 'sec-fetch-user': '' }, bucket: 'unknown_navigation' },
    { url: '/support/', headers: { 'sec-fetch-mode': '', 'sec-fetch-dest': '', 'sec-fetch-user': '' }, bucket: 'unknown_uncertain' },
  ])('separates $bucket', async ({ url, headers, bucket }) => {
    const { prepare } = await visit({ url, headers });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining(bucket));
  });

  it.each<Parameters<typeof visit>[0]>([
    { method: 'HEAD' }, { status: 404 }, { type: 'application/json' },
    { url: '/docs' }, { url: '/home.js' }, { url: '/mcp' }, { url: '/info' }, { preview: true },
    { url: 'https://metro-mcp.anuragd.me/' }, { url: 'https://preview.workers.dev/' },
    { headers: { referer: origin + '/docs/' } }, { headers: { referer: 'https://metro-mcp.anuragd.me/' } },
    { headers: { range: 'bytes=99999-' } }, { headers: { range: 'bytes=0-1' } },
    { headers: { 'sec-fetch-site': 'same-origin' } }, { headers: { 'sec-fetch-dest': 'iframe' } },
    { headers: { 'sec-purpose': 'prefetch;prerender' } }, { headers: { purpose: 'prefetch' } },
    { headers: { 'user-agent': 'curl/8.7.1' } }, { headers: { 'user-agent': 'Mozilla/5.0 HeadlessChrome/135' } },
    { headers: { 'user-agent': 'Mozilla/5.0 ChatGPT-User/1.0', referer: 'https://chatgpt.com' } },
    { cf: { verifiedBotCategory: 'AI Search' } }, { cf: { botManagement: { verifiedBot: true } } },
  ])('skips non-landings and automation %#', async options => {
    const { prepare } = await visit(options);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('serves the unmodified page when the counter is unavailable', async () => {
    const { response, run } = await visit({ url: '/privacy/', fail: true });
    expect(run).toHaveBeenCalledOnce();
    expect(response.status).toBe(200);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(await response.text()).toBe('unchanged');
  });
});
