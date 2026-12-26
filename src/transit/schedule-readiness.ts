import { getCoverageMode } from '../regions/manifest';
import type { Env } from '../types';
import { getCoverages, type CoverageManifest } from './core/coverage';
import { artifactStore } from './gtfs/realtime/snapshot-store';
import type { ArtifactManifestV2 } from './gtfs/static/schema';
import { parseServiceDate } from './gtfs/static/time';
import { serviceDateAtInstant, shiftServiceDate } from './planner/service-day';

export const SCHEDULE_STATES = ['current', 'expiring', 'expired', 'missing', 'unknown'] as const;
interface FeedReadiness {
  feedId: string;
  status: typeof SCHEDULE_STATES[number];
  through: string | null;
}

/** Check date coverage only. Do not read discovery indexes, timetables or live feeds.
 * Count adjacent service days once across hourly bands. A gap ends the horizon even
 * if a later shard exists, and publisher dates can shorten the compiled window. */
function horizon(manifest: ArtifactManifestV2, feedId: string, today: string): FeedReadiness {
  const source = manifest.sources.find(item => item.feedId === feedId);
  const missing = { feedId, status: 'missing' as const, through: null };
  if (!source) return missing;
  let first = '', last = '99991231';
  for (const { feed_start_date: start, feed_end_date: end } of source.feedInfo) {
    if (start) { parseServiceDate(start); if (start > first) first = start; }
    if (end) { parseServiceDate(end); if (end < last) last = end; }
  }
  if (first > last) throw new Error('Invalid publisher dates');
  const windows = new Map<string, string>();
  for (const shard of manifest.shards) {
    if (shard.feedId !== feedId) continue;
    const { startDate, endDate } = shard.window;
    if (windows.has(startDate) && windows.get(startDate) === endDate) continue;
    if (parseServiceDate(startDate) > parseServiceDate(endDate)) throw new Error('Invalid service window');
    if (endDate > (windows.get(startDate) ?? '')) windows.set(startDate, endDate);
  }
  let through = '';
  for (const start of [...windows.keys()].sort()) {
    if (start > (through >= today ? shiftServiceDate(through, 1) : today)) break;
    const end = windows.get(start)!;
    if (end > through) through = end;
  }
  if (!through || today < first) return missing;
  if (through > last) through = last;
  if (through < today) return { feedId, status: 'expired', through };
  return { feedId, status: through <= shiftServiceDate(today, 1) ? 'expiring' : 'current', through };
}

export function scheduleReadiness(coverage: CoverageManifest, manifest: ArtifactManifestV2 | null | undefined, now: number) {
  const localDate = serviceDateAtInstant(now, coverage.timezone ?? 'UTC');
  const feeds = coverage.feeds.map(({ id: feedId }): FeedReadiness => {
    if (manifest === null) return { feedId, status: 'missing', through: null };
    if (manifest) {
      try { return horizon(manifest, feedId, localDate); }
      catch { /* Invalid metadata for one feed must not mask the others. */ }
    }
    return { feedId, status: 'unknown', through: null };
  });
  return { localDate, feeds, ...(manifest?.calendarSupplement ? { calendarSupplement: manifest.calendarSupplement } : {}) };
}

export async function readScheduleReadiness(env: Env, coverage: CoverageManifest, now: number) {
  if (getCoverageMode(coverage.id, env) !== 'on') return undefined;
  const current = env.TRANSIT_ARTIFACTS
    ? await artifactStore(env.TRANSIT_ARTIFACTS, coverage.id).current().catch(() => undefined)
    : null;
  return scheduleReadiness(coverage, current === null ? null : current?.manifest, now);
}

export async function scheduleHealth(env: Env, now: number) {
  const entries = await Promise.all(getCoverages().map(async coverage =>
    [coverage.id, await readScheduleReadiness(env, coverage, now)] as const));
  const regions = Object.fromEntries(entries.filter(([, readiness]) => readiness));
  const feeds = entries.flatMap(([, readiness]) => readiness?.feeds ?? []);
  return {
    ok: feeds.every(feed => feed.status === 'current' || feed.status === 'expiring'),
    expiring: feeds.some(feed => feed.status === 'expiring'),
    regions,
  };
}
