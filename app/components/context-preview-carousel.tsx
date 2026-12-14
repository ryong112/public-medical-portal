'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { canRotateWeekCarousel, getWeekCarouselIndices, nextWeekCarouselIndex, normalizeWeekCarouselIndex } from '@/lib/week-carousel';
import styles from './context-preview-carousel.module.css';

const ROTATE_INTERVAL = 4800;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface ContextPreviewCarouselProps<T extends { id: number }> {
  items: T[];
  kind: 'notice' | 'todo' | 'absence';
  paused?: boolean;
  renderRow: (item: T) => ReactNode;
  empty: ReactNode;
}

const subscribeEnvironment = (notify: () => void) => {
  const preference = window.matchMedia(REDUCED_MOTION_QUERY);
  const dialogs = new MutationObserver(notify);
  document.addEventListener('visibilitychange', notify);
  preference.addEventListener('change', notify);
  dialogs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'aria-modal', 'hidden', 'inert'] });
  return () => {
    document.removeEventListener('visibilitychange', notify);
    preference.removeEventListener('change', notify);
    dialogs.disconnect();
  };
};
const environmentAllowsMotion = () => document.visibilityState === 'visible'
  && !window.matchMedia(REDUCED_MOTION_QUERY).matches
  && !Array.from(document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"][aria-modal="true"]')).some((dialog) => dialog.getClientRects().length > 0);
const serverAllowsMotion = () => false;

/** Compact previews keep only the visible, interactive rows in the DOM. */
export default function ContextPreviewCarousel<T extends { id: number }>({ items, kind, paused = false, renderRow, empty }: ContextPreviewCarouselProps<T>) {
  const element = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(2);
  const [visible, setVisible] = useState(false);
  const [index, setIndex] = useState(0);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const browserAllowsMotion = useSyncExternalStore(subscribeEnvironment, environmentAllowsMotion, serverAllowsMotion);
  const effectiveIndex = canRotateWeekCarousel(items.length, capacity) ? normalizeWeekCarouselIndex(index, items.length) : 0;
  const indices = getWeekCarouselIndices(items.length, effectiveIndex, capacity);
  const pointerInside = hoveredId !== null && indices.some((itemIndex) => items[itemIndex].id === hoveredId);
  const canRotate = visible && browserAllowsMotion && !paused && !pointerInside && !keyboardFocused && canRotateWeekCarousel(items.length, capacity);
  const signature = items.map((item) => item.id).join(':');

  useEffect(() => {
    const target = element.current;
    if (!target) return;
    const measure = () => {
      const value = Number.parseInt(getComputedStyle(target).getPropertyValue('--context-preview-capacity'), 10);
      setCapacity(Number.isFinite(value) ? Math.max(1, value) : 2);
      const bounds = target.getBoundingClientRect();
      setVisible(bounds.width > 0 && bounds.height > 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  useEffect(() => {
    if (!canRotate) return;
    const timer = window.setInterval(() => setIndex((current) => nextWeekCarouselIndex(current, items.length)), ROTATE_INTERVAL);
    return () => window.clearInterval(timer);
  }, [canRotate, items.length, signature, capacity]);

  useEffect(() => {
    // Removing a focused item does not always emit a React blur event. Do not
    // leave a refreshed list paused after the old button has been removed.
    const frame = requestAnimationFrame(() => {
      if (!element.current?.contains(document.activeElement)) setKeyboardFocused(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [signature]);

  return <div ref={element} className={`${styles.carousel} ${items.length ? '' : styles.empty}`}
    style={{ '--context-carousel-visible-count': Math.max(1, indices.length) } as CSSProperties}
    data-context-carousel={kind} data-context-carousel-viewport data-context-carousel-capacity={capacity} data-context-carousel-index={effectiveIndex}
    data-context-carousel-paused={String(!canRotate)} data-dashboard-upcoming-absences={kind === 'absence' ? true : undefined}
    aria-live="off"
    onPointerDownCapture={() => setKeyboardFocused(false)}
    onFocusCapture={(event) => { if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) setKeyboardFocused(true); }}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setKeyboardFocused(false); }}
    onKeyDownCapture={() => setKeyboardFocused(true)}>
    {indices.length ? indices.map((itemIndex) => {
      const item = items[itemIndex];
      return <div key={item.id} className={styles.row} data-context-carousel-row={item.id}
        onPointerEnter={() => setHoveredId(item.id)}
        onPointerLeave={() => setHoveredId((current) => current === item.id ? null : current)}>{renderRow(item)}</div>;
    }) : empty}
  </div>;
}
