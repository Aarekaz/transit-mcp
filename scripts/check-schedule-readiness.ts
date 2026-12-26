import { join } from 'node:path';
import { getCoverage } from '../src/transit/core/coverage';
import { staticVersion } from '../src/transit/gtfs/realtime/snapshot-store';
import type { ArtifactManifestV2 } from '../src/transit/gtfs/static/schema';
import { sha256 } from '../src/transit/gtfs/static/shards';
import { parseInstant } from '../src/transit/planner/service-day';
import { scheduleReadiness } from '../src/transit/schedule-readiness';

// Read only the finished local manifest. No Wrangler, bucket access or publication.
const [directory, at, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw new Error('Usage: bun scripts/check-schedule-readiness.ts <build-directory> [ISO-instant]');
const now = at ? parseInstant(at) : Date.now();
const file = Bun.file(join(directory, 'manifest.json'));
if (file.size > 2 * 1024 * 1024) throw new Error('Manifest exceeds the runtime size limit');
const bytes = new Uint8Array(await file.arrayBuffer());
const manifest = JSON.parse(new TextDecoder().decode(bytes)) as ArtifactManifestV2;
const coverage = getCoverage(manifest.coverageId);
if (!coverage || coverage.id !== manifest.coverageId) throw new Error('Unknown coverage');
const { artifactVersion } = await staticVersion(manifest);
if (await sha256(bytes) !== artifactVersion) throw new Error('Manifest is not canonical');
const result = scheduleReadiness(coverage, manifest, now);
console.info(JSON.stringify({ coverage: coverage.id, artifactVersion, ...result }));
if (result.feeds.some(feed => feed.status !== 'current')) process.exitCode = 1;
