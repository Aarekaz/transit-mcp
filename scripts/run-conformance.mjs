import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readFile, writeFile, mkdtemp, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const revision = '2026-07-28', refereeVersion = '0.2.0-alpha.11';

function inventoryErrors(requiredChecks, checks) {
  const errors = [];
  const identity = (scenario, id, fieldIssue, name) => JSON.stringify([scenario, id, fieldIssue ?? null, name]);
  const expected = new Map();
  for (const [scenario, entries] of Object.entries(requiredChecks)) {
    for (const entry of entries) {
      const key = identity(scenario, entry.id, entry.fieldIssue, entry.name);
      if (expected.has(key)) errors.push('Duplicate inventory identity');
      expected.set(key, entry);
    }
  }
  if (!expected.size || !Array.isArray(checks)) return ['Missing required inventory or records'];
  const seen = new Set();
  for (const check of checks) {
    if (!check || typeof check !== 'object' || Array.isArray(check)
      || !['scenario', 'id', 'name', 'description', 'timestamp'].every(key => typeof check[key] === 'string' && check[key].length > 0)
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(check.timestamp) || !Number.isFinite(Date.parse(check.timestamp))
      || !Array.isArray(check.specReferences) || !check.specReferences.every(ref => ref && typeof ref.id === 'string' && typeof ref.url === 'string')
      || (['FAILURE', 'WARNING'].includes(check.status) && (typeof check.errorMessage !== 'string' || !check.errorMessage))
      || (check.errorMessage !== undefined && typeof check.errorMessage !== 'string')) {
      errors.push('Malformed required check record'); continue;
    }
    const key = identity(check.scenario, check.id, check.details?.fieldIssue, check.name), entry = expected.get(key);
    if (!entry || seen.has(key)) errors.push(`Unknown or duplicate required check: ${check.scenario}/${check.id}`);
    else if (!entry.statuses.includes(check.status)
      || (check.status === 'SKIPPED' && (!entry.skipReason || entry.skipReason !== check.errorMessage))
      || !Object.entries(entry.detailsEquals ?? {}).every(([key, value]) => check.details?.[key] === value)) errors.push(`Unexpected required branch: ${check.scenario}/${check.id}`);
    seen.add(key);
  }
  for (const key of expected.keys()) if (!seen.has(key)) errors.push(`Missing required check: ${key}`);
  return errors;
}

function scenarioChecks(profile, scenario) {
  return profile.requiredChecks[scenario]
    ?? profile.experimentalChecks[scenario]?.map(([id, name]) => ({ id, name }));
}

// All runs use the same pinned identities. A product failure, including a
// missing prerequisite, cannot be converted to a passing diagnostic result.
function expectedInventory(profile, names) {
  const inventory = {};
  for (const scenario of names) {
    const entries = scenarioChecks(profile, scenario);
    if (!entries?.length || inventory[scenario]) throw new Error('Invalid scenario inventory');
    inventory[scenario] = entries.map(entry => {
      const { id } = entry;
      // The pinned CLI records a skip without making a request. The native
      // Worker suite tests subscriptions/listen independently.
      if (scenario === 'tasks-status-notifications' && id === scenario) {
        return { ...entry, statuses: ['SKIPPED'], skipReason: profile.taskNotificationSkip };
      }
      return { ...entry, statuses: id === 'server-sse-streams-functional' ? ['INFO']
        : profile.diagnosticWarnings.includes(id) ? ['SUCCESS', 'WARNING'] : ['SUCCESS'] };
    });
  }
  return inventory;
}

export function scoreInventory(profile, checks, names) {
  const errors = inventoryErrors(expectedInventory(profile, names), checks);
  return { passed: errors.length === 0, inventoryErrors: errors };
}

// Keep a receipt for each former bare-catalog failure. Two setup-only IDs
// disappear once the prerequisite exists. Require their full success paths.
export function probeCoverage(profile, checks) {
  const probes = [];
  for (const [scenario, ids] of Object.entries(profile.originalProbes)) {
    for (const id of ids) {
      const targets = profile.setupSuccessors[id] ?? [id];
      const outcomes = checks.filter(check => check.scenario === scenario && targets.includes(check.id));
      const expected = scenarioChecks(profile, scenario).filter(entry => targets.includes(entry.id));
      const passed = targets.length > 0 && targets.every(target => expected.some(entry => entry.id === target))
        && inventoryErrors({ [scenario]: expected.map(entry => ({ ...entry, statuses: ['SUCCESS'] })) }, outcomes).length === 0;
      probes.push({ scenario, id, passed, checks: outcomes.map(({ id, name, status }) => ({ id, name, status })) });
    }
  }
  const unique = new Set(probes.map(({ scenario, id }) => JSON.stringify([scenario, id])));
  const resolved = probes.filter(probe => probe.passed).length;
  return { passed: unique.size === probes.length && resolved === probes.length && probes.length === profile.originalProbeCount,
    total: probes.length, resolved, probes };
}

export function scoreProductConformance(profile, checks, evidence) {
  const inventory = scoreInventory(profile, checks, profile.nativeScenarios);
  const missingEvidence = Object.entries(profile.evidence).filter(([, expected]) =>
    !evidence.some(actual => actual.file === expected.file && actual.title === expected.title && actual.status === 'passed')).map(([name]) => name);
  return { ...inventory, passed: inventory.passed && missingEvidence.length === 0, missingEvidence };
}

// Regression control only. Keep all positive checks in mixed scenarios such
// as server-stateless, even though the CLI cannot select them individually.
export function scoreBareControl(profile, checks, coverage, rawExitCode) {
  const baseline = profile.bareControl;
  const inventory = expectedInventory(profile, [...Object.keys(profile.requiredChecks), ...Object.keys(profile.experimentalChecks)]);
  const failures = checks.filter(check => check?.status === 'FAILURE');
  const successes = checks.filter(check => check?.status === 'SUCCESS').length;
  for (const [scenario, entries] of Object.entries(inventory)) {
    const probeIds = profile.originalProbes[scenario] ?? [];
    const short = baseline.shortBranches[scenario];
    if (short && failures.some(check => check.scenario === scenario && probeIds.includes(check.id))) {
      // A failed prerequisite suppresses later checks. Once it succeeds, the
      // normal full inventory above is mandatory, including every follow-up.
      inventory[scenario] = short.map(([id, name]) => ({ id, name, statuses: [probeIds.includes(id) ? 'FAILURE' : 'SUCCESS'] }));
      continue;
    }
    for (const entry of entries) {
      if (!short && probeIds.includes(entry.id)) entry.statuses = ['SUCCESS', 'FAILURE'];
      if (baseline.warnings.includes(entry.id)) entry.statuses = ['SUCCESS', 'WARNING'];
    }
  }
  const errors = inventoryErrors(inventory, checks);
  for (const { scenario, id, errorMessage } of failures) {
    if (baseline.errors[id] !== errorMessage
      || !coverage.probes.some(probe => probe.scenario === scenario && probe.id === id && probe.passed)) {
      errors.push(`Unmatched bare-catalog failure: ${scenario}/${id}`);
    }
  }
  if (successes < baseline.minimumSuccesses) errors.push('Lost native successes');
  // The pinned referee exits 1 only for required failures. An execution
  // error cannot be mistaken for the expected negative control.
  const expectedExit = failures.some(check => Object.hasOwn(profile.requiredChecks, check.scenario)) ? 1 : 0;
  if (rawExitCode !== expectedExit) errors.push('Bare referee exit and results disagree');
  return { passed: errors.length === 0, inventoryErrors: errors, rawExitCode, successes,
    failures: failures.map(({ scenario, id }) => ({ scenario, id })) };
}

function scenarios(requirements) {
  // Read the simple, frozen referee manifest, not a mutable scenario listing.
  const required = [...(requirements.match(/^server:\n([\s\S]*?)^client:/m)?.[1] ?? '').matchAll(/^  - ([\w-]+)$/gm)].map(match => match[1]);
  if (!required.length) throw new Error('Missing frozen server requirements');
  const optional = [...requirements.matchAll(/^  - scenario: ([\w-]+)\n    leg: server\n    reason: ([\w-]+)/gm)].map(match => ({ name: match[1], reason: match[2] }));
  return { required, optional };
}

async function readChecks(directory, names) {
  const entries = await readdir(directory), checks = [];
  for (const scenario of names) {
    const matches = entries.filter(entry => entry.startsWith(`server-${scenario}-20`));
    if (matches.length !== 1) throw new Error('Missing or repeated required scenario');
    const rows = JSON.parse(await readFile(join(directory, matches[0], 'checks.json'), 'utf8'));
    checks.push(...rows.map(check => ({ ...check, scenario })));
  }
  return checks;
}

export async function summarizeConformance(directory, requirements, selection) {
  const manifest = scenarios(requirements);
  const required = manifest.required.filter(name => !selection || selection.includes(name));
  const optional = manifest.optional.filter(({ name }) => !selection || selection.includes(name));
  const entries = await readdir(directory).catch(() => []);
  async function group(names, isRequired = false) {
    const report = { scenarios: names.length, passed: 0, failed: 0, warnings: 0, skipped: 0, missing: 0, failedScenarios: [] };
    for (const name of names) {
      const matches = entries.filter(entry => entry.startsWith(`server-${name}-20`));
      let checks;
      try {
        if (matches.length !== 1) throw new Error('Missing or repeated scenario');
        checks = JSON.parse(await readFile(join(directory, matches[0], 'checks.json'), 'utf8'));
        if (!Array.isArray(checks) || (isRequired && !checks.length) || checks.some(check => !['SUCCESS', 'FAILURE', 'WARNING', 'INFO', 'SKIPPED'].includes(check.status))) throw new Error('Invalid checks');
      } catch { report.missing++; report.failedScenarios.push(name); continue; }
      report.passed += checks.filter(check => check.status === 'SUCCESS').length;
      report.failed += checks.filter(check => check.status === 'FAILURE').length;
      report.warnings += checks.filter(check => check.status === 'WARNING').length;
      report.skipped += checks.filter(check => check.status === 'SKIPPED').length;
      if (checks.some(check => check.status === 'FAILURE')) report.failedScenarios.push(name);
    }
    return report;
  }
  const requiredReport = await group(required, true);
  const notScored = {
    extension: await group(optional.filter(item => item.reason === 'extension').map(item => item.name)),
    pending: await group(optional.filter(item => item.reason === 'pending').map(item => item.name)),
    'added-after-release': await group(optional.filter(item => item.reason === 'added-after-release').map(item => item.name)),
  };
  return { revision, refereeVersion, required: requiredReport, notScored,
    passed: requiredReport.failed === 0 && requiredReport.missing === 0 && requiredReport.skipped === 0 };
}

async function unusedPort() {
  const reservation = createServer();
  await new Promise((ok, fail) => { reservation.once('error', fail); reservation.listen(0, '127.0.0.1', ok); });
  const port = reservation.address().port;
  await new Promise((ok, fail) => reservation.close(error => error ? fail(error) : ok()));
  return port;
}

export function start(args, directory, log, environment) {
  if (process.platform === 'win32') throw new Error('Local conformance requires POSIX process-group isolation');
  const child = spawn(process.execPath, args, {
    cwd: directory, env: environment, stdio: ['ignore', log.fd, log.fd], detached: true,
  });
  const done = new Promise(resolveDone => {
    child.once('error', () => resolveDone(1));
    child.once('exit', code => resolveDone(code ?? 1));
  });
  return { child, done };
}

export async function stop(processHandle) {
  if (!processHandle) return;
  // Share one cleanup promise across signals/finally, and never signal a group
  // again after it disappeared (its numeric ID could eventually be reused).
  return processHandle.stopping ??= (async () => {
    const { child, done } = processHandle;
    if (!child.pid) { await done; return; }
    const signalGroup = signal => {
      try { process.kill(-child.pid, signal); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; }
    };
    const waitForGroup = async () => {
      const deadline = Date.now() + 5000;
      while (true) {
        try { if (!signalGroup(0)) return true; }
        catch (error) {
          // Darwin can briefly deny a probe while a terminated group is being
          // reaped. Retry the probe only, never signal an unverified group.
          if (process.platform !== 'darwin' || error.code !== 'EPERM' || Date.now() >= deadline) throw error;
        }
        if (Date.now() >= deadline) return false;
        await delay(25);
      }
    };
    if (signalGroup('SIGTERM') && !await waitForGroup()) {
      signalGroup('SIGKILL');
      if (!await waitForGroup()) throw new Error('Owned conformance process group did not terminate');
    }
    await done;
  })();
}

/** Local-only protocol verification. No inherited provider or Cloudflare credentials. */
export async function runConformance(root = resolve(fileURLToPath(new URL('..', import.meta.url))), { auditBare = false } = {}) {
  const referee = join(root, 'node_modules/@modelcontextprotocol/conformance');
  if (JSON.parse(await readFile(join(referee, 'package.json'), 'utf8')).version !== refereeVersion) {
    throw new Error('Install the pinned conformance dependency with bun install --frozen-lockfile');
  }
  const requirements = await readFile(join(referee, `requirements/${revision}.yaml`), 'utf8');
  const profile = JSON.parse(await readFile(join(root, 'scripts/mcp-conformance-profile.json'), 'utf8'));
  if (profile.revision !== revision || profile.refereeVersion !== refereeVersion
    || profile.profile !== 'transit-mcp-2026-07-28-v3'
    || profile.requirementsSha256 !== createHash('sha256').update(requirements).digest('hex')
    || profile.refereeSha256 !== createHash('sha256').update(await readFile(join(referee, 'dist/index.js'))).digest('hex')) throw new Error('Frozen profile or referee mismatch');
  const { required, optional } = scenarios(requirements);
  const experimentalNames = optional.map(item => item.name);
  if (JSON.stringify(Object.keys(profile.requiredChecks).sort()) !== JSON.stringify(required.slice().sort())
    || JSON.stringify(Object.keys(profile.experimentalChecks).sort()) !== JSON.stringify(experimentalNames.slice().sort())) throw new Error('Frozen profile, inventory or referee mismatch');
  const applicability = [...profile.nativeScenarios, ...Object.keys(profile.originalProbes), ...profile.fixtureOnlyScenarios];
  if (!profile.nativeScenarios.length || JSON.stringify(applicability.sort()) !== JSON.stringify([...required, ...experimentalNames].sort())) {
    throw new Error('Incomplete or overlapping scenario applicability');
  }
  const directory = await mkdtemp(join(tmpdir(), 'transit-mcp-conformance-'));
  const port = await unusedPort(), origin = `http://127.0.0.1:${port}`;
  // A fresh configuration directory prevents Wrangler from discovering the
  // checkout's .dev.vars or .env files. No cron, remote bindings or routes.
  const config = {
    name: 'transit-mcp-local-conformance', main: join(root, 'src/index.ts'),
    rules: [{ type: 'Text', globs: ['**/SKILL.md'], fallthrough: true }],
    compatibility_date: '2026-04-07', compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
    assets: { directory: join(root, 'public'), binding: 'ASSETS' },
    vars: { MCP_PUBLIC_ORIGIN: origin, MCP_ALLOWED_HOSTNAMES: '127.0.0.1,localhost',
      MCP_ALLOWED_ORIGIN_HOSTNAMES: '127.0.0.1,localhost', ENVIRONMENT: 'development', SFBAY_MODE: 'off',
      TRANSIT_COVERAGE_MODES: '{"dc":"off","nyc":"off","sfbay":"off"}' },
    durable_objects: { bindings: [
      { name: 'REGION_FEED_HUB', class_name: 'RegionFeedHub' },
      { name: 'JOURNEY_TASKS', class_name: 'JourneyTask' },
    ] },
    migrations: [{ tag: 'local', new_sqlite_classes: ['RegionFeedHub', 'JourneyTask'] }],
    r2_buckets: [{ binding: 'TRANSIT_ARTIFACTS', bucket_name: 'local-conformance-artifacts' }],
    ratelimits: [{ name: 'MCP_RATE_LIMITER', namespace_id: '1', simple: { limit: 100000, period: 60 } }],
  };
  await writeFile(join(directory, 'wrangler.json'), JSON.stringify(config), { mode: 0o600 });
  await writeFile(join(directory, 'wrangler-diagnostics.json'), JSON.stringify({
    ...config, main: join(root, 'tests/conformance/worker.ts'),
    durable_objects: { bindings: [...config.durable_objects.bindings,
      { name: 'DIAGNOSTIC_TASKS', class_name: 'DiagnosticTaskStore' }] },
    migrations: [...config.migrations, { tag: 'diagnostics', new_sqlite_classes: ['DiagnosticTaskStore'] }],
  }), { mode: 0o600 });
  // Public test material, never a production credential; no upstream API keys.
  await writeFile(join(directory, '.dev.vars'), 'MCP_REQUEST_STATE_KEY=local-conformance-only-never-use-in-production\nWMATA_API_KEY=local-placeholder-not-a-provider-credential\n', { mode: 0o600 });
  const environment = { PATH: process.env.PATH ?? '', HOME: directory, TMPDIR: directory,
    WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(directory, 'wrangler.log'),
    MCP_CONFORMANCE_WRANGLER_CONFIG: join(directory, 'wrangler.json'),
    WRANGLER_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', NO_COLOR: '1' };
  const workerLog = await open(join(directory, 'worker.log'), 'w', 0o600);
  const suiteLog = await open(join(directory, 'conformance.log'), 'w', 0o600);
  const productLog = await open(join(directory, 'product-conformance.log'), 'w', 0o600);
  const bareLog = await open(join(directory, 'bare-conformance.log'), 'w', 0o600);
  const requirementsLog = await open(join(directory, 'requirements.txt'), 'w', 0o600);
  const localLog = await open(join(directory, 'product-tests.log'), 'w', 0o600);
  let interrupted = false;
  const owned = [];
  const launch = (...args) => {
    const handle = start(...args); owned.push(handle);
    // Reap descendants immediately when any leader exits, before its numeric
    // group ID can be reused. Finally still awaits each cached cleanup result.
    void handle.done.then(() => stop(handle)).catch(() => {});
    return handle;
  };
  const interrupt = () => { interrupted = true; for (const handle of owned) void stop(handle).catch(() => {}); };
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  const cli = join(referee, 'dist/index.js');
  async function runReferee(configFile, prefix, log, selection) {
    if (interrupted) throw new Error('Interrupted');
    const worker = launch([join(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--local', '--config', join(directory, configFile),
      '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0', '--persist-to', join(directory, `${prefix}state`)], directory, workerLog, environment);
    let ready = false;
    for (let attempt = 0; attempt < 120 && !interrupted; attempt++) {
      if (worker.child.exitCode !== null || worker.child.signalCode !== null) break;
      try {
        const response = await fetch(`${origin}/info`, { redirect: 'error', signal: AbortSignal.timeout(500) });
        const info = await response.json();
        if (response.ok && info.name === 'Transit MCP' && info.protocolVersion === revision) { ready = true; break; }
      } catch { /* Worker is still starting; no raw errors or credentials. */ }
      await delay(250);
    }
    if (!ready || interrupted) throw new Error('Local Worker did not become ready');
    const results = join(directory, `${prefix}results`);
    const timer = setTimeout(interrupt, 10 * 60 * 1000);
    const exits = [];
    let taskProbeExitCode;
    try {
      // The referee's --scenario and --requirements options are exclusive.
      // Keep the same spec version for every native scenario.
      for (const scenario of selection ?? [undefined]) {
        if (interrupted) throw new Error('Interrupted');
        const args = scenario ? ['--scenario', scenario, '--spec-version', revision] : ['--requirements', revision];
        const suite = launch([cli, 'server', '--url', `${origin}/mcp`, ...args, '--output-dir', results], directory, log, environment);
        exits.push({ scenario: scenario ?? 'full', code: await suite.done });
      }
      if (!auditBare && prefix !== 'bare-' && !interrupted) {
        // Exercise a real planner, subscription, poll and terminal cancellation
        // through both assembled Workers, beyond the referee's fixed catalog.
        const probe = launch(['--experimental-strip-types', join(root, 'scripts/probe-tasks.ts'), origin], directory, log, environment);
        taskProbeExitCode = await probe.done;
      }
    } finally { clearTimeout(timer); await stop(worker); }
    const summary = { ...await summarizeConformance(results, requirements, selection),
      selection: selection ?? 'full', exits, taskProbeExitCode };
    await writeFile(join(directory, `${prefix}summary.json`), JSON.stringify(summary, null, 2));
    const actual = (await readdir(results)).filter(entry => entry.startsWith('server-'));
    if (!auditBare && actual.length !== (selection?.length ?? required.length + experimentalNames.length)) {
      throw new Error('Unexpected scenario count');
    }
    return { code: exits.find(exit => exit.code !== 0)?.code ?? 0, summary, results };
  }
  try {
    const listing = launch([cli, 'list', '--requirements', revision], directory, requirementsLog, environment);
    if (await listing.done !== 0 || interrupted) throw new Error('Frozen requirement listing failed');
    if (auditBare) {
      const { code, summary } = await runReferee('wrangler.json', 'product-', productLog);
      const report = { revision, refereeVersion, scope: 'full bare-catalog audit', exitCode: code, productSummary: summary };
      await writeFile(join(directory, 'run.json'), JSON.stringify(report, null, 2));
      return { directory, ...report };
    }
    const full = await runReferee('wrangler-diagnostics.json', '', suiteLog);
    const { code: officialExitCode, summary } = full;
    const checks = await readChecks(full.results, required);
    const experiments = await readChecks(full.results, experimentalNames);
    const diagnostic = scoreInventory(profile, checks, required);
    const experimental = scoreInventory(profile, experiments, experimentalNames);
    const coverage = probeCoverage(profile, [...checks, ...experiments]);
    await writeFile(join(directory, 'probe-coverage.json'), JSON.stringify(coverage, null, 2));
    diagnostic.passed &&= summary.passed && officialExitCode === 0 && summary.taskProbeExitCode === 0;
    const native = await runReferee('wrangler.json', 'product-', productLog, profile.nativeScenarios);
    const { code: productExitCode, summary: productSummary } = native;
    const productChecks = await readChecks(native.results, profile.nativeScenarios);
    const bare = await runReferee('wrangler.json', 'bare-', bareLog);
    const bareChecks = await readChecks(bare.results, [...required, ...experimentalNames]);
    const control = scoreBareControl(profile, bareChecks, coverage, bare.code);
    await writeFile(join(directory, 'bare-control.json'), JSON.stringify(control, null, 2));
    const files = [...new Set(Object.values(profile.evidence).map(item => item.file))];
    let localPassed = true;
    const evidence = [];
    for (const [kind, config] of [['unit', 'vitest.config.ts'], ['workers', 'vitest.workers.config.ts']]) {
      if (interrupted) throw new Error('Interrupted');
      const selected = files.filter(file => file.startsWith('tests/workers/') === (kind === 'workers'));
      if (!selected.length) continue;
      const reportPath = join(directory, `product-${kind}.json`);
      const suite = launch([join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--config', join(root, config), ...selected,
        '--reporter=json', '--outputFile', reportPath], root, localLog, environment);
      const localTimer = setTimeout(interrupt, 180000);
      try { if (await suite.done !== 0) localPassed = false; } finally { clearTimeout(localTimer); }
      const report = JSON.parse(await readFile(reportPath, 'utf8'));
      if (report.success !== true || !report.numTotalTests) localPassed = false;
      for (const result of report.testResults) for (const assertion of result.assertionResults) {
        evidence.push({ file: relative(root, result.name).replaceAll('\\', '/'), title: assertion.title, status: assertion.status });
      }
    }
    const product = scoreProductConformance(profile, productChecks, evidence);
    product.passed &&= localPassed && !interrupted && productSummary.passed && productExitCode === 0 && productSummary.taskProbeExitCode === 0;
    const exitCode = diagnostic.passed && experimental.passed && coverage.passed && product.passed && control.passed ? 0 : 1;
    const report = { revision, refereeVersion, exitCode, officialExitCode, productExitCode,
      fullSuite: { scope: 'product plus local fixtures', diagnostic, experimental, summary },
      priorProbes: { passed: coverage.passed, total: coverage.total, resolved: coverage.resolved },
      nativeCatalog: { scope: 'catalog-independent scenarios and product tests', product, summary: productSummary },
      bareCatalog: { scope: 'complete native regression control', rawExitCode: bare.code, regressionCheckPassed: control.passed,
        successes: control.successes, failures: control.failures.length, inventoryErrors: control.inventoryErrors },
      evidence: 'Isolated local Workers with no authoritative transit data. Production acceptance is separate.' };
    await writeFile(join(directory, 'product-profile.json'), JSON.stringify({ profile: profile.profile, ...product }, null, 2));
    await writeFile(join(directory, 'run.json'), JSON.stringify(report, null, 2));
    return { directory, ...report };
  } catch {
    throw new Error(`Local conformance failed; inspect private artifacts in ${directory}`);
  } finally {
    try { await Promise.all(owned.map(stop)); }
    finally {
      process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
      await Promise.all([workerLog.close(), suiteLog.close(), productLog.close(), bareLog.close(), requirementsLog.close(), localLog.close()]);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--audit-bare')) throw new Error('Usage: run-conformance.sh [--audit-bare]');
  runConformance(undefined, { auditBare: args.includes('--audit-bare') }).then(({ directory, ...result }) => {
    console.log(`Frozen MCP ${revision} exit ${result.exitCode}. Local evidence in ${directory}`);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.exitCode;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
