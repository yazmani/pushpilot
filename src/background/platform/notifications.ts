import { browser, type Browser } from 'wxt/browser';
import * as store from '@/core/storage/store';
import { playSound } from '@/background/platform/offscreen';

export const ICON = '/icon/128.png';

export interface NotifyHandler {
  click?: (rest: string) => void | Promise<void>;
  button?: (rest: string, index: number) => void | Promise<void>;
  closedByUser?: (rest: string) => void | Promise<void>;
}

const handlers = new Map<string, NotifyHandler>();

/** Notification ids look like `<kind>:<rest>`; each kind registers its handler. */
export function onNotification(kind: string, handler: NotifyHandler) {
  handlers.set(kind, handler);
}

function route(id: string): [NotifyHandler | undefined, string] {
  const at = id.indexOf(':');
  return [handlers.get(id.slice(0, at)), id.slice(at + 1)];
}

export function registerNotificationListeners() {
  browser.notifications.onClicked.addListener((id) => {
    const [h, rest] = route(id);
    void h?.click?.(rest);
    void browser.notifications.clear(id);
  });
  browser.notifications.onButtonClicked.addListener((id, index) => {
    const [h, rest] = route(id);
    void h?.button?.(rest, index);
    void browser.notifications.clear(id);
  });
  browser.notifications.onClosed.addListener((id, byUser) => {
    if (!byUser) return;
    const [h, rest] = route(id);
    void h?.closedByUser?.(rest);
  });
}

export async function isSnoozed(): Promise<boolean> {
  const s = await store.get('settings');
  return s.snoozeUntil > Date.now();
}

export interface Toast {
  title: string;
  message: string;
  context?: string;
  icon?: string;
  image?: string;
  buttons?: string[];
  silent?: boolean;
}

export async function show(id: string, t: Toast, opts: { sticky?: boolean } = {}) {
  const settings = await store.get('settings');
  const options: Browser.notifications.NotificationCreateOptions = {
    type: t.image ? 'image' : 'basic',
    iconUrl: t.icon || ICON,
    title: t.title || 'Pushpilot',
    message: t.message || '',
    contextMessage: t.context,
    // Firefox rejects the whole notification over buttons; there a click opens the item instead.
    ...(import.meta.env.FIREFOX
      ? {}
      : {
          buttons: t.buttons?.slice(0, 2).map((title) => ({ title })),
          requireInteraction: opts.sticky ?? false,
          silent: true,
          priority: 2,
        }),
  };
  if (t.image) options.imageUrl = t.image;
  try {
    await browser.notifications.create(id, options);
  } catch (err) {
    // A bad icon/image URL rejects the whole toast; retry plain.
    console.warn('[pushpilot] notification failed, retrying without images', err);
    await browser.notifications.create(id, { ...options, type: 'basic', iconUrl: ICON, imageUrl: undefined });
  }
  if (settings.sound && !t.silent) void playSound(settings.soundChoice);
}

export function clear(id: string) {
  return browser.notifications.clear(id);
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Reads a response body while enforcing a byte cap as chunks arrive. With
 * `idleMs`, a body that stops arriving for that long is abandoned with a
 * TimeoutError, however long the whole download takes.
 */
export async function readBytesWithLimit(
  res: Response,
  maxBytes: number,
  { idleMs }: { idleMs?: number } = {},
): Promise<Uint8Array | undefined> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  if (reader) {
    for (;;) {
      const { done, value } = await (idleMs ? readWithin(reader, idleMs) : reader.read());
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return;
      }
      chunks.push(value);
    }
  } else {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) return;
    return new Uint8Array(buf);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** One read, cancelling the stream if nothing arrives within `ms`. */
async function readWithin(reader: ReadableStreamDefaultReader<Uint8Array>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject before cancelling: cancel() settles the pending read as done,
      // which would otherwise win the race and look like a complete body.
      reject(new DOMException('The download stalled', 'TimeoutError'));
      void reader.cancel().catch(() => undefined);
    }, ms);
  });
  try {
    return await Promise.race([reader.read(), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

const dataUrlCache = new Map<string, string>();

/** Notifications only accept data:/blob:/packaged URLs, so remote images are inlined. */
export async function toDataUrl(url: string | undefined, maxBytes = 1_500_000): Promise<string | undefined> {
  if (!url) return;
  if (url.startsWith('data:')) return url;
  const hit = dataUrlCache.get(url);
  if (hit) return hit;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return;
    const bytes = await readBytesWithLimit(res, maxBytes);
    if (!bytes) return;
    const type = res.headers.get('content-type') || 'image/png';
    const data = `data:${type};base64,${toBase64(bytes)}`;
    if (dataUrlCache.size > 50) dataUrlCache.clear();
    dataUrlCache.set(url, data);
    return data;
  } catch {
    return;
  }
}
