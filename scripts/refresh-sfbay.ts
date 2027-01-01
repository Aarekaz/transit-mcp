import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { buildCompactBand } from '../src/transit/planner/compact';
import { compactKey } from '../src/transit/planner/network-plan';
import { serviceDateAtInstant, shiftServiceDate } from '../src/transit/planner/service-day';
import { decodeDiscoveryIndex, decodeScheduleShard, decodePlacesIndex, sha256 } from '../src/transit/gtfs/static/shards';
import { parseTransitRef } from '../src/transit/core/refs';
import { staticVersion } from '../src/transit/gtfs/realtime/snapshot-store';
import type { ArtifactManifestV2 } from '../src/transit/gtfs/static/schema';

// GitHub mints a short-lived bearer for this workflow. No account or bucket credentials.
const publisher = 'https://transit-sf511-publisher.aarekaz.workers.dev';
let expires = 0, credential: Promise<string>;
async function token() {
  if (expires > Date.now()) return credential;
  expires = Date.now() + 180_000;
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL!);
  url.searchParams.set('audience', publisher);
  credential = fetch(url, { headers: { authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN }, redirect: 'error' })
    .then(async response => {
      assert(response.ok, 'GitHub OIDC token unavailable');
      const { value } = await response.json() as { value: string };
      assert(value);
      return value;
    });
  return credential;
}
async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('authorization', 'Bearer ' + await token());
  const response = await fetch(publisher + path, { ...options, redirect: 'error', headers, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(path + ' HTTP ' + response.status + ' ' + (await response.text()).slice(0, 160));
  return response;
}
const today = serviceDateAtInstant(Date.now(), 'America/Los_Angeles');
const dir = await mkdtemp(join(tmpdir(), 'sf511-'));
const build = join(dir, 'build');
const state = await (await api('/status')).json();
assert(!state.pendingSince, 'Another 511 publication is awaiting verification');
if (state.published === state.source.sha256 && state.through >= shiftServiceDate(today, 7) && process.env.REBUILD !== 'true') {
  console.info('Unchanged 511 archive, service through', state.through);
  process.exit(0);
}
console.info('Preparing 511 source', state.source.sha256, 'on', today);
const jar = join(dir, 'validator.jar');
const download = await fetch('https://github.com/MobilityData/gtfs-validator/releases/download/v8.0.1/gtfs-validator-8.0.1-cli.jar');
assert(download.ok, 'Cannot retrieve pinned validator');
await Bun.write(jar, await download.arrayBuffer());
await Bun.write(join(dir, 'state.json'), JSON.stringify(state.source));
await Bun.write(join(dir, 'sf511.zip'), await (await api('/source')).arrayBuffer());
// Isolate the external verifier and GTFS compiler from the runner's OIDC credentials.
const compiler = Bun.spawn(['bun', 'scripts/prepare-sfbay.ts', jar, dir], {
  env: { PATH: process.env.PATH!, HOME: process.env.HOME!, LANG: 'C.UTF-8', TZ: 'UTC' },
  stdout: 'inherit', stderr: 'inherit',
});
assert.equal(await compiler.exited, 0, '511 validation or compilation failed');
const manifestFile = Bun.file(join(build, 'manifest.json'));
const manifest: ArtifactManifestV2 = await manifestFile.json();
const { artifactVersion } = await staticVersion(manifest);
const objects = [...manifest.discoveries, ...manifest.places ?? [], ...manifest.shards];
type FileRef = { key: string; sha256: string; byteLength: number };
async function read(ref: FileRef) {
  const bytes = new Uint8Array(await Bun.file(join(build, ref.key)).arrayBuffer());
  assert(bytes.length === ref.byteLength && await sha256(bytes) === ref.sha256, 'Build object integrity failure');
  return bytes;
}
const descriptor = manifest.discoveries[0]!;
const discovery = decodeDiscoveryIndex(await read(descriptor));
assert(discovery.stops.length >= 18_000 && discovery.routes.length >= 600, 'Unexpected loss of regional stops or routes');
assert.equal(decodePlacesIndex(await read(manifest.places![0]!)).discoverySha256, descriptor.sha256);
const compact: FileRef[] = [], counts = new Map<string, number>();
// A healthy regional total can still hide a missing operator. Verify the
// compiled rides, including holidays, independently of the calendar patch.
const expected: Record<string, number[]> = {
  AF: [7, 7, 7, 0, 0, 0, 0], EE: [0, 0, 0, 16, 16, 16, 16],
  EM: [0, 44, 31, 133, 133, 133, 133], GP: [71, 71, 71, 32, 32, 32, 32],
  TF: [0, 26, 26, 28, 28, 28, 28], VC: [0, 101, 0, 158, 158, 158, 158],
  VN: [0, 176, 52, 279, 279, 279, 279],
};
const agencies = new Map(discovery.routes.map(route => [route.ref, parseTransitRef(route.agencyRef)!.id]));
const byOperator = new Map<string, Map<string, number>>();
const source = manifest.sources[0]!;
assert.equal(source.derivedFrom?.archiveSha256 ?? source.archiveSha256, state.source.sha256);
for (const item of manifest.shards) {
  const shard = decodeScheduleShard(await read(item));
  assert(shard.source.archiveSha256 === source.archiveSha256 && shard.source.sha256 === source.sha256
    && shard.window.startDate === item.window.startDate);
  const day = shard.window.startDate;
  counts.set(day, (counts.get(day) ?? 0) + shard.trips.length);
  const daily = byOperator.get(day) ?? new Map<string, number>();
  for (const trip of shard.trips) {
    const agency = agencies.get(trip.routeRef)!;
    daily.set(agency, (daily.get(agency) ?? 0) + 1);
  }
  byOperator.set(day, daily);
  const key = compactKey('sfbay', item.sha256, descriptor.sha256);
  const packed = buildCompactBand(shard, discovery, item.sha256, descriptor.sha256);
  await Bun.write(join(build, key), packed);
  compact.push({ key, sha256: await sha256(packed), byteLength: packed.length });
}
for (let n = -1; n <= 12; n++) {
  const day = shiftServiceDate(today, n);
  assert((counts.get(day) ?? 0) >= 13_000, 'Unexpected loss of regional trips on ' + day);
}
// These holiday Mondays fall outside the January 1–7 checks. Only enforce
// the exact reviewed ferry version, never project it onto a later native feed.
if (manifest.calendarSupplement?.operatorEndDates?.AF === '20270331') {
  for (const day of ['20270101', '20270109', '20270118', '20270215', '20270328']) {
    if (byOperator.has(day)) assert.equal(byOperator.get(day)?.get('AF'), 7, 'Public Tiburon ferry trips on ' + day);
  }
}
for (const [agency, trips] of Object.entries(expected)) {
  const actual = trips.map((_, index) => {
    const perDay = byOperator.get('2027010' + (index + 1));
    return perDay ? perDay.get(agency) ?? 0 : null;
  });
  if (manifest.calendarSupplement?.operators.includes(agency)) {
    assert(actual.every((count, i) => count === null || count === trips[i]), 'Calendar mismatch for ' + agency);
  } else {
    // The compiler includes yesterday for overnight trips. An agency trimming
    // past service from a new feed must not block today's regional refresh.
    assert(actual.every((count, i) => '2027010' + (i + 1) < today || count === null || !trips[i] || count > 0), 'Missing January service for ' + agency + ' ' + JSON.stringify(actual));
  }
  if (actual.some(count => count !== null)) console.info('January 1–7', agency, JSON.stringify(actual));
}
const sizes = await (await api('/inventory')).json() as Record<string, number>;
const files = [...objects, ...compact];
// Exercise every immutable upload path on a forced rebuild, even if the
// publisher already holds the entire timetable. Existing bytes must match.
const samples = new Set(process.env.REBUILD === 'true'
  ? [descriptor.key, manifest.places![0]!.key, manifest.shards[0]!.key, compact[0]!.key] : []);
const uploads = files.filter(file => sizes[file.key] !== file.byteLength || samples.has(file.key));
console.info('Verified', objects.length, 'timetable and', compact.length, 'search files. Uploading', uploads.length);
let next = 0;
await Promise.all(Array.from({ length: 12 }, async () => {
  while (next < uploads.length) {
    const item = uploads[next++]!, bytes = await read(item);
    for (let attempt = 0; ; attempt++) {
      try {
        await api('/' + item.key, { method: 'PUT', headers: { 'x-sha256': item.sha256 }, body: bytes });
        break;
      } catch (error) {
        if (attempt >= 3) throw error;
        await Bun.sleep(1000 * 2 ** attempt);
      }
    }
  }
}));
const body = await manifestFile.text();
const response = await api('/publish', { method: 'POST', headers: { 'if-match': state.current, 'x-sha256': artifactVersion }, body });
const result = await response.json();
console.info('511 publication', artifactVersion, result.result);
if (result.result === 'unchanged') process.exit(0);
assert.equal(result.artifactVersion, artifactVersion);

async function publicTool(name: string, args: Record<string, unknown>) {
  const res = await fetch('https://transitmcp.com/mcp', { method: 'POST', signal: AbortSignal.timeout(40_000),
    headers: { 'user-agent': 'transit-schedule-probe', 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const raw = await res.text();
  const reply = raw.startsWith('{') ? JSON.parse(raw) : raw.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6))).find(r => r.id === 1);
  return reply?.result?.structuredContent;
}
async function openTrip(departAt: string) {
  const plan = await publicTool('plan_trip', { coverage: 'sfbay', origin: { query: 'SFO' }, destination: { query: 'Powell St' }, departAt });
  assert(plan?.itineraries?.[0]?.artifactVersion === artifactVersion && plan.sources.some((s: { scheduleVersion: string }) => s.scheduleVersion === manifest.sources[0]!.sha256),
    'Public SFO journey failed or cited another schedule');
  console.info('SFO to Powell St', plan.status, plan.itineraries[0].arrivalTime);
}
// A fresh trip match is independent of the timetable proof. The publisher also
// enforces a rollback deadline if this process is interrupted or loses access.
const last = shiftServiceDate(today, 12);
const midday = (day: string) => day.slice(0, 4) + '-' + day.slice(4, 6) + '-' + day.slice(6) + 'T12:00:00-08:00';
for (let attempt = 0; attempt < 18; attempt++) {
  try {
    const board = await publicTool('get_departures', { coverage: 'sfbay', stop: 'SFO', limit: 6 });
    assert(board?.sources?.some((s: { kind: string; scheduleVersion: string; ageSeconds: number | null }) =>
      s.kind === 'trip_updates' && s.scheduleVersion === manifest.sources[0]!.sha256 && s.ageSeconds !== null && s.ageSeconds <= 180),
      'Waiting for a fresh published 511 snapshot');
    // Wake the slower alert and position feeds for the new version too.
    if (attempt === 0) await Promise.allSettled(['get_service_status', 'get_vehicle_status'].map(name =>
      publicTool(name, { coverage: 'sfbay', stop: 'SFO' })));
    await openTrip(midday(shiftServiceDate(today, 1)));
    await openTrip(midday(last));
    const check = await (await api('/confirm', { method: 'POST', headers: { 'if-match': artifactVersion } })).json();
    console.info('Canary', check.result, 'matched', check.match?.matched, 'of', check.match?.eligible);
    if (check.result === 'verified') process.exit(0);
    if (check.result === 'rolled_back') break;
  } catch (error) { console.warn(error instanceof Error ? error.message : 'Canary unavailable'); }
  await Bun.sleep(30_000);
}
throw new Error('511 publication did not pass the live gate. The publisher restores the prior schedule on timeout.');
