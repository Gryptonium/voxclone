'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/components/ui';

/**
 * Scroll-reveal wrapper: fades + slides children in the first time they
 * enter the viewport.
 *
 * Correctness guarantees:
 * - SSR / first paint / no JS: content renders fully visible. The hidden
 *   state is only applied after the IntersectionObserver confirms an element
 *   is genuinely below the fold, so above-fold content never flashes.
 * - prefers-reduced-motion: content stays visible, no transform at all.
 * - IntersectionObserver missing: content stays visible.
 * - The observer is disconnected after the first reveal.
 */
export function Reveal({
  children,
  className,
  delay = 0,
}: {
  children: ReactNode;
  className?: string;
  /** Stagger delay in ms for multi-item grids. */
  delay?: number;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [revealed, setRevealed] = useState(true);
  const hasArmed = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced || typeof IntersectionObserver === 'undefined') return;

    // threshold 0 (any pixel in the shrunk viewport counts as visible) so a
    // section peeking over the fold at load is never hidden — only elements
    // fully below the fold arm the hidden state for the scroll-in reveal.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setRevealed(true);
            observer.disconnect();
            break;
          }
          if (!hasArmed.current) {
            hasArmed.current = true;
            setRevealed(false);
          }
        }
      },
      { threshold: 0, rootMargin: '0px 0px -8% 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={cn(
        'reveal',
        revealed ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0',
        className
      )}
      style={delay ? { transitionDelay: `${delay}ms` } : undefined}
    >
      {children}
    </div>
  );
}
