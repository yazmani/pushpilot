import { describe, expect, it } from 'vitest';
import { ApiError } from '@/core/pushbullet/client';
import { isTransient, splitFailures } from '@/background/services/outbox';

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
