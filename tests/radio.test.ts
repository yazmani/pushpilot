import { describe, expect, it } from 'vitest';
import { radioNextIndex } from '@/ui/features/feed/radio';

describe('radioNextIndex', () => {
  it('moves forward and backward with wrap-around (LTR)', () => {
    expect(radioNextIndex(0, 4, 'ArrowRight', false)).toBe(1);
    expect(radioNextIndex(3, 4, 'ArrowRight', false)).toBe(0);
    expect(radioNextIndex(0, 4, 'ArrowLeft', false)).toBe(3);
    expect(radioNextIndex(1, 4, 'ArrowDown', false)).toBe(2);
    expect(radioNextIndex(1, 4, 'ArrowUp', false)).toBe(0);
  });

  it('flips only Left/Right in RTL, Up/Down stay', () => {
    expect(radioNextIndex(0, 4, 'ArrowLeft', true)).toBe(1);
    expect(radioNextIndex(0, 4, 'ArrowRight', true)).toBe(3);
    expect(radioNextIndex(1, 4, 'ArrowDown', true)).toBe(2);
    expect(radioNextIndex(1, 4, 'ArrowUp', true)).toBe(0);
  });

  it('jumps Home and End, ignores other keys and single-item groups', () => {
    expect(radioNextIndex(2, 4, 'Home', false)).toBe(0);
    expect(radioNextIndex(2, 4, 'End', false)).toBe(3);
    expect(radioNextIndex(2, 4, 'Tab', false)).toBeNull();
    expect(radioNextIndex(0, 1, 'ArrowRight', false)).toBeNull();
  });
});
