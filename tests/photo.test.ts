import { describe, expect, it, vi } from 'vitest';

vi.mock('@/core/storage/store', () => ({ getMany: vi.fn() }));

const { fitWithin, MMS_MAX_BYTES, shrinkForText } = await import('@/ui/features/sms/photo');

describe('fitWithin', () => {
  it('scales the longer side down to the limit, keeping the shape', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(1080, 2400, 1600)).toEqual({ width: 720, height: 1600 });
  });

  it('never enlarges a small image', () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });

  it('keeps a very thin image at least one pixel wide', () => {
    expect(fitWithin(10_000, 2, 1600)).toEqual({ width: 1600, height: 1 });
  });
});

describe('shrinkForText', () => {
  it('sends a photo that already fits as it is', async () => {
    const small = new File([new Uint8Array(MMS_MAX_BYTES)], 'cat.png', { type: 'image/png' });
    expect(await shrinkForText(small)).toBe(small);
  });
});
