import { describe, expect, it } from 'vitest';
import { mergeHealth } from './health';

describe('portal health', () => {
  const t1 = '2026-12-03T10:00:00Z', t2 = '2026-12-04T10:00:00Z';
  it('records a good run', () => {
    expect(mergeHealth({}, { idealista: { found: 80, error: null } }, t1))
      .toEqual({ idealista: { lastOk: t1, listings: 80, lastRun: t1, error: null } });
  });
  it('keeps the last good time when a later run fails, and shows the error', () => {
    const h = mergeHealth({}, { idealista: { found: 80, error: null } }, t1);
    const after = mergeHealth(h, { idealista: { found: 0, error: 'idealista is blocking us (banned)' } }, t2);
    expect(after.idealista).toEqual({ lastOk: t1, listings: 0, lastRun: t2, error: 'idealista is blocking us (banned)' });
  });
  it('a run that read nothing and said nothing is still a problem', () => {
    expect(mergeHealth({}, { fotocasa: { found: 0, error: null } }, t1).fotocasa.error).toMatch(/0 listings/);
  });
  it('leaves portals that were not searched alone', () => {
    const h = mergeHealth({}, { idealista: { found: 5, error: null } }, t1);
    expect(mergeHealth(h, { fotocasa: { found: 5, error: null } }, t2).idealista.lastRun).toBe(t1);
  });
});
