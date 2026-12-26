import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { scoreBareControl, scoreInventory, scoreProductConformance, probeCoverage } from '../../scripts/run-conformance.mjs';

const wireCheck = (id: string, status = 'SUCCESS', fields = {}) => ({
  id, status, name: 'Protocol check', description: 'Public protocol requirement',
  timestamp: '2026-10-18T00:00:00.000Z', specReferences: [{ id: 'MCP', url: 'https://modelcontextprotocol.io' }], ...fields,
});

const profile = JSON.parse(readFileSync('scripts/mcp-conformance-profile.json', 'utf8'));
const inventory = (scenario: string, ids: string[]) => ({
  nativeScenarios: [scenario], diagnosticWarnings: [], evidence: {},
  requiredChecks: { [scenario]: ids.map(id => ({ id, name: 'Protocol check' })) },
});

describe('frozen product conformance', () => {
  it('keeps native positives in mixed scenarios and requires exact evidence for every remaining miss', () => {
    const scenario = 'server-stateless';
    const control = {
      ...inventory(scenario, ['discover', 'missing-fixture', 'other-fixture']), experimentalChecks: {},
      originalProbes: { [scenario]: ['missing-fixture', 'other-fixture'] },
      bareControl: { minimumSuccesses: 1, warnings: [], shortBranches: {},
        errors: { 'missing-fixture': 'Missing fixture', 'other-fixture': 'Missing second fixture' } },
    };
    const coverage = { probes: control.originalProbes[scenario].map(id => ({ scenario, id, passed: true })) };
    const good = wireCheck('discover', 'SUCCESS', { scenario });
    const missing = wireCheck('missing-fixture', 'FAILURE', { scenario, errorMessage: 'Missing fixture' });
    const improved = wireCheck('other-fixture', 'SUCCESS', { scenario });
    const mixed = [good, missing, improved];
    expect(scoreBareControl(control, mixed, coverage, 1)).toMatchObject({ passed: true, successes: 2, rawExitCode: 1 });
    expect(missing.status).toBe('FAILURE');
    expect(scoreBareControl(control, [good, { ...missing, status: 'SUCCESS' }, improved], coverage, 0).passed).toBe(true);
    for (const mutation of [
      [missing, improved], [good, missing, improved, good], [{ ...good, status: 'SKIPPED' }, missing, improved],
      [{ ...good, status: 'FAILURE', errorMessage: 'Missing fixture' }, missing, improved],
      [good, { ...missing, errorMessage: 'New protocol regression' }, improved],
    ]) expect(scoreBareControl(control, mutation, coverage, 1).passed).toBe(false);
    expect(scoreBareControl(control, mixed, { probes: [] }, 1).passed).toBe(false);
    expect(scoreBareControl(control, mixed, coverage, 0).passed).toBe(false);
    expect(scoreBareControl(control, mixed, coverage, 2).passed).toBe(false);
  });

  it('requires newly unlocked checks when a formerly absent native prerequisite succeeds', () => {
    const scenario = 'input-required-result-basic-elicitation';
    const control = {
      ...inventory(scenario, ['initial', 'follow-up', 'wire']), experimentalChecks: {},
      originalProbes: { [scenario]: ['initial'] },
      bareControl: { minimumSuccesses: 1, warnings: [], errors: { initial: 'Absent' },
        shortBranches: { [scenario]: [['initial', 'Protocol check'], ['wire', 'Protocol check']] } },
    };
    const coverage = { probes: [{ id: 'initial', scenario, passed: true }] };
    const wire = wireCheck('wire', 'SUCCESS', { scenario });
    const initial = wireCheck('initial', 'SUCCESS', { scenario });
    const missing = wireCheck('initial', 'FAILURE', { scenario, errorMessage: 'Absent' });
    expect(scoreBareControl(control, [missing, wire], coverage, 1).passed).toBe(true);
    expect(scoreBareControl(control, [missing], coverage, 1).passed).toBe(false);
    expect(scoreBareControl(control, [initial, wire], coverage, 0).passed).toBe(false);
    expect(scoreBareControl(control, [initial, wireCheck('follow-up', 'SUCCESS', { scenario }), wire], coverage, 0).passed).toBe(true);
  });

  it('accepts no failure, including a formerly classified missing fixture with passing mapped tests', () => {
    const scenario = 'tools-call-image';
    const mock = { ...inventory(scenario, [scenario]), evidence: { real: { file: 'tests/real.test.ts', title: 'actual wire behavior' } } };
    const evidence = [{ file: 'tests/real.test.ts', title: 'actual wire behavior', status: 'passed' }];
    const success = wireCheck(scenario, 'SUCCESS', { scenario });
    const missing = wireCheck(scenario, 'FAILURE', { scenario, errorMessage: 'Failed: Tool test_image_content not found' });
    expect(scoreProductConformance(mock, [success], evidence).passed).toBe(true);
    for (const checks of [
      [missing], [{ ...missing, errorMessage: 'wire-schema regression' }], [success, missing],
      [{ ...success, status: 'SKIPPED' }], [{ ...success, status: 'UNKNOWN' }], [{ ...success, id: 'new-check' }],
    ]) expect(scoreProductConformance(mock, checks, evidence).passed).toBe(false);
    for (const absent of [[], [{ ...evidence[0], status: 'skipped' }], [{ ...evidence[0], title: 'renamed test' }]]) {
      expect(scoreProductConformance(mock, [success], absent).passed).toBe(false);
    }
    expect(missing.status).toBe('FAILURE');
  });

  it('rejects deleted, identity-less, duplicate and truncated records', () => {
    const scenario = 'server-stateless';
    const names = ['discover', 'missing-capability', 'routing'];
    const mock = inventory(scenario, names);
    const checks = names.map(id => wireCheck(id, 'SUCCESS', { scenario }));
    expect(scoreProductConformance(mock, checks, []).passed).toBe(true);
    for (const mutation of [
      [checks[0], checks[2]], [checks[0], { scenario, status: 'SUCCESS' }, checks[2]], [...checks, checks[1]], checks.slice(0, 2),
      ...[{ name: undefined }, { name: 'Changed' }, { scenario: 'tools-list' }, { timestamp: 'invalid' },
        { timestamp: '2026' }, { specReferences: null }, { status: 'WARNING', errorMessage: 'bad' }]
        .map(fields => [...checks.slice(0, 2), { ...checks[2], ...fields }]),
    ]) expect(scoreProductConformance(mock, mutation, []).passed).toBe(false);
  });

  it('distinguishes repeated metadata checks by fieldIssue and rejects a duplicated case', () => {
    const scenario = 'server-stateless', id = 'sep-2575-http-server-meta-invalid-400';
    const cases = ['missing-meta', 'missing-protocol-version', 'missing-client-capabilities'];
    const mock = { diagnosticWarnings: [], requiredChecks: { [scenario]: cases.map(fieldIssue => ({
      id, fieldIssue, name: 'Protocol check',
    })) } };
    const checks = cases.map(fieldIssue => wireCheck(id, 'SUCCESS', { scenario, details: { fieldIssue } }));
    expect(scoreInventory(mock, checks, [scenario]).passed).toBe(true);
    expect(scoreInventory(mock, [checks[0], checks[0], checks[2]], [scenario]).passed).toBe(false);
    expect(scoreInventory(mock, checks.map(c => ({ ...c, details: undefined })), [scenario]).passed).toBe(false);
  });

  it('requires every follow-up round and rejects a failure in any round', () => {
    const scenario = 'input-required-result-multi-round';
    const checks = profile.requiredChecks[scenario].map(({ id, name }: { id: string; name: string }) =>
      wireCheck(id, 'SUCCESS', { scenario, name }));
    expect(checks).toHaveLength(4);
    expect(scoreInventory(profile, checks, [scenario]).passed).toBe(true);
    for (const mutation of [
      checks.slice(0, 1), [{ ...checks[0], status: 'FAILURE', errorMessage: 'Missing tool' }, ...checks.slice(1)],
      [checks[0], checks[1], checks[1], checks[3]], [...checks.slice(0, 3), { ...checks[3], status: 'WARNING', errorMessage: 'No reply' }],
    ]) expect(scoreInventory(profile, mutation, [scenario]).passed).toBe(false);
  });

  it('requires the exact upstream skip, never reclassifies it as success and permits no new skip', () => {
    const scenario = 'tasks-status-notifications';
    const checks = profile.experimentalChecks[scenario].map(([id, name]: string[]) =>
      wireCheck(id!, id === scenario ? 'SKIPPED' : 'SUCCESS', {
        scenario, name, ...(id === scenario && { errorMessage: profile.taskNotificationSkip }),
      }));
    expect(scoreInventory(profile, checks, [scenario]).passed).toBe(true);
    expect(checks[0].status).toBe('SKIPPED');
    for (const changes of [{ status: 'SUCCESS' }, { errorMessage: 'Skipped for another reason' }]) {
      expect(scoreInventory(profile, [{ ...checks[0], ...changes }], [scenario]).passed).toBe(false);
    }
    const native = inventory('tools-list', ['wire-schema-valid']);
    expect(scoreInventory(native, [wireCheck('wire-schema-valid', 'SKIPPED', {
      scenario: 'tools-list', errorMessage: profile.taskNotificationSkip,
    })], native.nativeScenarios).passed).toBe(false);
  });

  it('requires all 62 prior probes with every positive successor, including repeated header IDs', () => {
    const checks: Array<ReturnType<typeof wireCheck> & { scenario: string }> = [];
    for (const scenario of Object.keys(profile.originalProbes)) {
      const entries = profile.requiredChecks[scenario]
        ?? profile.experimentalChecks[scenario].map(([id, name]: string[]) => ({ id, name }));
      for (const { id, name, fieldIssue } of entries) {
        checks.push({ ...wireCheck(id, 'SUCCESS', { name, details: { fieldIssue } }), scenario });
      }
    }
    const report = probeCoverage(profile, checks);
    expect(report).toMatchObject({ passed: true, total: 62, resolved: 62 });
    expect(Object.keys(profile.setupSuccessors)).toHaveLength(2);
    const cases = ['tasks-create-result-no-request-state', 'tasks-get-detailed-no-request-state',
      'sep-2243-server-reject-param-mismatch', 'json-schema-2020-12-tool-found', 'completion-complete'];
    for (const id of cases) {
      const check = checks.find(row => row.id === id)!;
      expect(check).toBeDefined();
      const rest = checks.filter(row => row !== check);
      for (const mutation of [rest, [...rest, { ...check, name: 'other case' }],
        [...rest, { ...check, status: 'FAILURE', errorMessage: 'Missing dependency' }]]) {
        expect(probeCoverage(profile, mutation).passed).toBe(false);
      }
    }
    expect(probeCoverage({ ...profile, originalProbes: { ...profile.originalProbes, 'completion-complete': [] } }, checks).passed).toBe(false);
  });
});
