import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDormantMessage, Pushbullet, uploadTimeoutMs } from '@/core/pushbullet/client';
import { decryptJson, deriveKey } from '@/core/pushbullet/crypto';

describe('isDormantMessage', () => {
  it('matches Pushbullet’s idle-account rejection', () => {
    expect(isDormantMessage('Account has not been used for over a month.')).toBe(true);
  });

  it('does not match other 401s', () => {
    expect(isDormantMessage('Invalid access token')).toBe(false);
    expect(isDormantMessage('')).toBe(false);
  });
});

describe('uploadTimeoutMs', () => {
  it('allows a minute for small files', () => {
    expect(uploadTimeoutMs(0)).toBe(60_000);
  });

  it('gives a 25 MB file enough time on a ~400 kbps link', () => {
    // 25 MB at 50 KB/s takes 500 s.
    expect(uploadTimeoutMs(25_000_000)).toBeGreaterThanOrEqual(500_000);
  });
});

describe('sendText', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Sends one text and returns the JSON body that went to /v2/texts. */
  const sent = async (e2eKey: string | null, file?: { url: string; type: string }) => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await new Pushbullet('token', e2eKey).sendText('phone', ['+15551234'], 'hi', 'g1', file);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/\/v2\/texts$/);
    return JSON.parse(init.body as string) as Record<string, any>;
  };
  const photo = { url: 'https://dl.pushbulletusercontent.com/x/photo.jpg', type: 'image/jpeg' };

  it('sends a plain text without any file fields', async () => {
    const body = await sent(null);
    expect(body).toEqual({ data: { target_device_iden: 'phone', addresses: ['+15551234'], message: 'hi', guid: 'g1' } });
  });

  it('puts the image URL beside data and its type inside, as the API documents', async () => {
    const body = await sent(null, photo);
    expect(body.file_url).toBe(photo.url);
    expect(body.data.file_type).toBe('image/jpeg');
    expect(body.data.file_url).toBeUndefined();
  });

  it('with encryption, keeps the image URL readable and the type in the ciphertext', async () => {
    const key = await deriveKey('password', 'user');
    const body = await sent(key, photo);
    expect(body.file_url).toBe(photo.url);
    expect(body.data.encrypted).toBe(true);
    const inner = await decryptJson<Record<string, unknown>>(key, body.data.ciphertext);
    expect(inner).toMatchObject({ message: 'hi', file_type: 'image/jpeg' });
  });
});
