import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANARY_KEY, canaryHealthResponse } from '../../src/canary';
import { handlePublicRequest } from '../../src/public-handler';
import { getCoverage } from '../../src/transit/core/coverage';
import { canonicalJson } from '../../src/transit/gtfs/static/shards';
import { scheduleReadiness } from '../../src/transit/schedule-readiness';
import { bandedArtifact, callTool, composeFeed, DC_FILES, liveEnv, NOW } from '../helpers/dc-nyc-realtime';
import { realtimeFixture } from '../helpers/realtime-fixture';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); });

describe('published schedule readiness', () => {
  it('preflights an offline SF manifest without writing to the build or invoking Wrangler', async () => {
    const { manifest } = await realtimeFixture();
    const directory = mkdtempSync(join(tmpdir(), 'schedule-readiness-'));
    try {
      writeFileSync(join(directory, 'manifest.json'), canonicalJson(manifest) + '\n');
      const run = (at: string) => spawnSync('bun', ['scripts/check-schedule-readiness.ts', directory, at], { encoding: 'utf8' });
      const good = run(NOW);
      expect(good.status, good.stderr).toBe(0);
      expect(JSON.parse(good.stdout)).toMatchObject({ coverage: 'sfbay', feeds: [{ status: 'current', through: '20261231' }] });
      const expired = run('2027-01-01T08:00:00Z');
      expect(expired.status).toBe(1);
      expect(JSON.parse(expired.stdout)).toMatchObject({ localDate: '20270101', feeds: [{ status: 'expired' }] });
      expect(readdirSync(directory)).toEqual(['manifest.json']);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('checks only enabled manifests on discovery and sees new publications and local expiry immediately', async () => {
    const { db } = await bandedArtifact('dc');
    const env = liveEnv(db, { TRANSIT_COVERAGE_MODES: '{"dc":"on","nyc":"dark"}' });
    const list = async (args = {}) => (await callTool(env, 'find_transit', args)).structuredContent.coverages;
    db.reads.length = 0;
    const regions = await list();
    expect(regions.find((region: { id: string }) => region.id === 'dc')).toMatchObject({
      available: true, scheduleReadiness: { localDate: '20261019', feeds: [
        { feedId: 'wmata', status: 'current', through: '20261021' },
        { feedId: 'wmata_bus', status: 'missing', through: null },
      ] },
    });
    expect(regions.find((region: { id: string }) => region.id === 'nyc')).not.toHaveProperty('scheduleReadiness');
    expect(db.reads).toEqual(['artifacts/dc/v2/current.json', expect.stringMatching(/^artifacts\/dc\/v2\/manifests\//)]);
    db.reads.length = 0;
    await list({ coverage: 'dc' });
    expect(db.reads).toEqual(['artifacts/dc/v2/current.json']);
    await composeFeed(db, 'dc', 'wmata_bus', DC_FILES);
    vi.setSystemTime(new Date('2026-10-22T03:59:00Z'));
    expect((await list({ coverage: 'dc' }))[0].scheduleReadiness).toMatchObject({
      localDate: '20261021', feeds: [{ status: 'expiring' }, { status: 'expiring' }],
    });
    vi.setSystemTime(new Date('2026-10-22T04:00:00Z'));
    expect((await list({ query: 'dc' }))[0].scheduleReadiness).toMatchObject({
      localDate: '20261022', feeds: [{ status: 'expired' }, { status: 'expired' }],
    });
  });

  it('stops at the first gap or publisher end date even if later timetables exist', async () => {
    const { partitioned: { manifest } } = await bandedArtifact('dc');
    const check = () => scheduleReadiness(getCoverage('dc')!, manifest, Date.now()).feeds[0];
    manifest.sources[0]!.feedInfo = [{ feed_end_date: '20261020' }];
    expect(check()).toMatchObject({ status: 'expiring', through: '20261020' });
    manifest.sources[0]!.feedInfo = [];
    manifest.shards = manifest.shards.filter(shard => shard.window.startDate !== '20261020');
    expect(check()).toMatchObject({ status: 'expiring', through: '20261019' });
  });

  it('warns on the last two days then fails deep health even with a fresh passing tool report', async () => {
    const { db } = await bandedArtifact('dc');
    await composeFeed(db, 'dc', 'wmata_bus', DC_FILES);
    const env = liveEnv(db, { TRANSIT_COVERAGE_MODES: '{"dc":"on"}' });
    const at = '2026-10-20T12:00:00Z';
    await db.bucket.put(CANARY_KEY, JSON.stringify({ latest: { at, ok: true, checks: [] }, history: [] }));
    const warning = await canaryHealthResponse(env, Date.parse(at));
    expect(warning.status).toBe(200);
    expect(await warning.json()).toMatchObject({ ok: true, schedules: { ok: true, expiring: true } });
    // The previous service-hour probe passed just before the local day changed.
    await db.bucket.put(CANARY_KEY, JSON.stringify({ latest: { at: '2026-10-21T22:00:00Z', ok: true, checks: [] }, history: [] }));
    const expired = await canaryHealthResponse(env, Date.parse('2026-10-22T04:00:00Z'));
    expect(expired.status).toBe(503);
    expect(await expired.json()).toMatchObject({ reason: 'schedule_unavailable', schedules: { ok: false } });
  });

  it('reports enabled regions separately from schedule failures without leaking storage errors', async () => {
    const { db } = await bandedArtifact('dc');
    const env = liveEnv(db, { SFBAY_MODE: 'on', TRANSIT_PLANNING_OFF: '["sfbay"]' });
    await db.bucket.put('artifacts/sfbay/v2/current.json', 'invalid-private-data');
    const response = await handlePublicRequest(new Request('https://metro-mcp.anuragd.me/info'), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json() as { cities: { code: string; features: string[] }[] };
    expect(JSON.stringify(body)).not.toContain('invalid-private-data');
    expect(body).toMatchObject({ statusScope: 'transport', stats: { citiesSupported: 3 },
      schedules: { ok: false, regions: { sfbay: { feeds: [{ feedId: 'sf511', status: 'unknown' }] } } } });
    expect(body.cities.find(city => city.code === 'sfbay')!.features).not.toContain('trip-planning');
    expect(body.cities.find(city => city.code === 'dc')!.features).toContain('trip-planning');
  });
});
