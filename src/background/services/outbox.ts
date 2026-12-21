import type { OutgoingPush } from '@/core/messaging/rpc';
import { ApiError } from '@/core/pushbullet/client';
import * as store from '@/core/storage/store';
import { uid } from '@/core/utils/format';
import { describeTargets, partialError, sendPush, type SendFailure } from '@/background/services/send';
import { i18n } from '#i18n';

/**
 * Pushes that couldn't go out because the connection dropped (or Pushbullet
 * was briefly down) wait here and are retried when the browser is back
 * online, instead of being lost.
 */
export interface OutboxItem {
  id: string;
  push: OutgoingPush;
  targets: string[];
  /** Guid per target from the first attempt, reused on every retry (older items have none). */
  guids?: Record<string, string>;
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

function guidsOf(failures: SendFailure[]): Record<string, string> {
  return Object.fromEntries(failures.map((f) => [f.target, f.guid]));
}

function targetsOf(failures: SendFailure[]): string[] {
  return failures.map((f) => f.target);
}

async function queue(push: OutgoingPush, targets: string[], guids: Record<string, string> = {}) {
  const all = Object.fromEntries(targets.map((t) => [t, guids[t] ?? uid()]));
  await store.update('outbox', (items) => [...items, { id: uid(), push, targets, guids: all, created: Date.now() / 1000 }]);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Sends now, queueing only the targets that failed for a temporary reason.
 * A permanent failure on any target still throws (so the caller can report
 * it); the message then also names the targets that were queued.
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
  if (transient.length) await queue(push, targetsOf(transient), guidsOf(transient));
  if (permanent.length) {
    // All failed permanently: surface the first reason. Some went out: say so.
    const failure = outcome.sent.length
      ? partialError(outcome.sent.length, outcome.sent.length + outcome.failed.length, permanent[0]!.error).message
      : errorMessage(permanent[0]!.error);
    const retrying = transient.length ? ` ${i18n.t('bg.willRetry', [await describeTargets(targetsOf(transient))])}` : '';
    throw new Error(failure + retrying);
  }
  return { queued: true };
}

let flushing: Promise<void> | null = null;

/** Retries everything waiting, oldest first. Runs one at a time. */
export function flushOutbox(): Promise<void> {
  flushing ??= (async () => {
    for (const item of await store.get('outbox')) {
      if (item.error) continue;
      // Items queued before guids existed get theirs now, before the first retry.
      let guids = item.guids;
      if (!guids) {
        guids = Object.fromEntries(item.targets.map((t) => [t, uid()]));
        const fixed = guids;
        await store.update('outbox', (all) => all.map((x) => (x.id === item.id ? { ...x, guids: fixed } : x)));
      }
      let outcome;
      try {
        outcome = await sendPush(item.push, item.targets, guids);
      } catch (err) {
        if (isTransient(err)) break; // still offline: try again on the next trigger
        const error = errorMessage(err);
        await store.update('outbox', (all) => all.map((x) => (x.id === item.id ? { ...x, error } : x)));
        continue;
      }
      if (!outcome.failed.length) {
        await store.update('outbox', (all) => all.filter((x) => x.id !== item.id));
        continue;
      }
      // Targets that went out on this attempt drop out of the item; only the
      // failures stay, so a retry never sends a duplicate to a device.
      const { transient, permanent } = splitFailures(outcome.failed);
      if (!transient.length) {
        await store.update('outbox', (all) =>
          all.map((x) =>
            x.id === item.id
              ? { ...x, targets: targetsOf(permanent), guids: guidsOf(permanent), error: errorMessage(permanent[0]!.error) }
              : x,
          ),
        );
        continue;
      }
      // The temporary failures keep this item (and its place in line) so they
      // are retried automatically; permanent ones move to their own item that
      // waits for the user to retry or cancel.
      const parked: OutboxItem | undefined = permanent.length
        ? {
            id: uid(),
            push: item.push,
            targets: targetsOf(permanent),
            guids: guidsOf(permanent),
            created: item.created,
            error: errorMessage(permanent[0]!.error),
          }
        : undefined;
      await store.update('outbox', (all) => [
        ...all.map((x) => (x.id === item.id ? { ...x, targets: targetsOf(transient), guids: guidsOf(transient) } : x)),
        ...(parked ? [parked] : []),
      ]);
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
