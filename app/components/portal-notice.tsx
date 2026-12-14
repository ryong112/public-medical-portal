'use client';

import { useEffect, useRef, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { formatScheduleDateRange, type DashboardSchedule } from '@/lib/dashboard-schedules';
import { getDayDistance } from '@/lib/schedule-proximity';
import styles from './portal-notice.module.css';

interface Props<T extends DashboardSchedule> {
  notices: T[];
  today: string;
  titleFor: (notice: T) => string;
  onOpen: (notice: T) => void;
}

const ROTATE_INTERVAL = 6000;

function Countdown({ date, today }: { date: string; today: string }) {
  const days = getDayDistance(date, today);
  if (days === null) return null;
  const label = days < 0 ? '진행 중' : days === 0 ? 'D-Day' : `D-${days}`;
  return <span className={styles.countdown} data-imminent={days === 0 || days === 1}>{label}</span>;
}

export default function PortalNotice<T extends DashboardSchedule>({ notices, today, titleFor, onOpen }: Props<T>) {
  const [index, setIndex] = useState(0);
  const [moving, setMoving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const position = index % notices.length;
  const current = notices[position];
  const previous = moving && notices.length > 1 ? notices[(position + notices.length - 1) % notices.length] : null;

  useEffect(() => {
    if (notices.length < 2) return;
    const media = window.matchMedia('(min-width: 96rem) and (prefers-reduced-motion: no-preference)');
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (expanded || document.hidden || !media.matches) return;
      timer = window.setInterval(() => {
        // Escape can dismiss the list while focus remains on the trigger.
        if (trigger.current?.matches(':hover, :focus')) return;
        setIndex((i) => (i + 1) % notices.length);
        setMoving(true);
      }, ROTATE_INTERVAL);
    };
    const refresh = () => { setMoving(false); sync(); };
    sync();
    document.addEventListener('visibilitychange', refresh);
    media.addEventListener('change', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      media.removeEventListener('change', refresh);
    };
  }, [notices.length, expanded]);

  const line = (notice: T) => (
    <span className={styles.line}>
      <span className={styles.title}>{titleFor(notice)}</span>
      <Countdown date={notice.date} today={today} />
    </span>
  );

  const open = (notice: T) => {
    setExpanded(false);
    onOpen(notice);
  };

  return (
    <div className={styles.strip}
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={(event) => {
        if (!event.currentTarget.contains(document.activeElement)) setExpanded(false);
      }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return;
        event.stopPropagation();
        if (event.currentTarget.contains(document.activeElement)) trigger.current?.focus();
        setExpanded(false);
      }}>
      <button ref={trigger} type="button" className={styles.trigger} aria-expanded={expanded}
        onFocus={() => setExpanded(true)} onClick={() => open(current)}>
        <span className={styles.label}>
          <Megaphone size={17} strokeWidth={2.2} aria-hidden="true" />
          <span>공지사항</span>
          {notices.length > 1 && <span className={styles.position}>{position + 1}/{notices.length}</span>}
        </span>
        <span className={styles.viewport}>
          <span key={current.id} className={styles.track} data-moving={Boolean(previous)} onAnimationEnd={() => setMoving(false)}>
            {previous && <span aria-hidden="true" className={styles.previous}>{line(previous)}</span>}
            {line(current)}
          </span>
        </span>
      </button>
      {expanded && (
        <div className={styles.panel}>
          <p>진행 중인 모든 부서 공지 ({notices.length}건)</p>
          <div className={styles.list}>
            {notices.map((notice) => (
              <button key={notice.id} type="button" onClick={() => open(notice)}>
                <span>{titleFor(notice)}<small>{formatScheduleDateRange(notice)}</small></span>
                <Countdown date={notice.date} today={today} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
