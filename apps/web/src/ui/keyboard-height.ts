import { useEffect } from 'react';

/**
 * Keeps `--keyboard-height` at the height of the on-screen keyboard while something needs to sit
 * just above it. Browsers draw the keyboard over the page, so `bottom: 0` alone would be behind it.
 */
export function useKeyboardHeight(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      // Zooming in also shrinks the visible part, but that is not a keyboard.
      const hidden = viewport.scale > 1.01 ? 0 : window.innerHeight - viewport.height - viewport.offsetTop;
      root.style.setProperty('--keyboard-height', `${Math.max(0, Math.round(hidden))}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.style.removeProperty('--keyboard-height');
    };
  }, []);
}
