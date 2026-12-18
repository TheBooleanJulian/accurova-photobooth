import { describe, expect, it, vi } from 'vitest';
import { PRINT_PREPARE_ATTEMPTS, prepareBackoffMs, runPrepareAttempts } from '../usePrint';

describe('prepareBackoffMs', () => {
  it('backs off 300 ms then 900 ms between attempts', () => {
    expect(prepareBackoffMs(2)).toBe(300);
    expect(prepareBackoffMs(3)).toBe(900);
  });
});

describe('runPrepareAttempts', () => {
  it('succeeds on the first attempt without sleeping', async () => {
    const sleep = vi.fn(async () => undefined);
    const attempt = vi.fn(async () => undefined);
    await expect(runPrepareAttempts(attempt, { sleep })).resolves.toBe(true);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries transient failures and succeeds on a later attempt', async () => {
    const sleep = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error('decode failed'))
      .mockRejectedValueOnce(new Error('encode failed'))
      .mockResolvedValue(undefined);
    await expect(runPrepareAttempts(attempt, { sleep })).resolves.toBe(true);
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([300, 900]);
  });

  it('reports failure only after every attempt has failed', async () => {
    const sleep = vi.fn(async () => undefined);
    const attempt = vi.fn(async () => {
      throw new Error('still failing');
    });
    await expect(runPrepareAttempts(attempt, { sleep })).resolves.toBe(false);
    expect(attempt).toHaveBeenCalledTimes(PRINT_PREPARE_ATTEMPTS);
  });

  it('stops retrying when the run is superseded', async () => {
    const sleep = vi.fn(async () => undefined);
    let current = true;
    const attempt = vi.fn(async () => {
      current = false; // a newer prepare replaced this run mid-flight
      throw new Error('superseded');
    });
    await expect(runPrepareAttempts(attempt, { sleep, isCurrent: () => current })).resolves.toBe(false);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
