import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { SFBAY_COVERAGE } from './regions/sfbay';
import { SF511_QUOTA_NAMESPACE, StaticArtifactStore, staticVersion } from './transit/gtfs/realtime/snapshot-store';
import { collectGarbage } from './transit/gtfs/refresh/refresh';
import type { ArtifactManifestV2 } from './transit/gtfs/static/schema';
import { canonicalJson, sha256 } from './transit/gtfs/static/shards';
import { parseCompactBand } from './transit/planner/compact';
import { compactKey } from './transit/planner/network-plan';
import { serviceDateAtInstant, shiftServiceDate } from './transit/planner/service-day';
import { scheduleReadiness } from './transit/schedule-readiness';

// This is a separate Worker. It has no route, secret or tool on the public MCP server.
export interface PublisherEnv { ARTIFACTS: R2Bucket; HUB: DurableObjectNamespace }
const issuer = 'https://token.actions.githubusercontent.com';
const signingKeys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const audience = 'https://transit-sf511-publisher.aarekaz.workers.dev';
const workflow = 'Aarekaz/transit-mcp/.github/workflows/sfbay.yml@refs/heads/main';
const pointerKey = 'artifacts/sfbay/v2/current.json';
const hash = /^[a-f0-9]{64}$/;
interface Pointer { current: string; previous?: string; pendingSince?: number; rollbackPrevious?: string }
interface Snapshot { pointer: Pointer; etag: string }
interface Match { artifactVersion: string; eligible: number; rate: number; atSeconds: number }
interface Source { sha256: string; checkedAt: number; retrievedAt: string }

export function authorizedRun(p: JWTPayload): boolean {
  return p.repository_id === '1122950574' && p.repository_owner_id === '36888347' && p.ref === 'refs/heads/main'
    && p.workflow_ref === workflow && (!p.job_workflow_ref || p.job_workflow_ref === workflow)
    && (p.event_name === 'schedule' || p.event_name === 'workflow_dispatch');
}
async function authorized(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, signingKeys, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat'], maxTokenAge: '6m' });
    return authorizedRun(payload);
  } catch { return false; }
}
function ensure(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}
async function snapshot(bucket: R2Bucket): Promise<Snapshot> {
  const object = await bucket.get(pointerKey);
  ensure(object, 'Missing published pointer');
  const pointer = await object.json<Pointer>();
  ensure(hash.test(pointer.current), 'Invalid current version');
  return { pointer, etag: object.etag };
}
async function move(bucket: R2Bucket, etag: string, pointer: Pointer) {
  ensure(await bucket.put(pointerKey, JSON.stringify(pointer) + '\n', {
    onlyIf: { etagMatches: etag }, httpMetadata: { contentType: 'application/json' },
  }), 'Concurrent publication');
}
async function stats(hub: DurableObjectNamespace) {
  const response = await hub.get(hub.idFromName(SF511_QUOTA_NAMESPACE)).fetch('https://region-feed-hub.internal/stats?feed=sf511');
  return response.ok ? response.json<Match | null>() : null;
}

// A canceled runner cannot leave an unchecked version live indefinitely.
export async function checkPending(bucket: R2Bucket, { pointer, etag }: Snapshot, match: Match | null, now: number, journeys: boolean) {
  const { current, previous, pendingSince } = pointer;
  if (!pendingSince || !previous) return 'idle';
  const fresh = match && match.artifactVersion === current && match.eligible >= 20
    && match.atSeconds >= Math.floor(pendingSince / 1000) && Math.abs(now / 1000 - match.atSeconds) <= 360;
  if (fresh && match.rate >= 0.95 && journeys) {
    await move(bucket, etag, { current, previous });
    return 'verified';
  }
  if (fresh && match.rate < 0.95 || now - pendingSince >= 15 * 60_000) {
    // Never put the failed candidate in the position used for automatic roll-forward.
    await move(bucket, etag, { current: previous, previous: pointer.rollbackPrevious });
    return 'rolled_back';
  }
  return 'pending';
}

export function objectKey(key: string, digest: string) {
  if (!hash.test(digest)) return false;
  if (/^compact\/sfbay\/[a-f0-9]{64}-[a-f0-9]{16}\.bin$/.test(key)) return true;
  if (!key.includes('/' + digest + '.')) return false;
  return /^artifacts\/sfbay\/v2\/sf511\/(?:\d{8}\/\d{6}\/[a-f0-9]{64}\.bin|(?:places|discovery)\/[a-f0-9]{64}\.json)$/.test(key);
}
async function stage(bucket: R2Bucket, key: string, request: Request) {
  const digest = request.headers.get('x-sha256') ?? '';
  const size = Number(request.headers.get('content-length'));
  ensure(objectKey(key, digest) && size > 0 && size <= 24 * 1024 * 1024, 'Invalid upload');
  const bytes = new Uint8Array(await request.arrayBuffer());
  ensure(bytes.length === size && await sha256(bytes) === digest, 'Upload integrity');
  if (key.startsWith('compact/')) {
    const { header } = parseCompactBand(bytes);
    ensure(header.coverageId === 'sfbay' && header.feedId === 'sf511'
      && key === compactKey('sfbay', header.shardSha256, header.discoverySha256), 'Compact identity');
  }
  const saved = await bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: '*' }, sha256: digest });
  if (!saved) {
    const existing = await bucket.get(key);
    ensure(existing?.size === size && await sha256(new Uint8Array(await existing.arrayBuffer())) === digest, 'Immutable key conflict');
  }
  return new Response(null, { status: 204 });
}
async function inventory(bucket: R2Bucket) {
  const sizes: Record<string, number> = {};
  for (const prefix of ['artifacts/sfbay/v2/sf511/', 'compact/sfbay/']) {
    let cursor: string | undefined;
    do {
      const page: R2Objects = await bucket.list({ prefix, cursor });
      for (const item of page.objects) sizes[item.key] = item.size;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  return sizes;
}

async function source(bucket: R2Bucket) {
  const state = await (await bucket.get('sources/sfbay/state.json'))?.json<Source>();
  ensure(state && hash.test(state.sha256) && Date.now() - state.checkedAt < 30 * 3600_000, '511 archive collector overdue');
  return state;
}
async function publish(bucket: R2Bucket, request: Request, prior: Snapshot) {
  const raw = await request.text(), manifest = JSON.parse(raw) as ArtifactManifestV2;
  ensure(raw.length <= 2 * 1024 * 1024 && manifest.coverageId === 'sfbay' && manifest.sources.length === 1
    && manifest.sources[0]?.feedId === 'sf511' && manifest.validator?.version === '8.0.1'
    && manifest.discoveries.length === 1 && manifest.places?.length === 1, 'Manifest identity');
  const { artifactVersion } = await staticVersion(manifest);
  ensure(artifactVersion === request.headers.get('x-sha256') && raw === canonicalJson(manifest) + '\n', 'Manifest integrity');
  const today = serviceDateAtInstant(Date.now(), 'America/Los_Angeles');
  const [ready] = scheduleReadiness(SFBAY_COVERAGE, manifest, Date.now()).feeds;
  ensure(ready?.through && ready.through >= shiftServiceDate(today, 11), 'Insufficient schedule window');
  const sizes = await inventory(bucket);
  for (const entry of [...manifest.discoveries, ...manifest.places, ...manifest.shards]) {
    ensure(entry.feedId === 'sf511' && objectKey(entry.key, entry.sha256) && sizes[entry.key] === entry.byteLength, 'Missing timetable file');
  }
  const discovery = manifest.discoveries[0]!.sha256;
  ensure(manifest.places[0]?.discoverySha256 === discovery && manifest.shards.every(shard =>
    sizes[compactKey('sfbay', shard.sha256, discovery)]), 'Incomplete search index');
  const state = await source(bucket);
  ensure(state.sha256 === (manifest.sources[0].derivedFrom?.archiveSha256 ?? manifest.sources[0].archiveSha256) && state.retrievedAt === manifest.sources[0].retrievedAt, 'Superseded archive');
  const current = prior.pointer.current;
  if (artifactVersion === current) return Response.json({ result: 'unchanged' });
  ensure(!prior.pointer.pendingSince && current === request.headers.get('if-match'), 'Stale build');
  await new StaticArtifactStore(bucket).read(current);
  await bucket.put('artifacts/sfbay/v2/manifests/' + artifactVersion + '.json', raw, { sha256: artifactVersion });
  await move(bucket, prior.etag, { current: artifactVersion, previous: current, rollbackPrevious: prior.pointer.previous, pendingSince: Date.now() });
  return Response.json({ result: 'pending', artifactVersion });
}

export default {
  async fetch(request: Request, env: PublisherEnv, ctx: ExecutionContext) {
    if (!await authorized(request)) return new Response(null, { status: 404 });
    const route = new URL(request.url).pathname, bucket = env.ARTIFACTS;
    try {
      if (request.method === 'PUT') return await stage(bucket, route.slice(1), request);
      if (route === '/inventory' && request.method === 'GET') return Response.json(await inventory(bucket));
      const prior = await snapshot(bucket);
      if (route === '/status' && request.method === 'GET') {
        const { manifest } = await new StaticArtifactStore(bucket).read(prior.pointer.current);
        return Response.json({ ...prior.pointer, source: await source(bucket), published: manifest.sources[0]?.derivedFrom?.archiveSha256 ?? manifest.sources[0]?.archiveSha256,
          through: scheduleReadiness(SFBAY_COVERAGE, manifest, Date.now()).feeds[0]?.through });
      }
      if (route === '/source' && request.method === 'GET') {
        const state = await source(bucket);
        const archive = await bucket.get('sources/sfbay/' + state.sha256 + '.zip');
        ensure(archive, 'Missing archive');
        return new Response(archive.body);
      }
      if (route === '/publish' && request.method === 'POST') return await publish(bucket, request, prior);
      if (route === '/confirm' && request.method === 'POST') {
        ensure(request.headers.get('if-match') === prior.pointer.current, 'Build is not current');
        const match = await stats(env.HUB);
        const result = await checkPending(bucket, prior, match, Date.now(), true);
        if (result === 'verified') ctx.waitUntil(source(bucket).then(state => collectGarbage(bucket, 'sfbay', state.sha256, Date.now())));
        return Response.json({ result, match });
      }
      return new Response(null, { status: 404 });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message.slice(0, 120) : 'Publication failed' }, { status: 409 });
    }
  },
  async scheduled(_controller: ScheduledController, env: PublisherEnv) {
    const prior = await snapshot(env.ARTIFACTS);
    if (prior.pointer.pendingSince) {
      const match = await stats(env.HUB).catch(() => null);
      console.info('511 publication', await checkPending(env.ARTIFACTS, prior, match, Date.now(), false));
    }
  },
};
