import { describe, expect, it } from 'vitest';
import { isLocalSessionId, newLocalSessionId, serverSessionId } from '../localSession';

describe('local session ids', () => {
  it('generates prefixed, distinct ids', () => {
    const a = newLocalSessionId();
    const b = newLocalSessionId();
    expect(a.startsWith('local-')).toBe(true);
    expect(a).not.toBe(b);
  });

  it('recognises local ids and only local ids', () => {
    expect(isLocalSessionId(newLocalSessionId())).toBe(true);
    expect(isLocalSessionId('s1')).toBe(false);
    expect(isLocalSessionId(null)).toBe(false);
    expect(isLocalSessionId(undefined)).toBe(false);
    expect(isLocalSessionId('')).toBe(false);
  });

  it('maps local ids to no server session', () => {
    expect(serverSessionId('local-abc')).toBeNull();
    expect(serverSessionId('s1')).toBe('s1');
    expect(serverSessionId(null)).toBeNull();
    expect(serverSessionId(undefined)).toBeNull();
  });
});
