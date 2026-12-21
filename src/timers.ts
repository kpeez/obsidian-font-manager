export type TimerHandle = () => void;

export function startTimeout(callback: () => void, ms: number): TimerHandle {
  if (typeof window !== "undefined") {
    const id = window.setTimeout(callback, ms);
    return () => {
      window.clearTimeout(id);
    };
  }
  const schedule = setTimeout;
  const cancel = clearTimeout;
  const id = schedule(callback, ms);
  return () => {
    cancel(id);
  };
}

export function stopTimeout(handle: TimerHandle): void {
  handle();
}
