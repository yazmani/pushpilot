import type { OutgoingPush } from '@/core/messaging/rpc';
import { parseTarget } from '@/core/messaging/rpc';
import * as store from '@/core/storage/store';
import { deviceName, looksLikeUrl, normalizeUrl, personName, uid } from '@/core/utils/format';
import { readBytesWithLimit, show } from '@/background/platform/notifications';
import { readClipboard } from '@/background/platform/offscreen';
import { rememberPush } from '@/background/services/pushes';
// Imports each other; both only use the other inside functions.
import { sendOrQueue } from '@/background/services/outbox';
import { guard, requireClient } from '@/background/session';
import { i18n } from '#i18n';

export interface SendFailure {
  target: string;
  /** The guid this attempt used; a retry reuses it so Pushbullet won't create the push twice. */
  guid: string;
  error: unknown;
}

export interface SendOutcome {
  sent: string[];
  failed: SendFailure[];
}

/**
 * Creates one push per target (Pushbullet takes a single target per push).
 * Successful pushes are recorded; failures are reported per target instead of
 * thrown, so callers can queue only what didn't go out.
 *
 * Each push carries a guid. Pushbullet treats a repeated guid as the same push,
 * so a retry after a timeout (where the first attempt may have gone through)
 * passes the earlier guids back in rather than risk a duplicate.
 */
export async function sendPush(push: OutgoingPush, targets: string[], guids: Record<string, string> = {}): Promise<SendOutcome> {
  const pb = await requireClient();
  const self = await store.get('selfDeviceIden');
  const list = targets.length ? targets : ['all'];
  const base: Record<string, unknown> = { ...push };
  if (self) base.source_device_iden = self;
  for (const key of Object.keys(base)) if (base[key] === undefined || base[key] === '') delete base[key];

  const used = list.map((key) => guids[key] ?? uid());
  const results = await Promise.allSettled(
    list.map((key, i) => {
      const t = parseTarget(key);
      const body: Record<string, unknown> = { ...base, guid: used[i] };
      if (t.kind === 'device') body.device_iden = t.iden;
      if (t.kind === 'person') body.email = t.email;
      return guard(() => pb.createPush(body));
    }),
  );
  const sent: string[] = [];
  const failed: SendFailure[] = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    if (r.status === 'fulfilled') {
      sent.push(list[i]!);
      await rememberPush(r.value);
    } else {
      failed.push({ target: list[i]!, guid: used[i]!, error: r.reason });
    }
  }
  return { sent, failed };
}

/** Error for a send where some targets went out and others didn't (for toasts). */
export function partialError(sentCount: number, total: number, firstError: unknown): Error {
  const message = firstError instanceof Error ? firstError.message : String(firstError ?? '');
  return new Error(i18n.t('bg.partial', [String(sentCount), String(total), message]));
}

/** Device and people names for a list of targets, for messages. */
export async function describeTargets(targets: string[]): Promise<string> {
  const { devices, chats, selfDeviceIden } = await store.getMany(['devices', 'chats', 'selfDeviceIden']);
  const names = targets.map((key) => {
    const t = parseTarget(key);
    if (t.kind === 'all') return i18n.t('bg.yourOtherDevices');
    if (t.kind === 'device')
      return t.iden === selfDeviceIden ? i18n.t('settings.thisBrowser') : deviceName(devices.find((d) => d.iden === t.iden));
    return personName(
      chats.find((c) => c.with.email === t.email),
      t.email,
    );
  });
  return names.join(', ');
}

/** Pushes from places without UI (context menu, shortcut) confirm with a quiet toast. */
export async function sendQuietly(push: OutgoingPush, targets: string[], label: string) {
  try {
    if ((await sendOrQueue(push, targets)).queued) {
      await show(`info:queued-${Date.now()}`, { title: i18n.t('send.queued'), message: label, silent: true });
      return;
    }
    await show(`info:sent-${Date.now()}`, {
      title: i18n.t('send.sentTo', [await describeTargets(targets)]),
      message: label,
      silent: true,
    });
  } catch (err) {
    await show(`info:fail-${Date.now()}`, {
      title: i18n.t('bg.sendFailed'),
      message: err instanceof Error ? err.message : String(err),
      silent: true,
    });
  }
}

const MAX_IMAGE_BYTES = 25_000_000;
/** How long the image server may take to answer, and then to send each next chunk. */
const IMAGE_STALL_MS = 15_000;

export async function sendImage(srcUrl: string, targets: string[], pageUrl?: string) {
  const pb = await requireClient();
  try {
    // The time limit covers the wait for an answer and any stall in the body,
    // not the whole download: a large image on a slow link still gets through.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new DOMException('No answer', 'TimeoutError')), IMAGE_STALL_MS);
    const res = await fetch(srcUrl, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) throw new Error(String(res.status));
    const bytes = await readBytesWithLimit(res, MAX_IMAGE_BYTES, { idleMs: IMAGE_STALL_MS });
    if (!bytes) throw new Error('Image too large');
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: res.headers.get('content-type') || 'image/png' });
    const name = decodeURIComponent(new URL(srcUrl).pathname.split('/').pop() || 'image').slice(0, 120) || 'image';
    const file = await guard(() =>
      pb.upload(blob, /\.\w{2,5}$/.test(name) ? name : `${name}.${blob.type.split('/')[1] || 'png'}`),
    );
    await sendQuietly({ type: 'file', ...file, body: pageUrl }, targets, file.file_name);
  } catch {
    // Cross-origin or data the worker can’t read: send the address instead.
    await sendQuietly({ type: 'link', title: i18n.t('kind.image'), url: srcUrl }, targets, srcUrl);
  }
}

export async function sendClipboard(text: string) {
  const pb = await requireClient();
  const { me, selfDeviceIden } = await store.getMany(['me', 'selfDeviceIden']);
  if (!me?.pro) throw new Error(i18n.t('bg.needsPro'));
  await guard(() =>
    pb.ephemeral({
      type: 'clip',
      body: text,
      source_user_iden: me?.iden,
      source_device_iden: selfDeviceIden,
    }),
  );
}

/** Pushes the copied text (as a link if it's an address) to the default target. */
export async function pushClipboard() {
  const text = (await readClipboard()).trim();
  if (!text) {
    await show(`info:clip-empty-${Date.now()}`, {
      title: i18n.t('bg.nothingTitle'),
      message: i18n.t('bg.nothingBody'),
      silent: true,
    });
    return;
  }
  void store.set({ triedShortcut: true });
  const { defaultTarget } = await store.get('settings');
  const push: OutgoingPush = looksLikeUrl(text) ? { type: 'link', url: normalizeUrl(text) } : { type: 'note', body: text };
  await sendQuietly(push, [defaultTarget], text.slice(0, 200));
}
