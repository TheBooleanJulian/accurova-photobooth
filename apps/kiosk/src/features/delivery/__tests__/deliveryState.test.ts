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

  it('calls it offline immediately when the browser reports offline', () => {
    expect(deliveryCardState({ uploadFailed: false, online: false, pendingMs: 0 })).toBe('offline');
  });

  it('reports permanent upload failure above everything else', () => {
    expect(deliveryCardState({ uploadFailed: true, online: true, pendingMs: 0 })).toBe('failed');
    expect(deliveryCardState({ uploadFailed: true, online: false, pendingMs: 120_000 })).toBe('failed');
  });
});
