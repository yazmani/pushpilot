import { useCallback, useSyncExternalStore } from 'react';

interface Clock {
  now: number;
  listeners: Set<() => void>;
  timer?: ReturnType<typeof setInterval>;
}

const clocks = new Map<number, Clock>();

function getClock(intervalMs: number): Clock {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = { now: Date.now(), listeners: new Set() };
    clocks.set(intervalMs, clock);
  }
  return clock;
}

/** Re-renders periodically so relative times ("4m ago") stay fresh, sharing one timer per interval. */
export function useNow(intervalMs = 30_000) {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const clock = getClock(intervalMs);
      clock.listeners.add(onStoreChange);
      if (!clock.timer) {
        clock.now = Date.now();
        clock.timer = setInterval(() => {
          clock.now = Date.now();
          for (const listener of clock.listeners) listener();
        }, intervalMs);
      }
      return () => {
        clock.listeners.delete(onStoreChange);
        if (!clock.listeners.size && clock.timer) {
          clearInterval(clock.timer);
          clock.timer = undefined;
          clocks.delete(intervalMs);
        }
      };
    },
    [intervalMs],
  );
  const getSnapshot = useCallback(() => getClock(intervalMs).now, [intervalMs]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
