import { decryptJson, encrypt } from './crypto';
import type { Chat, Device, PhonebookEntry, Push, SmsMessage, SmsThread, Subscription, TextFile, User } from './types';
import { i18n } from '#i18n';

export const API = 'https://api.pushbullet.com';
export const STREAM = 'wss://stream.pushbullet.com/websocket/';

/** Pushbullet's wording for a send blocked by an idle account (it still answers 401). */
export function isDormantMessage(message: string): boolean {
  return /not been used for over a month/i.test(message);
}

function clock(ms: number) {
  return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/** How long an upload may go without sending anything before it's abandoned. */
const UPLOAD_STALL_MS = 60_000;

/**
 * Time allowed for an upload whose progress can't be watched: a minute, plus
 * enough for a slow (~400 kbps) link, so a 25 MB file gets about 10 minutes.
 */
export function uploadTimeoutMs(bytes: number): number {
  return 60_000 + Math.ceil(bytes / 50);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** For 429s: when Pushbullet lifts the limit (ms since epoch). */
    readonly retryAt?: number,
    /** Sends blocked because the account has been idle for over a month; the token itself is still valid. */
    readonly dormant = false,
  ) {
    super(message);
  }
  get unauthorized() {
    return this.status === 401 || this.status === 403;
  }
}

type Json = Record<string, unknown>;

export interface UploadTicket {
  file_name: string;
  file_type: string;
  file_url: string;
  upload_url: string;
  data?: Record<string, string>;
}

export class Pushbullet {
  constructor(
    readonly token: string,
    readonly e2eKey: string | null = null,
  ) {}

  private async call<T>(path: string, init: { method?: string; body?: Json } = {}): Promise<T> {
    // A hung request would stall the sync queue behind it forever.
    const res = await fetch(API + path, {
      signal: AbortSignal.timeout(30_000),
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers: {
        'Access-Token': this.token,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    if (res.status === 429) {
      // Pushbullet caps requests per account (all its apps together) and says when it resets.
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      const retryAt = reset > Date.now() ? reset : Date.now() + 15 * 60_000;
      throw new ApiError(429, i18n.t('app.rateLimited', [clock(retryAt)]), retryAt);
    }
    if (!res.ok) {
      let message = res.statusText;
      try {
        const err = (await res.json()) as { error?: { message?: string } };
        message = err.error?.message ?? message;
      } catch {
        // non-JSON error body
      }
      throw new ApiError(
        res.status,
        message || i18n.t('bg.requestFailed', [String(res.status)]),
        undefined,
        isDormantMessage(message),
      );
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  me() {
    return this.call<User>('/v2/users/me');
  }

  async devices() {
    return (await this.call<{ devices: Device[] }>('/v2/devices?active=true')).devices;
  }

  createDevice(device: Partial<Device>) {
    return this.call<Device>('/v2/devices', { body: device as Json });
  }

  updateDevice(iden: string, patch: Partial<Device>) {
    return this.call<Device>(`/v2/devices/${iden}`, { body: patch as Json });
  }

  deleteDevice(iden: string) {
    return this.call<Json>(`/v2/devices/${iden}`, { method: 'DELETE' });
  }

  async chats() {
    return (await this.call<{ chats: Chat[] }>('/v2/chats?active=true')).chats.filter((c) => c.active);
  }

  setChatMuted(iden: string, muted: boolean) {
    return this.call<Chat>(`/v2/chats/${iden}`, { body: { muted } });
  }

  async subscriptions() {
    return (await this.call<{ subscriptions: Subscription[] }>('/v2/subscriptions?active=true')).subscriptions.filter(
      (s) => s.active,
    );
  }

  /** Pushes modified after `after` (includes deletions), newest first. */
  async pushes(opts: { after?: number; limit?: number; pages?: number; activeOnly?: boolean } = {}) {
    const all: Push[] = [];
    let cursor: string | undefined;
    const pages = opts.pages ?? 1;
    for (let i = 0; i < pages; i++) {
      const q = new URLSearchParams();
      if (opts.after) q.set('modified_after', String(opts.after));
      if (opts.activeOnly) q.set('active', 'true');
      q.set('limit', String(opts.limit ?? 100));
      if (cursor) q.set('cursor', cursor);
      const page = await this.call<{ pushes: Push[]; cursor?: string }>(`/v2/pushes?${q}`);
      all.push(...page.pushes);
      cursor = page.cursor;
      if (!cursor) break;
    }
    return all;
  }

  /**
   * One page of the full history, newest first. Pages are small (~20) and
   * include deleted pushes; asking for active ones only leaves most pages
   * empty, so callers filter instead. No cursor back means the end.
   */
  pushesPage(cursor?: string) {
    const q = new URLSearchParams({ limit: '500' });
    if (cursor) q.set('cursor', cursor);
    return this.call<{ pushes: Push[]; cursor?: string }>(`/v2/pushes?${q}`);
  }

  createPush(push: Json) {
    return this.call<Push>('/v2/pushes', { body: push });
  }

  dismissPush(iden: string) {
    return this.call<Push>(`/v2/pushes/${iden}`, { body: { dismissed: true } });
  }

  deletePush(iden: string) {
    return this.call<Json>(`/v2/pushes/${iden}`, { method: 'DELETE' });
  }

  /** Sends a stream-only message, end-to-end encrypted when a key is set. */
  async ephemeral(push: Json) {
    const payload = this.e2eKey ? { encrypted: true, ciphertext: await encrypt(this.e2eKey, JSON.stringify(push)) } : push;
    return this.call<Json>('/v2/ephemerals', { body: { type: 'push', push: payload } });
  }

  uploadRequest(file_name: string, file_type: string) {
    return this.call<UploadTicket>('/v2/upload-request', { body: { file_name, file_type } });
  }

  /** Uploads a file and resolves with the fields a file push needs. */
  async upload(file: Blob, name: string, onProgress?: (fraction: number) => void) {
    const ticket = await this.uploadRequest(name, file.type || 'application/octet-stream');
    const form = new FormData();
    for (const [k, v] of Object.entries(ticket.data ?? {})) form.append(k, v);
    form.append('file', file, name);
    await new Promise<void>((resolve, reject) => {
      // XHR (when present) for progress events; the service worker falls back to fetch.
      if (typeof XMLHttpRequest === 'undefined') {
        // No progress to watch here, so the limit grows with the file instead.
        fetch(ticket.upload_url, { method: 'POST', body: form, signal: AbortSignal.timeout(uploadTimeoutMs(file.size)) }).then(
          (r) => (r.ok ? resolve() : reject(new ApiError(r.status, i18n.t('bg.uploadFailed')))),
          reject,
        );
        return;
      }
      // A slow upload that keeps moving is fine; one that stops sending (or
      // waits on the server's answer) for UPLOAD_STALL_MS is abandoned.
      const xhr = new XMLHttpRequest();
      let stalled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          xhr.abort();
        }, UPLOAD_STALL_MS);
      };
      xhr.open('POST', ticket.upload_url);
      xhr.upload.onprogress = (e) => {
        watch();
        if (e.lengthComputable) onProgress?.(e.loaded / e.total);
      };
      xhr.upload.onload = watch;
      xhr.onloadend = () => clearTimeout(timer);
      xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, i18n.t('bg.uploadFailed'))));
      xhr.onerror = () => reject(new Error(i18n.t('bg.uploadOffline')));
      xhr.onabort = () =>
        reject(stalled ? new DOMException(i18n.t('bg.uploadFailed'), 'TimeoutError') : new Error(i18n.t('bg.uploadFailed')));
      xhr.send(form);
      watch();
    });
    return { file_name: ticket.file_name, file_type: ticket.file_type, file_url: ticket.file_url };
  }

  private async permanent<T>(key: string): Promise<T> {
    let res: Json;
    try {
      res = await this.call<Json>(`/v2/permanents/${key}`);
    } catch (err) {
      // Pushbullet answers 404 for phones that stopped syncing texts.
      if (err instanceof ApiError && err.status === 404) {
        throw new ApiError(404, i18n.t('bg.smsOff'));
      }
      throw err;
    }
    if (res.encrypted) {
      if (!this.e2eKey) throw new Error(i18n.t('bg.encrypted'));
      return decryptJson<T>(this.e2eKey, res.ciphertext as string);
    }
    return res as T;
  }

  async smsThreads(deviceIden: string) {
    return (await this.permanent<{ threads?: SmsThread[] }>(`${deviceIden}_threads`)).threads ?? [];
  }

  /** The phone's contacts, when it syncs them (the same list Pushbullet's own apps use). */
  async phonebook(deviceIden: string) {
    return (await this.permanent<{ phonebook?: PhonebookEntry[] }>(`phonebook_${deviceIden}`)).phonebook ?? [];
  }

  async smsThread(deviceIden: string, threadId: string) {
    return (await this.permanent<{ thread?: SmsMessage[] }>(`${deviceIden}_thread_${threadId}`)).thread ?? [];
  }

  /** Sends a text from the phone; with `file` (an uploaded image) it goes as a picture message (MMS). */
  async sendText(deviceIden: string, addresses: string[], message: string, guid: string, file?: TextFile) {
    let data: Json = { target_device_iden: deviceIden, addresses, message, guid, ...(file && { file_type: file.type }) };
    if (this.e2eKey) {
      data = {
        target_device_iden: deviceIden,
        encrypted: true,
        ciphertext: await encrypt(this.e2eKey, JSON.stringify(data)),
      };
    }
    // The image's URL sits beside `data`, outside the encrypted part, as Pushbullet expects.
    return this.call<Json>('/v2/texts', { body: { data, ...(file && { file_url: file.url }) } });
  }
}
