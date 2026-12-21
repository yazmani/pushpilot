/**
 * Next radio index for an arrow/Home/End key in a radiogroup, or null when
 * the key doesn't move. Arrow keys follow visual order: in RTL layouts
 * ArrowLeft is the "next" direction. Matches the ARIA radiogroup pattern.
 */
export function radioNextIndex(current: number, count: number, key: string, rtl: boolean): number | null {
  if (count <= 1) return null;
  // Right/Down move forward, Left/Up move back; only Left/Right flip in RTL.
  const forward = rtl ? key === 'ArrowLeft' || key === 'ArrowDown' : key === 'ArrowRight' || key === 'ArrowDown';
  const backward = rtl ? key === 'ArrowRight' || key === 'ArrowUp' : key === 'ArrowLeft' || key === 'ArrowUp';
  if (forward) return (current + 1) % count;
  if (backward) return (current - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Handles a keydown inside a radiogroup: moves focus and selects the target. */
export function onRadioKeyDown(
  e: React.KeyboardEvent<HTMLElement>,
  index: number,
  count: number,
  select: (next: number) => void,
) {
  const next = radioNextIndex(index, count, e.key, document.documentElement.dir === 'rtl');
  if (next === null) return;
  e.preventDefault();
  select(next);
  e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]').item(next)?.focus();
}
