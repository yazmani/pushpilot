import { describe, expect, it } from 'vitest';
import { isDormantMessage, uploadTimeoutMs } from '@/core/pushbullet/client';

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
