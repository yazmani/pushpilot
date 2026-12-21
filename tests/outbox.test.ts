import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/core/pushbullet/client';
import type { OutgoingPush } from '@/core/messaging/rpc';

const mem: {
  outbox: Array<{
    id: string;
    push: OutgoingPush;
    targets: string[];
    guids?: Record<string, string>;
    created: number;
    error?: string;
  }>;
} = {
  outbox: [],
};
const sendPushMock = vi.fn();

vi.mock('@/core/storage/store', () => ({
  get: vi.fn(async (key: 'outbox') => mem[key]),
  update: vi.fn(async (key: 'outbox', fn: (v: typeof mem.outbox) => typeof mem.outbox) => {
    mem[key] = fn(mem[key]);
  }),
}));

vi.mock('#i18n', () => ({
  i18n: { t: (key: string, subs: string[] = []) => [key, ...subs].join(' ') },
}));

vi.mock('@/background/services/send', () => ({
  sendPush: sendPushMock,
  describeTargets: async (targets: string[]) => targets.join(', '),
  partialError: (sent: number, total: number, err: unknown) =>
    new Error(`Sent ${sent} of ${total}: ${err instanceof Error ? err.message : String(err)}`),
}));

const { flushOutbox, isTransient, sendOrQueue, splitFailures } = await import('@/background/services/outbox');

const note: OutgoingPush = { type: 'note', body: 'hi' };

beforeEach(() => {
  mem.outbox = [];
  sendPushMock.mockReset();
});

describe('isTransient', () => {
  it('treats server errors and rate limits as transient', () => {
    expect(isTransient(new ApiError(500, 'boom'))).toBe(true);
    expect(isTransient(new ApiError(429, 'slow down'))).toBe(true);
  });

  it('treats client errors as permanent', () => {
    expect(isTransient(new ApiError(400, 'bad request'))).toBe(false);
    expect(isTransient(new ApiError(401, 'unauthorized'))).toBe(false);
  });

  it('treats fetch failures and timeouts as transient', () => {
    expect(isTransient(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransient(new DOMException('timed out', 'TimeoutError'))).toBe(true);
    expect(isTransient(new Error('nope'))).toBe(false);
  });
});

describe('splitFailures', () => {
  it('keeps only the transient targets for queueing', () => {
    const { transient, permanent } = splitFailures([
      { target: 'device:a', guid: 'g-a', error: new ApiError(503, 'down') },
      { target: 'device:b', guid: 'g-b', error: new ApiError(400, 'bad') },
      { target: 'all', guid: 'g-all', error: new TypeError('Failed to fetch') },
    ]);
    expect(transient.map((f) => f.target)).toEqual(['device:a', 'all']);
    expect(permanent.map((f) => f.target)).toEqual(['device:b']);
  });
});

describe('sendOrQueue', () => {
  it('returns queued: false when all targets succeed', async () => {
    sendPushMock.mockResolvedValue({ sent: ['device:a'], failed: [] });
    await expect(sendOrQueue(note, ['device:a'])).resolves.toEqual({ queued: false });
    expect(mem.outbox).toEqual([]);
  });

  it('queues only transient targets and leaves succeeded ones out', async () => {
    sendPushMock.mockResolvedValue({
      sent: ['device:a'],
      failed: [{ target: 'device:b', error: new ApiError(503, 'down') }],
    });
    await expect(sendOrQueue(note, ['device:a', 'device:b'])).resolves.toEqual({ queued: true });
    expect(mem.outbox).toHaveLength(1);
    expect(mem.outbox[0]!.targets).toEqual(['device:b']);
  });

  it('queues transient targets even when another target fails permanently', async () => {
    sendPushMock.mockResolvedValue({
      sent: ['device:a'],
      failed: [
        { target: 'device:b', error: new ApiError(503, 'down') },
        { target: 'device:c', error: new ApiError(400, 'bad') },
      ],
    });
    await expect(sendOrQueue(note, ['device:a', 'device:b', 'device:c'])).rejects.toThrow('Sent 1 of 3: bad');
    expect(mem.outbox).toHaveLength(1);
    expect(mem.outbox[0]!.targets).toEqual(['device:b']);
  });

  it('rethrows non-transient top-level errors without queueing', async () => {
    sendPushMock.mockRejectedValue(new Error('Sign in first'));
    await expect(sendOrQueue(note, ['device:a'])).rejects.toThrow('Sign in first');
    expect(mem.outbox).toEqual([]);
  });
});

describe('flushOutbox', () => {
  it('removes items when all targets succeed', async () => {
    mem.outbox = [{ id: '1', push: note, targets: ['device:a'], created: 1 }];
    sendPushMock.mockResolvedValue({ sent: ['device:a'], failed: [] });
    await flushOutbox();
    expect(mem.outbox).toEqual([]);
  });

  it('shrinks an item to only the still-transient targets and stops', async () => {
    mem.outbox = [
      { id: '1', push: note, targets: ['device:a', 'device:b'], created: 1 },
      { id: '2', push: note, targets: ['device:c'], created: 2 },
    ];
    sendPushMock.mockResolvedValueOnce({
      sent: ['device:a'],
      failed: [{ target: 'device:b', error: new ApiError(503, 'down') }],
    });
    await flushOutbox();
    expect(sendPushMock).toHaveBeenCalledTimes(1);
    expect(mem.outbox[0]!.targets).toEqual(['device:b']);
    expect(mem.outbox[0]!.error).toBeUndefined();
    expect(mem.outbox[1]!.id).toBe('2');
  });

  it('marks permanent failures with remaining targets and continues flushing', async () => {
    mem.outbox = [
      { id: '1', push: note, targets: ['device:a', 'device:b'], created: 1 },
      { id: '2', push: note, targets: ['device:c'], created: 2 },
    ];
    sendPushMock
      .mockResolvedValueOnce({
        sent: ['device:a'],
        failed: [{ target: 'device:b', error: new ApiError(400, 'invalid device') }],
      })
      .mockResolvedValueOnce({ sent: ['device:c'], failed: [] });
    await flushOutbox();
    expect(mem.outbox).toHaveLength(1);
    expect(mem.outbox[0]).toMatchObject({ id: '1', targets: ['device:b'], error: 'invalid device' });
  });

  it('keeps temporary failures queued and parks permanent ones in their own item', async () => {
    mem.outbox = [
      { id: '1', push: note, targets: ['device:a', 'device:b'], guids: { 'device:a': 'g-a', 'device:b': 'g-b' }, created: 1 },
    ];
    sendPushMock.mockResolvedValueOnce({
      sent: [],
      failed: [
        { target: 'device:a', guid: 'g-a', error: new ApiError(503, 'down') },
        { target: 'device:b', guid: 'g-b', error: new ApiError(400, 'invalid device') },
      ],
    });
    await flushOutbox();
    expect(mem.outbox).toHaveLength(2);
    expect(mem.outbox[0]).toEqual({ id: '1', push: note, targets: ['device:a'], guids: { 'device:a': 'g-a' }, created: 1 });
    expect(mem.outbox[1]).toMatchObject({ targets: ['device:b'], guids: { 'device:b': 'g-b' }, error: 'invalid device' });
    expect(mem.outbox[1]!.id).not.toBe('1');
  });

  it('retries with the guids from the first attempt', async () => {
    mem.outbox = [{ id: '1', push: note, targets: ['device:a'], guids: { 'device:a': 'g-a' }, created: 1 }];
    sendPushMock.mockResolvedValue({ sent: ['device:a'], failed: [] });
    await flushOutbox();
    expect(sendPushMock).toHaveBeenCalledWith(note, ['device:a'], { 'device:a': 'g-a' });
  });

  it('gives older items without guids stable ones before retrying', async () => {
    mem.outbox = [{ id: '1', push: note, targets: ['device:a'], created: 1 }];
    // Like the real sendPush, report failures with the guid each target was sent with.
    sendPushMock.mockImplementation(async (_push: OutgoingPush, targets: string[], guids: Record<string, string>) => ({
      sent: [],
      failed: targets.map((target) => ({ target, guid: guids[target], error: new TypeError('Failed to fetch') })),
    }));
    await flushOutbox();
    const first = mem.outbox[0]!.guids!['device:a'];
    expect(first).toEqual(expect.any(String));
    expect(sendPushMock).toHaveBeenLastCalledWith(note, ['device:a'], { 'device:a': first });
    await flushOutbox();
    expect(sendPushMock).toHaveBeenLastCalledWith(note, ['device:a'], { 'device:a': first });
  });
});

describe('sendOrQueue guids and messages', () => {
  it('queues temporary failures with the guids they were sent with', async () => {
    sendPushMock.mockResolvedValue({
      sent: [],
      failed: [{ target: 'device:a', guid: 'g-a', error: new DOMException('slow', 'TimeoutError') }],
    });
    await expect(sendOrQueue(note, ['device:a'])).resolves.toEqual({ queued: true });
    expect(mem.outbox[0]!.guids).toEqual({ 'device:a': 'g-a' });
  });

  it('says which targets will be retried when another one fails for good', async () => {
    sendPushMock.mockResolvedValue({
      sent: [],
      failed: [
        { target: 'device:a', guid: 'g-a', error: new ApiError(503, 'down') },
        { target: 'device:b', guid: 'g-b', error: new ApiError(400, 'bad') },
      ],
    });
    await expect(sendOrQueue(note, ['device:a', 'device:b'])).rejects.toThrow('bad bg.willRetry device:a');
    expect(mem.outbox[0]!.targets).toEqual(['device:a']);
  });

  it('does not mention retrying when nothing was queued', async () => {
    sendPushMock.mockResolvedValue({
      sent: [],
      failed: [{ target: 'device:b', guid: 'g-b', error: new ApiError(400, 'bad') }],
    });
    await expect(sendOrQueue(note, ['device:b'])).rejects.toThrow(/^bad$/);
  });
});
