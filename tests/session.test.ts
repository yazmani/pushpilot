import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/core/pushbullet/client';

const setMock = vi.fn(async () => undefined);
vi.mock('#i18n', () => ({ i18n: { t: (key: string) => key } }));

vi.mock('@/core/storage/store', () => ({
  get: vi.fn(),
  getMany: vi.fn(),
  set: setMock,
}));

const { guard, setExpiredHandler } = await import('@/background/session');

beforeEach(() => {
  setMock.mockClear();
});

describe('guard', () => {
  it('keeps the user signed in on dormant-account 401s', async () => {
    const onExpired = vi.fn(async () => undefined);
    setExpiredHandler(onExpired);
    await expect(
      guard(async () => {
        throw new ApiError(401, 'Account has not been used for over a month.', undefined, true);
      }),
    ).rejects.toThrow('Account has not been used for over a month.');
    expect(onExpired).not.toHaveBeenCalled();
    expect(setMock).toHaveBeenCalledWith({ lastError: 'Account has not been used for over a month.' });
  });

  it('signs the user out on ordinary 401s', async () => {
    const onExpired = vi.fn(async () => undefined);
    setExpiredHandler(onExpired);
    await expect(
      guard(async () => {
        throw new ApiError(401, 'Invalid access token');
      }),
    ).rejects.toThrow('Invalid access token');
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(setMock).toHaveBeenCalledWith({ lastError: 'bg.tokenRejected' });
  });
});
