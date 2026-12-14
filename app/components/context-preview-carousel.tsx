'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { canRotateWeekCarousel, getWeekCarouselIndices, normalizeWeekCarouselIndex } from '@/lib/week-carousel';
import styles from './context-preview-carousel.module.css';

const ROTATE_INTERVAL = 6000;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface ContextPreviewCarouselProps<T extends { id: number | string }> {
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

export default function ContextPreviewCarousel<T extends { id: number | string }>({ items, kind, paused = false, renderRow, empty }: ContextPreviewCarouselProps<T>) {
  const element = useRef<HTMLDivElement>(null);
  const columns = kind === 'absence' ? 2 : 1;
  const [rows, setRows] = useState(2);
  const capacity = rows * columns;
  const [visible, setVisible] = useState(false);
  const [slide, setSlide] = useState({ index: 0, signature: '', moving: false });
  const [pointerInside, setPointerInside] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const browserAllowsMotion = useSyncExternalStore(subscribeEnvironment, environmentAllowsMotion, serverAllowsMotion);
  const signature = JSON.stringify([capacity, ...items.map(item => item.id)]);
  const effectiveIndex = slide.signature === signature ? slide.index : 0;
  const indices = getWeekCarouselIndices(items.length, effectiveIndex, capacity);
  const canRotate = visible && browserAllowsMotion && !paused && !pointerInside && !keyboardFocused && canRotateWeekCarousel(items.length, capacity);
  const moving = browserAllowsMotion && slide.moving && slide.signature === signature;

  useEffect(() => {
    const target = element.current;
    if (!target) return;
    const measure = () => {
      const style = getComputedStyle(target);
      setRows(Number.parseInt(style.getPropertyValue('--context-preview-rows'), 10) || 2);
      const bounds = target.getBoundingClientRect();
      setVisible(bounds.width > 0 && bounds.height > 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    // A larger container can enable a second row while the first row keeps the same size.
    if (target.parentElement?.parentElement) observer.observe(target.parentElement.parentElement);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  useEffect(() => {
    if (!canRotate) return;
    const timer = window.setInterval(() => {
      setSlide(current => ({
        index: normalizeWeekCarouselIndex((current.signature === signature ? current.index : 0) + columns, items.length),
        signature, moving: true,
      }));
    }, ROTATE_INTERVAL);
    return () => window.clearInterval(timer);
  }, [canRotate, items.length, signature, columns]);

  useEffect(() => {
    if (!slide.moving) return;
    // Finish a running transition even if hover pauses the next interval.
    const settle = window.setTimeout(() => setSlide(current => ({ ...current, moving: false })), 600);
    return () => window.clearTimeout(settle);
  }, [slide]);

  useEffect(() => {
    // Removing a focused item does not always emit a React blur event. Do not
    // leave a refreshed list paused after the old button has been removed.
    const frame = requestAnimationFrame(() => {
      if (!element.current?.contains(document.activeElement)) setKeyboardFocused(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [signature]);

  return <div ref={element} className={`${styles.carousel} ${items.length ? '' : styles.empty}`}
    data-context-carousel={kind} data-context-carousel-viewport data-context-carousel-capacity={capacity} data-context-carousel-index={effectiveIndex}
    data-context-carousel-paused={String(!canRotate)} data-context-carousel-moving={moving} data-dashboard-upcoming-absences={kind === 'absence' ? true : undefined}
    aria-live="off"
    onPointerEnter={() => setPointerInside(true)}
    onPointerLeave={() => setPointerInside(false)}
    onPointerDownCapture={() => setKeyboardFocused(false)}
    onFocusCapture={(event) => { if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) setKeyboardFocused(true); }}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setKeyboardFocused(false); }}
    onKeyDownCapture={() => setKeyboardFocused(true)}>
    {indices.length ? <div className={styles.track}>
      {indices.map(i => <div key={items[i].id} className={styles.row} data-context-carousel-row={items[i].id}>{renderRow(items[i])}</div>)}
      {moving && <div className={styles.outgoing} inert aria-hidden="true">
        {getWeekCarouselIndices(items.length, effectiveIndex - columns, columns).map(i =>
          <div key={items[i].id} className={styles.row} data-context-carousel-row={items[i].id}>{renderRow(items[i])}</div>)}
      </div>}
    </div> : empty}
  </div>;
}
