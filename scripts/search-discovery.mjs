// node scripts/search-discovery.mjs <private snapshot.json> [--submit]
// Dry by default. Never discover submission targets from external links or request logs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

const origin = 'https://transitmcp.com';
const [snapshot, action, ...extra] = process.argv.slice(2);
assert(snapshot && !snapshot.startsWith('-') && (!action || action === '--submit') && !extra.length,
  'Expected a private snapshot filename and optional --submit');
const key = '0160364c985ecf4787f7c28dc7b4d19e';
async function read(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200, url);
  assert.doesNotMatch(response.headers.get('x-robots-tag') ?? '', /\b(noindex|none)\b/i, url);
  return response.text();
}

const previous = JSON.parse(await readFile(snapshot, 'utf8').catch(error => {
  if (error.code === 'ENOENT') return '{}';
  throw error;
}));
const sitemap = await read(origin + '/sitemap.xml');
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
assert.deepEqual([...urls].sort(), ['/', '/docs/', '/privacy/', '/support/', '/terms/'].map(path => origin + path));
const current = {};
for (const url of urls) {
  const html = await read(url);
  assert(html.includes('<link rel="canonical" href="' + url + '">'), url);
  assert.match(html, /<h1\b/i, url);
  assert.doesNotMatch(html, /<meta\b[^>]*\b(noindex|none)\b[^>]*>/i, url);
  current[url] = createHash('sha256').update(html).digest('hex');
}
const changed = urls.filter(url => previous[url] !== current[url]);
console.log(JSON.stringify({ checked: urls.length, changed }));
if (action === '--submit' && changed.length) {
  const proof = await fetch(origin + '/' + key + '.txt', { redirect: 'error', signal: AbortSignal.timeout(15000) });
  assert.equal(proof.status, 200);
  assert.equal((await proof.text()).trim(), key);
  const response = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
    body: JSON.stringify({ host: new URL(origin).host, key, urlList: changed }), signal: AbortSignal.timeout(30000),
  });
  console.log('IndexNow HTTP', response.status);
  assert([200, 202].includes(response.status));
  await writeFile(snapshot + '.tmp', JSON.stringify(current) + '\n');
  await rename(snapshot + '.tmp', snapshot);
}
