import { useCallback, useSyncExternalStore } from 'react';

/**
 * Whether `until` (epoch ms) is still in the future. Re-renders once when it
 * passes, so a snooze or rate-limit notice goes away by itself, without
 * reading the clock during render.
 */
export function useBefore(until: number): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const left = until - Date.now();
      if (left <= 0) return () => undefined;
      const t = setTimeout(onChange, left + 50);
      return () => clearTimeout(t);
    },
    [until],
  );
  const isBefore = useCallback(() => Date.now() < until, [until]);
  return useSyncExternalStore(subscribe, isBefore);
}
