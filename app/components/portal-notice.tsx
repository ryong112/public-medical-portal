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

function Countdown({ date, today }: { date: string; today: string }) {
  const days = getDayDistance(date, today);
  if (days === null) return null;
  const label = days < 0 ? '진행 중' : days === 0 ? 'D-Day' : `D-${days}`;
  return <span className={styles.countdown} data-imminent={days === 0 || days === 1}>{label}</span>;
}

export default function PortalNotice<T extends DashboardSchedule>({ notices, today, titleFor, onOpen }: Props<T>) {
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = notices[index % notices.length];

  useEffect(() => {
    if (notices.length < 2 || expanded) return;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % notices.length), 4000);
    return () => window.clearInterval(timer);
  }, [notices.length, expanded]);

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
        </span>
        <span className={styles.title}>{titleFor(current)}</span>
        <Countdown date={current.date} today={today} />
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
