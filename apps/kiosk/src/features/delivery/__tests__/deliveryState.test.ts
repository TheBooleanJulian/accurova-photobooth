import { describe, expect, it } from 'vitest';
import { DELIVERY_PENDING_MS, deliveryCardState } from '../deliveryState';

describe('deliveryCardState', () => {
  it('stays neutral while delivery is actively retrying', () => {
    expect(deliveryCardState({ uploadFailed: false, online: true, pendingMs: 0 })).toBe('preparing');
    expect(deliveryCardState({ uploadFailed: false, online: true, pendingMs: 6_000 })).toBe('preparing');
    expect(deliveryCardState({ uploadFailed: false, online: true, pendingMs: DELIVERY_PENDING_MS - 1 })).toBe(
      'preparing',
    );
  });

  it('calls it offline after a full minute of sustained failure', () => {
    expect(deliveryCardState({ uploadFailed: false, online: true, pendingMs: DELIVERY_PENDING_MS })).toBe('offline');
    expect(deliveryCardState({ uploadFailed: false, online: true, pendingMs: 120_000 })).toBe('offline');
  });

  it('stays neutral indefinitely while the booth is offline (M2: offline is not a failure)', () => {
    expect(deliveryCardState({ uploadFailed: false, online: false, pendingMs: 0 })).toBe('preparing');
    expect(deliveryCardState({ uploadFailed: false, online: false, pendingMs: DELIVERY_PENDING_MS })).toBe('preparing');
    expect(deliveryCardState({ uploadFailed: false, online: false, pendingMs: 600_000 })).toBe('preparing');
  });

  it('reports permanent upload failure above everything else', () => {
    expect(deliveryCardState({ uploadFailed: true, online: true, pendingMs: 0 })).toBe('failed');
    expect(deliveryCardState({ uploadFailed: true, online: false, pendingMs: 120_000 })).toBe('failed');
  });
});
