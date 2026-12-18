import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyConnectivity,
  connectivity,
  mayReachServer,
  reportNetworkFailure,
  reportNetworkSuccess,
  resetConnectivityForTests,
} from '../connectivity';

afterEach(() => resetConnectivityForTests());

describe('classifyConnectivity', () => {
  it('is offline whenever the browser reports no network', () => {
    expect(classifyConnectivity(false, null)).toBe('offline');
    expect(classifyConnectivity(false, true)).toBe('offline');
    expect(classifyConnectivity(false, false)).toBe('offline');
  });

  it('is unreachable when the browser is online but the API probe failed', () => {
    expect(classifyConnectivity(true, false)).toBe('unreachable');
  });

  it('is online when the probe answered or has not run yet', () => {
    expect(classifyConnectivity(true, true)).toBe('online');
    expect(classifyConnectivity(true, null)).toBe('online');
  });
});

describe('mayReachServer', () => {
  it('only fully-offline booths skip server calls', () => {
    expect(mayReachServer('online')).toBe(true);
    expect(mayReachServer('unreachable')).toBe(true);
    expect(mayReachServer('offline')).toBe(false);
  });
});

describe('connectivity store', () => {
  it('tracks reported network outcomes', () => {
    expect(connectivity()).toBe('online');
    reportNetworkFailure();
    expect(connectivity()).toBe('unreachable');
    reportNetworkSuccess();
    expect(connectivity()).toBe('online');
  });
});
