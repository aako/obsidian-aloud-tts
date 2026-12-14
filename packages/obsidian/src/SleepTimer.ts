/** A wall-clock timer scoped to a single playback session. */
export class SleepTimer {
  private timeout: ReturnType<typeof setTimeout> | undefined;
  private deadline: number | undefined;
  private expire: (() => void) | undefined;

  constructor(private onDeadline: (deadline?: number) => void) {}

  arm(minutes: number, expire: () => void): void {
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 120)
      throw new Error("Invalid sleep timer duration.");
    this.cancel();
    this.deadline = Date.now() + minutes * 60_000;
    this.expire = expire;
    this.onDeadline(this.deadline);
    document.addEventListener("visibilitychange", this.check);
    window.addEventListener("pageshow", this.check);
    window.addEventListener("focus", this.check);
    this.check();
  }

  private check = (): void => {
    if (this.deadline === undefined) return;
    clearTimeout(this.timeout);
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) {
      const expire = this.expire;
      this.cancel();
      expire?.();
    } else {
      this.timeout = setTimeout(this.check, remaining);
    }
  };

  cancel(): void {
    clearTimeout(this.timeout);
    this.timeout = undefined;
    this.deadline = undefined;
    this.expire = undefined;
    document.removeEventListener("visibilitychange", this.check);
    window.removeEventListener("pageshow", this.check);
    window.removeEventListener("focus", this.check);
    this.onDeadline(undefined);
  }
}
