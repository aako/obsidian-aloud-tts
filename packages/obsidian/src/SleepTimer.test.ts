import { afterEach, describe, expect, it, vi } from "vitest";
import { SleepTimer } from "./SleepTimer";

describe("sleep timer", () => {
  afterEach(() => vi.useRealTimers());

  it("expires once at the wall-clock deadline", () => {
    vi.useFakeTimers();
    const changed = vi.fn();
    const expire = vi.fn();
    const timer = new SleepTimer(changed);
    timer.arm(5, expire);
    vi.advanceTimersByTime(299_999);
    expect(expire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expire).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenLastCalledWith(undefined);
    vi.advanceTimersByTime(60_000);
    expect(expire).toHaveBeenCalledOnce();
  });

  it("rechecks the deadline on visibility after suspended timers", () => {
    vi.useFakeTimers();
    const expire = vi.fn();
    const timer = new SleepTimer(vi.fn());
    timer.arm(10, expire);
    vi.setSystemTime(Date.now() + 600_001);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(expire).toHaveBeenCalledOnce();
  });

  it("cancels and replaces a previous timer", () => {
    vi.useFakeTimers();
    const old = vi.fn();
    const next = vi.fn();
    const timer = new SleepTimer(vi.fn());
    timer.arm(5, old);
    timer.arm(15, next);
    vi.advanceTimersByTime(300_000);
    expect(old).not.toHaveBeenCalled();
    timer.cancel();
    vi.advanceTimersByTime(900_000);
    expect(next).not.toHaveBeenCalled();
  });
});
