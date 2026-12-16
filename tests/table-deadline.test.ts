import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchTableDeadline } from '../lib/event-table-payment-policy';

describe('table balance deadline', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([1, 2_147_483_647, 2_147_483_648, 31 * 86400000, 60 * 86400000])('waits until the full deadline (%i ms)', delay => {
    vi.useFakeTimers();
    const reached = vi.fn();
    const cancel = watchTableDeadline(new Date(Date.now() + delay).toISOString(), reached);
    vi.advanceTimersByTime(delay - 1);
    expect(reached).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reached).toHaveBeenCalledTimes(1);
    cancel();
  });

  it('cancels an intermediate wait when leaving a reservation', () => {
    vi.useFakeTimers();
    const reached = vi.fn();
    const cancel = watchTableDeadline(new Date(Date.now() + 31 * 86400000).toISOString(), reached);
    vi.advanceTimersByTime(2_147_483_647);
    cancel();
    vi.advanceTimersByTime(31 * 86400000);
    expect(reached).not.toHaveBeenCalled();
  });

  it('immediately closes a past or invalid deadline', () => {
    const reached = vi.fn();
    watchTableDeadline('2000-01-01T00:00:00Z', reached);
    watchTableDeadline('invalid', reached);
    expect(reached).toHaveBeenCalledTimes(2);
  });
});
