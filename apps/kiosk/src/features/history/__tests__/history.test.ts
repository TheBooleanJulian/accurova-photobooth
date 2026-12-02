import { beforeEach, describe, expect, it } from 'vitest';
import { addHistory, loadHistory, removeHistory } from '../history';

const T0 = Date.parse('2026-12-02T00:00:00Z');
const entry = (token: string, at: number, hours = 24) => ({ token, at, expiresAt: new Date(at + hours * 3600_000).toISOString() });

describe('kiosk photo history', () => {
  beforeEach(() => localStorage.clear());

  it('lists valid photos newest first and drops expired ones', () => {
    addHistory('lrdt', entry('old', T0 - 30 * 3600_000), T0 - 30 * 3600_000); // expired by T0
    addHistory('lrdt', entry('a', T0 - 2000), T0);
    addHistory('lrdt', entry('b', T0 - 1000), T0);
    expect(loadHistory('lrdt', T0).map((e) => e.token)).toEqual(['b', 'a']);
  });

  it('keeps one entry per token, separates templates and forgets removed photos', () => {
    addHistory('lrdt', entry('a', T0), T0);
    addHistory('lrdt', entry('a', T0 + 1), T0);
    addHistory('other', entry('x', T0), T0);
    expect(loadHistory('lrdt', T0)).toHaveLength(1);
    removeHistory('lrdt', 'a');
    expect(loadHistory('lrdt', T0)).toEqual([]);
    expect(loadHistory('other', T0).map((e) => e.token)).toEqual(['x']);
  });

  it('survives corrupt storage', () => {
    localStorage.setItem('photobooth:lrdt:history', '{not json');
    expect(loadHistory('lrdt', T0)).toEqual([]);
  });
});
