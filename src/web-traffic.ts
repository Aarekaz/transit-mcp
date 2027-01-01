// Website totals only. No per-request records or raw header values reach storage.
const assistants = new Set([
  'chatgpt.com', 'chat.openai.com', 'claude.ai', 'perplexity.ai', 'gemini.google.com',
  'copilot.microsoft.com', 'grok.com', 'chat.deepseek.com', 'chat.mistral.ai',
  'you.com', 'meta.ai', 'poe.com', 'aistudio.google.com', 'notebooklm.google.com',
]);
const engines = new Set([
  'google.com', 'google.co.uk', 'google.ca', 'google.com.au', 'google.co.in', 'google.de',
  'google.fr', 'google.es', 'google.it', 'google.co.jp', 'google.com.br', 'google.com.np',
  'bing.com', 'cn.bing.com', 'duckduckgo.com', 'html.duckduckgo.com', 'search.yahoo.com',
  'search.brave.com', 'ecosia.org', 'startpage.com', 'baidu.com', 'yandex.com', 'yandex.ru',
  'search.yahoo.co.jp', 'search.naver.com', 'kagi.com', 'qwant.com',
]);

function source(referrer: string | null, url: URL, internal: string[]) {
  if (referrer) {
    let ref: URL;
    try { ref = new URL(referrer); } catch { return 'unknown'; }
    if (ref.protocol !== 'https:' && ref.protocol !== 'http:') return 'unknown';
    const host = ref.hostname.replace(/^www\./, '').replace(/\.$/, '');
    if (internal.includes(host)) return null;
    if (assistants.has(host)) return 'ai';
    if (engines.has(host)) return 'search';
    return 'other';
  }

  // Tags are self-declared and don't establish a referring site.
  const tag = url.searchParams.get('utm_source')?.toLowerCase() ?? '';
  if (assistants.has(tag) || ['chatgpt', 'claude', 'perplexity', 'gemini', 'copilot', 'grok'].includes(tag)) return 'ai_tag';
  if (engines.has(tag) || ['google', 'bing', 'duckduckgo'].includes(tag)) return 'search_tag';
  return 'unknown';
}

function evidence(request: Request) {
  const { headers } = request;
  const cf = request.cf as { verifiedBotCategory?: string; botManagement?: { verifiedBot?: boolean } } | undefined;
  if (cf?.verifiedBotCategory || cf?.botManagement?.verifiedBot) return null;
  const agent = headers.get('user-agent') ?? '';
  if (!agent || /bot|spider|crawl|preview|headless|lighthouse|phantomjs|curl|wget|python|httpclient|go-http|node-fetch|undici|axios|postman|uptime|monitor|chatgpt-user|claude-user|perplexity-user|googleother|facebookexternalhit|slurp/i.test(agent)) return null;
  if (['purpose', 'sec-purpose', 'x-purpose'].some(h => /prefetch|prerender|preview/i.test(headers.get(h) ?? ''))) return null;
  if (headers.get('sec-fetch-site') === 'same-origin') return null;

  const mode = headers.get('sec-fetch-mode');
  const dest = headers.get('sec-fetch-dest');
  if ((mode && mode !== 'navigate') || (dest && dest !== 'document')) return null;
  if (!mode || !dest || !/Mozilla\/5\.0/i.test(agent)) return 'uncertain';
  // User activation is a browser signal, not proof that the visitor is human.
  return headers.get('sec-fetch-user') === '?1' ? 'activated' : 'navigation';
}

export async function countLanding(db: D1Database, request: Request, url: URL, internal: string[]) {
  const signal = evidence(request);
  if (!signal) return;
  const channel = source(request.headers.get('referer'), url, internal);
  if (!channel) return;

  // Both parts are closed sets of literal column names. Only the UTC date is bound.
  const counter = channel + '_' + signal;
  await db.prepare(
    `INSERT INTO web_totals (day, ${counter}) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET ${counter} = ${counter} + 1`,
  ).bind(new Date().toISOString().slice(0, 10)).run();
}
