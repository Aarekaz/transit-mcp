import { describe, expect, it, vi } from 'vitest';
import publisher, { authorizedRun, checkPending, objectKey, type PublisherEnv } from '../../src/sf-publisher';

const workflow = 'Aarekaz/transit-mcp/.github/workflows/sfbay.yml@refs/heads/main';
const claims = { repository_id: '1122950574', repository_owner_id: '36888347', ref: 'refs/heads/main', event_name: 'schedule', workflow_ref: workflow };
const current = 'a'.repeat(64), previous = 'b'.repeat(64);
const at = Date.parse('2026-12-26T19:00:00Z');

describe('SF 511 publication', () => {
  it('refuses unauthenticated requests before touching storage', async () => {
    const response = await publisher.fetch(new Request('https://example.org/source'), {} as PublisherEnv, {} as ExecutionContext);
    expect(response.status).toBe(404);
  });
  it('only accepts its own scheduled or manually dispatched main workflow', () => {
    expect(authorizedRun(claims)).toBe(true);
    expect(authorizedRun({ ...claims, event_name: 'workflow_dispatch' })).toBe(true);
    for (const other of [{ ref: 'refs/heads/dev' }, { event_name: 'pull_request_target' }, { workflow_ref: 'other' },
      { repository_id: '123' }, { job_workflow_ref: 'foreign' }, { repository_owner_id: '123' }]) {
      expect(authorizedRun({ ...claims, ...other })).toBe(false);
    }
  });
  it('never stages a pointer, foreign coverage, or mismatched schedule digest', () => {
    const path = 'artifacts/sfbay/v2/sf511/20261226/003600/';
    expect(objectKey(path + current + '.bin', current)).toBe(true);
    expect(objectKey(path + current + '.bin', previous)).toBe(false);
    expect(objectKey('artifacts/sfbay/v2/current.json', current)).toBe(false);
    expect(objectKey(path.replace('sfbay', 'dc') + current + '.bin', current)).toBe(false);
  });
  it.each([
    [current, 0.98, 60, true, 'verified'],
    [current, 0.30, 60, true, 'rolled_back'],
    [previous, 1, 60, true, 'pending'],
    [previous, 1, 1000, false, 'rolled_back'],
    [current, 1, 60, false, 'pending'],
    [current, 1, 1000, false, 'rolled_back'],
  ] as const)('handles %s rate %s after %s seconds with journeys %s as %s', async (artifactVersion, rate, elapsed, journeys, expected) => {
    const put = vi.fn(async (_key: string, _data: string) => ({ etag: 'new' }));
    const pointer = { current, previous, rollbackPrevious: 'c'.repeat(64), pendingSince: at - elapsed * 1000 };
    const result = await checkPending({ put } as unknown as R2Bucket, { pointer, etag: 'before' },
      { artifactVersion, rate, eligible: 100, atSeconds: at / 1000 }, at, journeys);
    expect(result).toBe(expected);
    if (expected === 'rolled_back') expect(JSON.parse(put.mock.calls[0]![1])).toEqual({ current: previous, previous: pointer.rollbackPrevious });
    if (expected === 'pending') expect(put).not.toHaveBeenCalled();
    else expect(put).toHaveBeenCalledWith('artifacts/sfbay/v2/current.json',
      expect.stringContaining('"current":"' + (expected === 'verified' ? current : previous) + '"'), expect.objectContaining({ onlyIf: { etagMatches: 'before' } }));
  });
});
