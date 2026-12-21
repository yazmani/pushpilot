import { browser } from 'wxt/browser';
import * as store from '@/core/storage/store';
import type { PhonebookEntry, SmsMessage, SmsNotice, TextFile } from '@/core/pushbullet/types';
import { extractCode, uid } from '@/core/utils/format';
import { copyText } from '@/background/platform/offscreen';
import { isSnoozed, onNotification, show, toDataUrl } from '@/background/platform/notifications';
import { openApp } from '@/background/platform/windows';
import { due, guard, invalidate, requireClient } from '@/background/session';
import { i18n } from '#i18n';

export interface SmsChangedPush {
  type: 'sms_changed';
  source_device_iden: string;
  notifications?: SmsNotice[];
}

// Each fetch asks the phone over Pushbullet, so a very recent answer is reused,
// but never for long: the views show what's cached at once and refetch when
// it's older than a few seconds. A new text (sms_changed) or sending one
// invalidates the cache outright, and Refresh always fetches.
const THREADS_MAX_AGE = 30_000;

export async function fetchThreads(device: string, force = false) {
  const cached = (await store.get('smsThreads'))[device];
  if (!force && cached && !(await due(`sms:${device}`, THREADS_MAX_AGE))) return cached;
  const pb = await requireClient();
  const threads = await guard(() => pb.smsThreads(device));
  await store.update('smsThreads', (all) => ({ ...all, [device]: threads }));
  return threads;
}

/**
 * Messages in one conversation. `maxAgeMs` is how old a cached copy may be:
 * the conversation view asks for any copy first (-1) to show something at
 * once, then for a fresh one.
 */
export async function fetchThread(device: string, thread: string, maxAgeMs = 15_000) {
  const key = `smsThread:${device}:${thread}`;
  const cached = (await browser.storage.session.get(key))[key] as { at: number; list: SmsMessage[] } | undefined;
  if (cached && (maxAgeMs < 0 || Date.now() - cached.at < maxAgeMs)) return cached.list;
  const pb = await requireClient();
  const list = await guard(() => pb.smsThread(device, thread));
  await browser.storage.session.set({ [key]: { at: Date.now(), list } });
  return list;
}

// Contacts change rarely, and they're personal: kept in session storage (memory,
// gone when the browser closes), never written to disk.
const PHONEBOOK_MAX_AGE = 6 * 3_600_000;

/** The phone's contacts, for suggestions in the To field. Empty if the phone doesn't share them. */
export async function fetchPhonebook(device: string): Promise<PhonebookEntry[]> {
  const key = `smsPhonebook:${device}`;
  const cached = (await browser.storage.session.get(key))[key] as { at: number; list: PhonebookEntry[] } | undefined;
  if (cached && Date.now() - cached.at < PHONEBOOK_MAX_AGE) return cached.list;
  const pb = await requireClient();
  const list = await guard(() => pb.phonebook(device));
  await browser.storage.session.set({ [key]: { at: Date.now(), list } });
  return list;
}

/** Forgets cached conversations of a phone: the given threads, or all of them. */
async function dropThreads(device: string, threads: string[] | null) {
  const prefix = `smsThread:${device}:`;
  const keys = threads
    ? threads.map((t) => prefix + t)
    : Object.keys(await browser.storage.session.get(null)).filter((k) => k.startsWith(prefix));
  await browser.storage.session.remove(keys);
}

export async function sendSms(device: string, addresses: string[], message: string, file?: TextFile) {
  const pb = await requireClient();
  await guard(() => pb.sendText(device, addresses, message, uid(), file));
  await invalidate(`sms:${device}`);
  // The sent text shows up in its conversation once the phone has sent it.
  await dropThreads(device, null);
}

export async function handleSmsChanged(push: SmsChangedPush) {
  const device = push.source_device_iden;
  // Pushbullet says which threads have new texts; for a sent text it lists none,
  // so then every cached conversation of that phone is dropped.
  const changed = push.notifications?.length ? push.notifications.map((n) => n.thread_id) : null;
  await dropThreads(device, changed);
  void fetchThreads(device, true).catch(() => undefined);
  const notices = push.notifications ?? [];
  if (!notices.length) return;

  const settings = await store.get('settings');
  // Codes in texts are copied like codes in phone notifications.
  const code = notices.map((n) => extractCode(n.body, { strict: true })).find(Boolean);
  if (code && settings.autoCopyCodes) await copyText(code);
  await store.update('smsNotices', (all) => [...notices, ...all].slice(0, 50));
  if (settings.badge && settings.badgeSms) await store.update('unread', (u) => ({ ...u, sms: u.sms + notices.length }));
  if (!settings.notifySms || (await isSnoozed())) return;

  for (const n of notices) {
    const c = extractCode(n.body, { strict: true });
    await show(`sms:${device}|${n.thread_id}`, {
      title: n.title,
      message: n.body,
      context: i18n.t('sms.placeholder'),
      icon: await toDataUrl(n.image_url),
      buttons: c
        ? [settings.autoCopyCodes ? i18n.t('phone.copiedCode', [c]) : i18n.t('bg.copyCode', [c]), i18n.t('phone.reply')]
        : [i18n.t('phone.reply')],
    });
  }
}

export function registerSmsNotifications() {
  const open = (rest: string) => {
    const [device, thread] = rest.split('|');
    return openApp({ view: 'sms', device, thread });
  };
  onNotification('sms', {
    click: open,
    async button(rest, index) {
      const [, thread] = rest.split('|');
      const latest = (await store.get('smsNotices')).find((n) => n.thread_id === thread);
      const code = extractCode(latest?.body, { strict: true });
      if (code && index === 0) await copyText(code);
      else await open(rest);
    },
  });
}
