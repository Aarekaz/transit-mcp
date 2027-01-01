import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPILED_TABLES } from '../src/transit/gtfs/static/compiler';
import { sha256 } from '../src/transit/gtfs/static/shards';
import { readZipDirectory, zipEntryStream } from '../src/transit/gtfs/static/zip';
import { serviceDateAtInstant, shiftServiceDate } from '../src/transit/planner/service-day';

// Rebuild from the exact archive already collected under 511's shared quota.
// No upstream requests or remote writes. Publication is a separate reviewed step.
const jar = process.argv[2];
if (!jar) throw new Error('Usage: bun scripts/prepare-sfbay.ts <gtfs-validator-8.0.1-cli.jar>');
const digest = async (file: string) => sha256(new Uint8Array(await Bun.file(file).arrayBuffer()));
if (await digest(jar) !== '19293ddd9b6f954f216d4f12054bd8a3232921751c4484339e339764a91000e2') throw new Error('Unexpected validator binary');
// The Actions runner has already retrieved these two inputs through the
// restricted publisher. Local runs keep using the operator's Wrangler session.
const staged = process.argv[3];
const dir = await realpath(staged ?? await mkdtemp(join(tmpdir(), 'transit-sf511-')));
const original = join(dir, 'sf511.zip'), report = join(dir, 'report'), build = join(dir, 'build');
console.info('Local workspace', dir);
async function run(cmd: string[], env: Record<string, string> = {}) {
  const child = Bun.spawn(cmd, { stdout: 'inherit', stderr: 'inherit', env: { ...process.env, ...env } });
  if (await child.exited !== 0) throw new Error(`${cmd[0]} failed`);
}
const bucket = 'transit-mcp-artifacts';
const get = (name: string, file: string) => run(['node', 'node_modules/wrangler/bin/wrangler.js', 'r2', 'object', 'get',
  `${bucket}/sources/sfbay/${name}`, '--remote', '--file', file]);
if (!staged) await get('state.json', join(dir, 'state.json'));
const { sha256: hash, retrievedAt } = await Bun.file(join(dir, 'state.json')).json();
if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isFinite(Date.parse(retrievedAt))) throw new Error('Invalid 511 source identity');
if (!staged) await get(`${hash}.zip`, original);
if (await digest(original) !== hash) throw new Error('511 archive digest mismatch');
const today = serviceDateAtInstant(Date.now(), 'America/Los_Angeles');
const start = shiftServiceDate(today, -1), end = shiftServiceDate(today, 12);
let archive = original, operators = '', ferry = false;
if (start <= '20270331' && end >= '20270101') {
  const candidate = join(dir, 'january.zip');
  const repair = Bun.spawn(['python3', 'scripts/supplement-sfbay.py', original, candidate, start], { stdout: 'pipe', stderr: 'inherit' });
  const output = await new Response(repair.stdout).text();
  if (await repair.exited !== 0) throw new Error('January calendar review failed');
  const summary = JSON.parse(output) as { operators: string[]; ferry: boolean };
  operators = summary.operators.join(',');
  ferry = summary.ferry;
  if (operators) archive = candidate;
  console.info('Reviewed operator timetables:', operators || 'none, using 511 directly');
}
// Validate the exact bytes used for compilation. Keep the 511 digest for renewal.
const validatedHash = operators ? await digest(archive) : hash;
await run(['java', '-Xmx12g', '-jar', jar, '-i', archive, '-o', report, '-t', '6', '-c', 'us', '-svu']);
const reportFile = join(report, 'report.json');
const { summary } = await Bun.file(reportFile).json();
if (summary.validatorVersion !== '8.0.1' || summary.countryCode !== 'US' || await realpath(fileURLToPath(summary.gtfsInput)) !== archive) {
  throw new Error('Unexpected validator report identity');
}
const bytes = new Uint8Array(await Bun.file(archive).arrayBuffer()), files = readZipDirectory(bytes);
for (const name of COMPILED_TABLES) {
  const entry = files.get(name);
  if (entry) await Bun.write(join(dir, 'tables', name), await new Response(zipEntryStream(bytes, entry)).arrayBuffer());
}
await run(['bun', 'scripts/build-transit-artifact.ts', build], {
  TRANSIT_COVERAGE: 'sfbay', TRANSIT_FEED: 'sf511', TRANSIT_SOURCE_ARCHIVE: archive,
  TRANSIT_SOURCE_ARCHIVE_SHA256: validatedHash, TRANSIT_SOURCE_RETRIEVED_AT: retrievedAt, TRANSIT_GTFS_DIRECTORY: join(dir, 'tables'),
  TRANSIT_SOURCE_URL: 'https://api.511.org/transit/datafeeds', TRANSIT_VALIDATOR_REPORT: reportFile,
  TRANSIT_VALIDATOR_SYSTEM_ERRORS: join(report, 'system_errors.json'), TRANSIT_WINDOW_START: start,
  TRANSIT_WINDOW_END: end, TRANSIT_BAND_HOURS: '1', TRANSIT_AGENCY_GROUPS: '12',
  TRANSIT_IGNORED_FIELDS: 'trips.txt:block_id', TRANSIT_MERGE_INTO: '', TRANSIT_DERIVED_FROM_SHA256: operators ? hash : '', TRANSIT_CALENDAR_OPERATORS: operators,
  TRANSIT_AF_WINTER: ferry ? 'true' : '',
  TRANSIT_DERIVED_REASON: 'The official 511 archive has overlapping WestCAT block times. In-seat continuations are disabled and riders transfer at the same stop.' +
    (operators ? ' Reviewed operator timetables for Jan 1–7, 2027: ' + operators + '. See docs/january-service.md.' : '') +
    (ferry ? ' AF winter calendar through Mar 31 excludes the campers-only outbound and includes three published holidays.' : ''),
});
await run(['bun', 'scripts/check-schedule-readiness.ts', build]);
