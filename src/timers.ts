export type TimerHandle = number | ReturnType<typeof setTimeout>;

export function startTimeout(callback: () => void, ms: number): TimerHandle {
  if (typeof window !== "undefined") {
    return window.setTimeout(callback, ms);
  }
  const schedule = setTimeout;
  return schedule(callback, ms);
}

export function stopTimeout(handle: TimerHandle): void {
  if (typeof window !== "undefined") {
    window.clearTimeout(handle as number);
    return;
  }
  const cancel = clearTimeout;
  cancel(handle as ReturnType<typeof setTimeout>);
}
