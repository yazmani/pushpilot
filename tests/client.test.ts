import { describe, expect, it } from 'vitest';
import { isDormantMessage } from '@/core/pushbullet/client';

describe('isDormantMessage', () => {
  it('matches Pushbullet’s idle-account rejection', () => {
    expect(isDormantMessage('Account has not been used for over a month.')).toBe(true);
  });

  it('does not match other 401s', () => {
    expect(isDormantMessage('Invalid access token')).toBe(false);
    expect(isDormantMessage('')).toBe(false);
  });
});
