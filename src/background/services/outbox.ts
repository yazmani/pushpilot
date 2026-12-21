import type { OutgoingPush } from '@/core/messaging/rpc';
import { ApiError } from '@/core/pushbullet/client';
import * as store from '@/core/storage/store';
import { uid } from '@/core/utils/format';
import { partialError, sendPush, type SendFailure } from '@/background/services/send';

/**
 * Pushes that couldn't go out because the connection dropped (or Pushbullet
 * was briefly down) wait here and are retried when the browser is back
 * online, instead of being lost.
 */
export interface OutboxItem {
  id: string;
  push: OutgoingPush;
  targets: string[];
  created: number;
  /** Set when a retry failed for a reason waiting won't fix. */
  error?: string;
}

/** Offline, network failure, Pushbullet down or rate-limiting: worth retrying later. */
export function isTransient(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof ApiError) return err.status >= 500 || err.status === 429;
  if (err instanceof TypeError) return true; // fetch's "Failed to fetch"
  // AbortSignal.timeout() rejects with a DOMException named TimeoutError.
  return err instanceof DOMException && err.name === 'TimeoutError';
}

/** Splits per-target failures into ones waiting will fix and ones it won't. */
export function splitFailures(failures: SendFailure[]): { transient: SendFailure[]; permanent: SendFailure[] } {
  const transient: SendFailure[] = [];
  const permanent: SendFailure[] = [];
  for (const f of failures) (isTransient(f.error) ? transient : permanent).push(f);
  return { transient, permanent };
}

async function queue(push: OutgoingPush, targets: string[]) {
  await store.update('outbox', (all) => [...all, { id: uid(), push, targets, created: Date.now() / 1000 }]);
}

function firstErrorMessage(f: SendFailure): string {
  return f.error instanceof Error ? f.error.message : String(f.error);
}

/**
 * Sends now, queueing only the targets that failed for a temporary reason.
 * A permanent failure on any target still throws (so the caller can report
 * it), while any transient failure on another target is still queued first.
 */
export async function sendOrQueue(push: OutgoingPush, targets: string[]): Promise<{ queued: boolean }> {
  let outcome;
  try {
    outcome = await sendPush(push, targets);
  } catch (err) {
    // requireClient / storage errors, not per-target send failures.
    if (!isTransient(err)) throw err;
    await queue(push, targets);
    return { queued: true };
  }
  if (!outcome.failed.length) return { queued: false };
  const { transient, permanent } = splitFailures(outcome.failed);
  if (transient.length)
    await queue(
      push,
      transient.map((f) => f.target),
    );
  if (permanent.length) {
    // All failed permanently: surface the first reason. Some went out: say so.
    throw outcome.sent.length
      ? partialError(outcome.sent.length, outcome.sent.length + outcome.failed.length, permanent[0]!.error)
      : new Error(firstErrorMessage(permanent[0]!));
  }
  return { queued: true };
}

let flushing: Promise<void> | null = null;

/** Retries everything waiting, oldest first. Runs one at a time. */
export function flushOutbox(): Promise<void> {
  flushing ??= (async () => {
    for (const item of await store.get('outbox')) {
      if (item.error) continue;
      let outcome;
      try {
        outcome = await sendPush(item.push, item.targets);
      } catch (err) {
        if (isTransient(err)) break; // still offline: try again on the next trigger
        const error = err instanceof Error ? err.message : String(err);
        await store.update('outbox', (all) => all.map((x) => (x.id === item.id ? { ...x, error } : x)));
        continue;
      }
      if (!outcome.failed.length) {
        await store.update('outbox', (all) => all.filter((x) => x.id !== item.id));
        continue;
      }
      // Targets that went out on this attempt drop out of the item; only the
      // failures stay, so a retry never sends a duplicate to a device.
      const remaining = outcome.failed.map((f) => f.target);
      const { transient, permanent } = splitFailures(outcome.failed);
      if (permanent.length) {
        await store.update('outbox', (all) =>
          all.map((x) => (x.id === item.id ? { ...x, targets: remaining, error: firstErrorMessage(permanent[0]!) } : x)),
        );
        continue;
      }
      if (transient.length && remaining.length < item.targets.length) {
        await store.update('outbox', (all) => all.map((x) => (x.id === item.id ? { ...x, targets: remaining } : x)));
      }
      break; // still temporary: try again on the next trigger
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

export async function retryOutboxItem(id: string) {
  await store.update('outbox', (all) => all.map((x) => (x.id === id ? { ...x, error: undefined } : x)));
  await flushOutbox();
}

export function cancelOutboxItem(id: string) {
  return store.update('outbox', (all) => all.filter((x) => x.id !== id));
}
