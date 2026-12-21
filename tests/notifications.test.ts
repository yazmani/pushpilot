import { describe, expect, it, vi } from 'vitest';
import { readBytesWithLimit, toDataUrl } from '@/background/platform/notifications';

function streamResponse(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  let cancelled = false;
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(chunks[i++]!);
      else controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { res: new Response(body, { status: 200, headers }), wasCancelled: () => cancelled };
}

describe('readBytesWithLimit', () => {
  it('concatenates streamed chunks within the cap', async () => {
    const { res, wasCancelled } = streamResponse([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]);
    const out = await readBytesWithLimit(res, 5);
    expect([...out!]).toEqual([1, 2, 3, 4, 5]);
    expect(wasCancelled()).toBe(false);
  });

  it('cancels and returns undefined once the cap is exceeded', async () => {
    const { res, wasCancelled } = streamResponse([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])]);
    await expect(readBytesWithLimit(res, 4)).resolves.toBeUndefined();
    expect(wasCancelled()).toBe(true);
  });

  it('falls back to arrayBuffer when body is null', async () => {
    const res = {
      body: null,
      arrayBuffer: async () => new Uint8Array([7, 8]).buffer,
    } as unknown as Response;
    expect([...(await readBytesWithLimit(res, 4))!]).toEqual([7, 8]);
    const big = {
      body: null,
      arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5]).buffer,
    } as unknown as Response;
    await expect(readBytesWithLimit(big, 4)).resolves.toBeUndefined();
  });
});

describe('toDataUrl', () => {
  it('drops images exceeding maxBytes without caching', async () => {
    const { res } = streamResponse([new Uint8Array(10), new Uint8Array(10)], { 'content-type': 'image/png' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(res);
    try {
      await expect(toDataUrl('https://example.com/huge.png', 15)).resolves.toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
