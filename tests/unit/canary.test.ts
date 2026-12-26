import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CANARY_KEY, CANARY_STALE_SECONDS, canaryDue, canaryHealthResponse, canaryRecheckDue, recordCanary, runCanary } from '../../src/canary';
import { SERVER_VERSION } from '../../src/config';
import * as http from '../../src/mcp/http-handler';
import { NOW, bandedArtifact, liveEnv, nowSeconds, upstream, wireHub, feedBytes } from '../helpers/dc-nyc-realtime';
import { NYC_TRIP_FEEDS } from '../../src/regions/nyc';
import { memoryStorage } from '../helpers/realtime-fixture';
import type { Env } from '../../src/types';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('production canary', () => {
  it('checks each day during service on both coasts, once per scheduled tick', () => {
    const ticks = Array.from({ length: 4 * 24 * 12 }, (_, i) => Date.UTC(2026, 9, 20) + i * 5 * 60_000).filter(canaryDue);
    expect(ticks.map(tick => new Date(tick).toISOString())).toEqual([20, 21, 22, 23].flatMap(day =>
      [`2026-10-${day}T16:00:00.000Z`, `2026-10-${day}T22:00:00.000Z`]));
  });

  it('checks again every hour after a failure, and not at all while it passes', async () => {
    const db = memoryStorage(), env = { TRANSIT_ARTIFACTS: db.bucket } as unknown as Env;
    const ticks = Array.from({ length: 24 * 12 }, (_, i) => Date.UTC(2026, 9, 21) + i * 5 * 60_000);
    const due = async () => (await Promise.all(ticks.map(async tick => await canaryRecheckDue(env, tick) ? tick : 0))).filter(Boolean);
    expect(await due()).toEqual([]);
    const save = (ok: boolean) => db.bucket.put(CANARY_KEY, JSON.stringify({ latest: { version: SERVER_VERSION, at: new Date(NOW).toISOString(), ok, checks: [] }, history: [] }));
    await save(true);
    expect(await due()).toEqual([]);
    await save(false);
    expect((await due()).map(tick => new Date(tick).toISOString().slice(11, 16))).toEqual(Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`).filter(time => time !== '16:00' && time !== '22:00'));
    // The scheduled run is not doubled.
    expect(await canaryRecheckDue(env, Date.UTC(2026, 9, 22, 16))).toBe(false);
  });

  it('checks a newly released server at the next tick and repeats only when a failed schedule recovers', async () => {
    const db = memoryStorage(), env = { TRANSIT_ARTIFACTS: db.bucket, TRANSIT_COVERAGE_MODES: '{"dc":"on"}' } as unknown as Env;
    const tick = Date.UTC(2026, 9, 21, 17, 20);
    const latest = { at: new Date(NOW).toISOString(), ok: false, checks: [] };
    await db.bucket.put(CANARY_KEY, JSON.stringify({ latest, history: [] }));
    expect(await canaryRecheckDue(env, tick)).toBe(true);
    await db.bucket.put(CANARY_KEY, JSON.stringify({ latest: { ...latest, version: SERVER_VERSION, schedulesOk: false }, history: [] }));
    expect(await canaryRecheckDue(env, tick)).toBe(false);
    expect(await canaryRecheckDue({ ...env, TRANSIT_COVERAGE_MODES: '{}' }, tick)).toBe(true);
  });

  it('answers 200 only for a recent passing report, with the failures otherwise', async () => {
    const db = memoryStorage(), env = { TRANSIT_ARTIFACTS: db.bucket } as unknown as Env;
    expect((await canaryHealthResponse(env)).status).toBe(503);
    const report = (ok: boolean) => ({ at: new Date(Date.now()).toISOString(), ok, checks: [{ name: 'nyc.plan', ok, ms: 900, detail: ok ? '3 itineraries' : 'no itinerary' }] });
    await db.bucket.put(CANARY_KEY, JSON.stringify({ latest: report(true), history: [] }));
    expect((await canaryHealthResponse(env)).status).toBe(200);
    // The check itself stopped running: that is an outage too.
    expect((await canaryHealthResponse(env, Date.now() + (CANARY_STALE_SECONDS + 60) * 1000)).status).toBe(503);
    await db.bucket.put(CANARY_KEY, JSON.stringify({ latest: report(false), history: [] }));
    const failing = await canaryHealthResponse(env);
    expect(failing.status).toBe(503);
    expect(await failing.json()).toMatchObject({ ok: false, failures: [{ name: 'nyc.plan', detail: 'no itinerary' }] });
  });

  it('calls the tools an agent uses and reports what a rider would miss', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
    const artifact = await bandedArtifact('nyc');
    const env = liveEnv(artifact.db, { TRANSIT_COVERAGE_MODES: '{"nyc":"on"}' } as never);
    const hub = wireHub(env, artifact.db, 'nyc:mta');
    const stamp = nowSeconds(), documents: Record<string, Uint8Array> = { 'camsys/subway-alerts': feedBytes(stamp, []) };
    for (const id of NYC_TRIP_FEEDS) documents[`nyct/${id}`] = feedBytes(stamp, []);
    vi.spyOn(globalThis, 'fetch').mockImplementation(upstream(documents).fetcher);
    await hub.alarm();
    const report = await recordCanary(env, Date.now(), 0);
    const byName = Object.fromEntries(report.checks.map(item => [item.name, item]));
    // Times Sq exists in the fixture: the board answers.
    expect(byName['nyc.departures']).toMatchObject({ ok: true });
    // The fixture has no Union Sq or Atlantic Av and no M15: those are failures, with the reason.
    expect(byName['nyc.plan']).toMatchObject({ ok: false, detail: expect.stringContaining('ENTITY_NOT_FOUND') });
    expect(byName['nyc.bus']).toMatchObject({ ok: false });
    expect(report.ok).toBe(false);
    // Recorded for /health/deep, with history.
    const health = await (await canaryHealthResponse(env)).json() as { ok: boolean; recent: { failed: string[] }[] };
    expect(health.ok).toBe(false);
    expect(health.recent.at(-1)!.failed).toEqual(expect.arrayContaining(['nyc.plan', 'nyc.bus']));
  });

  it.each(['retry_with_routes', 'stop'])('requires an open SF itinerary and respects the suggested action %s', async nextAction => {
    const env = liveEnv(memoryStorage(), { TRANSIT_COVERAGE_MODES: '{}', SFBAY_MODE: 'on' });
    vi.spyOn(http, 'handleMcpRequest').mockImplementation(async request => {
      const { params } = await request.json() as { params: { name: string; arguments: { query?: string; routes?: string[] } } };
      const structuredContent = params.name === 'find_transit'
        ? { candidates: [{ stopType: 'station', ref: params.arguments.query, name: params.arguments.query }] }
        : params.name === 'get_departures' ? { status: 'realtime', departures: [{}] }
        : params.arguments.routes?.[0] === 'BART' ? { status: 'scheduled_only', itineraries: [{}] }
        : { nextAction, itineraries: [], routeHints: { direct: [{ ref: 'BART' }] }, reasons: ['PLANNING_UNAVAILABLE'] };
      return Response.json({ result: { structuredContent } });
    });
    const report = await runCanary(env, Date.parse('2026-10-19T12:00:00-07:00'));
    expect(report.ok).toBe(false);
    expect(report.checks.filter(check => !check.ok)).toMatchObject([{ name: 'sfbay.plan', detail: expect.stringContaining('PLANNING_UNAVAILABLE') }]);
    const guided = report.checks.find(check => check.name === 'sfbay.guided_plan');
    if (nextAction === 'retry_with_routes') expect(guided?.ok).toBe(true);
    else expect(guided).toBeUndefined();
  });
});
