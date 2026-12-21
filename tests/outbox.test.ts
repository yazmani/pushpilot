import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/core/pushbullet/client';
import type { OutgoingPush } from '@/core/messaging/rpc';

const mem: { outbox: Array<{ id: string; push: OutgoingPush; targets: string[]; created: number; error?: string }> } = {
  outbox: [],
};
const sendPushMock = vi.fn();

vi.mock('@/core/storage/store', () => ({
  get: vi.fn(async (key: 'outbox') => mem[key]),
  update: vi.fn(async (key: 'outbox', fn: (v: typeof mem.outbox) => typeof mem.outbox) => {
    mem[key] = fn(mem[key]);
  }),
}));

vi.mock('@/background/services/send', () => ({
  sendPush: sendPushMock,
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
      { target: 'device:a', error: new ApiError(503, 'down') },
      { target: 'device:b', error: new ApiError(400, 'bad') },
      { target: 'all', error: new TypeError('Failed to fetch') },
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
});
