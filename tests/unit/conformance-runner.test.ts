import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config';
import type { Env } from '../../src/types';

const roots: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture(exitCode = 0, productCode = 0, failedExperiment = false, failedProbe = false, regressedBare = false) {
  const root = mkdtempSync(join(tmpdir(), 'transit-conformance-test-'));
  roots.push(root);
  const write = (path: string, source: string) => { const file = join(root, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, source); };
  write('node_modules/@modelcontextprotocol/conformance/package.json', JSON.stringify({ version: '0.2.0-alpha.11' }));
  write('node_modules/@modelcontextprotocol/conformance/requirements/2026-07-28.yaml', 'server:\n  - tools-list\n  - tools-call-image\nclient:\nnot_scored:\n  - scenario: tasks-lifecycle\n    leg: server\n    reason: extension\n');
  write('scripts/mcp-conformance-profile.json', JSON.stringify({ profile: 'transit-mcp-2026-07-28-v3', revision: '2026-07-28', refereeVersion: '0.2.0-alpha.11',
    requirementsSha256: createHash('sha256').update(readFileSync(join(root, 'node_modules/@modelcontextprotocol/conformance/requirements/2026-07-28.yaml'))).digest('hex'),
    nativeScenarios: ['tools-list'], fixtureOnlyScenarios: [], diagnosticWarnings: [],
    bareControl: { shortBranches: {}, warnings: [], minimumSuccesses: 1, errors: { check: 'private-canary', image: 'private-canary' } },
    originalProbes: { 'tasks-lifecycle': ['check'], 'tools-call-image': ['image'] }, setupSuccessors: {}, originalProbeCount: 2,
    experimentalChecks: { 'tasks-lifecycle': [['check', 'Fixture check']] },
    requiredChecks: { 'tools-list': [{ id: 'check', name: 'Fixture check' }], 'tools-call-image': [{ id: 'image', name: 'Fixture check' }] },
    evidence: { real: { file: 'tests/real.test.ts', title: 'real contract' }, worker: { file: 'tests/workers/real.test.ts', title: 'real Worker contract' } } }));
  write('scripts/probe-tasks.ts', `process.exit(${failedProbe ? 1 : 0})`);
  write('node_modules/vitest/vitest.mjs', `
    import fs from 'node:fs';
    const worker = process.argv.includes(${JSON.stringify(join(root, 'vitest.workers.config.ts'))});
    if (worker) {
      const config = process.env.MCP_CONFORMANCE_WRANGLER_CONFIG;
      if (!config || config.startsWith(${JSON.stringify(root + '/')})) process.exit(37);
      const workerConfig = JSON.parse(fs.readFileSync(config));
      if (workerConfig.vars.SFBAY_MODE !== 'off' || !workerConfig.main.endsWith('/src/index.ts')) process.exit(38);
    }
    fs.writeFileSync(process.argv[process.argv.indexOf('--outputFile')+1], JSON.stringify({ success: true, numTotalTests: 1, testResults: [{ name: worker ? ${JSON.stringify(join(root, 'tests/workers/real.test.ts'))} : ${JSON.stringify(join(root, 'tests/real.test.ts'))}, assertionResults: [{ title: worker ? 'real Worker contract' : 'real contract', status: 'passed' }] }] }));
  `);
  write('.dev.vars', 'SF511_API_KEY=private-canary\n');
  write('node_modules/wrangler/bin/wrangler.js', `
    const fs = require('node:fs'), http = require('node:http');
    const args = process.argv.slice(2), config = JSON.parse(fs.readFileSync(args[args.indexOf('--config') + 1]));
    if (args[0] !== 'dev' || !args.includes('--local') || config.triggers || config.routes || config.analytics_engine_datasets) process.exit(33);
    if (process.env.SF511_API_KEY || process.env.CLOUDFLARE_API_TOKEN || process.env.MCP_CONFORMANCE_TOKEN) process.exit(34);
    fs.appendFileSync(${JSON.stringify(join(root, 'worker-pid'))}, process.pid + ' ');
    http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ main: config.main, name: 'Transit MCP', protocolVersion: '2026-07-28' })); }).listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1');
  `);
  write('node_modules/@modelcontextprotocol/conformance/dist/index.js', `
    const fs = require('node:fs'), path = require('node:path');
    const args = process.argv.slice(2);
    const selected = args.includes('--scenario');
    if (selected) {
      if (args.includes('--requirements') || args[args.indexOf('--scenario')+1] !== 'tools-list'
        || args[args.indexOf('--spec-version') + 1] !== '2026-07-28') process.exit(35);
    } else if (!args.includes('--requirements') || args[args.indexOf('--requirements')+1] !== '2026-07-28') process.exit(35);
    if (args[0] === 'server') {
      fetch(args[args.indexOf('--url')+1].replace('/mcp','/info')).then(async r => {
        const info = await r.json();
        const output = args[args.indexOf('--output-dir') + 1];
        const control = output.endsWith('/bare-results');
        const product = control || output.endsWith('/product-results');
        if (!info.main.endsWith(product ? '/src/index.ts' : '/tests/conformance/worker.ts')) process.exit(36);
        const code = product && !selected ? 1 : product ? ${productCode} : ${exitCode};
        const experiment = product || ${failedExperiment} ? 'FAILURE' : 'SUCCESS';
        const listFailure = control ? ${regressedBare} : code !== 0;
        for (const [name, status] of [['tools-list', listFailure ? 'FAILURE' : 'SUCCESS'],
          ['tools-call-image', product ? 'FAILURE' : 'SUCCESS'], ['tasks-lifecycle', experiment]]) {
          if (selected && (name !== 'tools-list' || !product)) continue;
          const p = path.join(output, 'server-' + name + '-2026-10-18T00-00-00-000Z');
          fs.mkdirSync(p, { recursive: true });
          fs.writeFileSync(path.join(p, 'checks.json'), JSON.stringify([{ id: name === 'tools-call-image' ? 'image' : 'check', name: 'Fixture check', description: 'Controlled lifecycle check', timestamp: '2026-10-18T00:00:00.000Z', specReferences: [], status, errorMessage: 'private-canary' }]));
        }
        console.log('Required conformance: fixture result; optional extensions reported separately');
        process.exit(code);
      });
    }
  `);
  const profile = JSON.parse(readFileSync(join(root, 'scripts/mcp-conformance-profile.json'), 'utf8'));
  profile.refereeSha256 = createHash('sha256').update(readFileSync(join(root, 'node_modules/@modelcontextprotocol/conformance/dist/index.js'))).digest('hex');
  write('scripts/mcp-conformance-profile.json', JSON.stringify(profile));
  return root;
}

describe('managed local conformance runner', () => {
  it('has valid Bash syntax', () => {
    expect(spawnSync('bash', ['-n', 'scripts/run-conformance.sh']).status).toBe(0);
  });

  it.each([[0, 0], [23, 0], [0, 1]])('isolates both builds and preserves diagnostic exit %s and product exit %s', async (code, productCode) => {
    const runner = await import('../../scripts/run-conformance.mjs').catch(() => undefined);
    expect(runner, 'a managed runner must start the local Worker').toBeDefined();
    vi.stubEnv('SF511_API_KEY', 'private-canary');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'private-canary');
    const root = fixture(code, productCode);
    const result = await runner!.runConformance(root);
    roots.push(result.directory);
    if (!('fullSuite' in result)) throw new Error('Unexpected bare audit');
    expect(result.officialExitCode).toBe(code);
    expect(result.productExitCode).toBe(productCode);
    expect(result.fullSuite.diagnostic.passed).toBe(!code);
    expect(result.nativeCatalog.product.passed).toBe(!productCode);
    expect(result.nativeCatalog.summary.required.failed).toBe(productCode ? 1 : 0);
    expect(result.exitCode).toBe(code || productCode ? 1 : 0);
    expect(result.priorProbes).toEqual({ passed: true, resolved: 2, total: 2 });
    expect(result.fullSuite.summary.required).toMatchObject({ scenarios: 2, passed: code ? 1 : 2, failed: code ? 1 : 0 });
    expect(result.bareCatalog).toMatchObject({ rawExitCode: 1, regressionCheckPassed: true, successes: 1, failures: 2 });
    const bare = JSON.parse(readFileSync(join(result.directory, 'bare-summary.json'), 'utf8'));
    expect(bare).toMatchObject({ selection: 'full', exits: [{ code: 1 }], required: { passed: 1, failed: 1 } });
    expect(existsSync(join(result.directory, 'bare-results'))).toBe(true);
    expect(result.fullSuite.summary.notScored.extension).toMatchObject({ scenarios: 1, passed: 1, failed: 0 });
    expect(result.nativeCatalog.summary.selection).toEqual(['tools-list']);
    expect(result.nativeCatalog.summary.notScored.extension).toMatchObject({ scenarios: 0, passed: 0, failed: 0 });
    expect(result.fullSuite.experimental.passed).toBe(true);
    expect(JSON.stringify(result.fullSuite.summary)).not.toContain('private-canary');
    expect(existsSync(join(result.directory, 'requirements.txt'))).toBe(true);
    expect(readFileSync(join(root, '.dev.vars'), 'utf8')).toContain('private-canary');
    expect(readFileSync(join(result.directory, 'conformance.log'), 'utf8')).not.toContain('private-canary');
    const pids = readFileSync(join(root, 'worker-pid'), 'utf8').trim().split(' ').map(Number);
    expect(pids).toHaveLength(3);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
    const config = JSON.parse(readFileSync(join(result.directory, 'wrangler.json'), 'utf8'));
    expect(config.vars.SFBAY_MODE).toBe('off');
    expect(config.vars.TRANSIT_COVERAGE_MODES).toBe('{"dc":"off","nyc":"off","sfbay":"off"}');
    const localValues = Object.fromEntries(readFileSync(join(result.directory, '.dev.vars'), 'utf8').trim().split('\n').map(line => line.split('=')));
    expect(() => loadConfig({ ...config.vars, ...localValues } as Env)).not.toThrow();
  });

  it('blocks the release on experimental failure even when the referee exits zero', async () => {
    const { runConformance } = await import('../../scripts/run-conformance.mjs');
    const result = await runConformance(fixture(0, 0, true));
    roots.push(result.directory);
    if (!('fullSuite' in result)) throw new Error('Unexpected bare audit');
    expect(result).toMatchObject({
      exitCode: 1, officialExitCode: 0, priorProbes: { passed: false, resolved: 1 },
      bareCatalog: { regressionCheckPassed: false },
      nativeCatalog: { product: { passed: true } },
      fullSuite: { diagnostic: { passed: true }, experimental: { passed: false } },
    });
    expect(result.fullSuite.summary.notScored.extension).toMatchObject({ failed: 1 });
  });

  it('blocks release on a newly failing native probe even when both positive suites pass', async () => {
    const { runConformance } = await import('../../scripts/run-conformance.mjs');
    const result = await runConformance(fixture(0, 0, false, false, true));
    roots.push(result.directory);
    expect(result).toMatchObject({
      exitCode: 1, officialExitCode: 0, productExitCode: 0, priorProbes: { passed: true },
      bareCatalog: { rawExitCode: 1, regressionCheckPassed: false, failures: 3 },
    });
    const control = JSON.parse(readFileSync(join(result.directory, 'bare-control.json'), 'utf8'));
    expect(control.inventoryErrors).toContain('Unmatched bare-catalog failure: tools-list/check');
  });

  it('requires the real task probe on both Workers even with passing official checks', async () => {
    const { runConformance } = await import('../../scripts/run-conformance.mjs');
    const result = await runConformance(fixture(0, 0, false, true));
    roots.push(result.directory);
    expect(result).toMatchObject({
      exitCode: 1, officialExitCode: 0, productExitCode: 0,
      nativeCatalog: { product: { passed: false }, summary: { taskProbeExitCode: 1 } },
      fullSuite: { diagnostic: { passed: false }, summary: { taskProbeExitCode: 1 } },
    });
  });

  it('runs the unfiltered bare audit alone and preserves the raw referee failure', async () => {
    const { runConformance } = await import('../../scripts/run-conformance.mjs');
    const root = fixture(0, 1);
    const result = await runConformance(root, { auditBare: true });
    roots.push(result.directory);
    expect(result).toMatchObject({ exitCode: 1, productSummary: { selection: 'full',
      required: { failed: 2 }, notScored: { extension: { failed: 1 } } } });
    expect(existsSync(join(result.directory, 'results'))).toBe(false);
    expect(existsSync(join(result.directory, 'product-results'))).toBe(true);
  });

  it('refuses a different referee version before starting a Worker', async () => {
    const runner = await import('../../scripts/run-conformance.mjs').catch(() => undefined);
    expect(runner).toBeDefined();
    const root = fixture();
    writeFileSync(join(root, 'node_modules/@modelcontextprotocol/conformance/package.json'), '{"version":"latest"}');
    await expect(runner!.runConformance(root)).rejects.toThrow(/pinned/);
    expect(existsSync(join(root, 'worker-pid'))).toBe(false);
  });

  it.each(['requirements/2026-07-28.yaml', 'dist/index.js'])('refuses modified pinned referee %s before starting any process', async path => {
    const { runConformance } = await import('../../scripts/run-conformance.mjs');
    const root = fixture();
    writeFileSync(join(root, 'node_modules/@modelcontextprotocol/conformance', path), 'changed');
    await expect(runConformance(root)).rejects.toThrow(/Frozen/);
    expect(existsSync(join(root, 'worker-pid'))).toBe(false);
  });

  it('fails closed on missing, malformed and skipped required reports', async () => {
    const { summarizeConformance } = await import('../../scripts/run-conformance.mjs');
    const root = fixture();
    const requirements = 'server:\n  - tools-list\nclient:\n';
    expect((await summarizeConformance(root, requirements)).required.missing).toBe(1);
    const directory = join(root, 'server-tools-list-2026-10-18T00-00-00-000Z');
    mkdirSync(directory);
    for (const contents of ['not JSON', '[]', '[{"status":"UNKNOWN"}]']) {
      writeFileSync(join(directory, 'checks.json'), contents);
      expect(await summarizeConformance(root, requirements)).toMatchObject({ passed: false, required: { missing: 1 } });
    }
    writeFileSync(join(directory, 'checks.json'), '[{"id":"tools-list","status":"SKIPPED"}]');
    expect(await summarizeConformance(root, requirements)).toMatchObject({ passed: false, required: { skipped: 1 } });
  });
});
