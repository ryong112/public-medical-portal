'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { getScheduleCategory, scheduleCategoryStyles, type ScheduleCategory } from '@/lib/schedule-category';
import { type DashboardSchedule as Schedule, formatScheduleDateRange, formatScheduleTime, getAbsenceTypeLabel, getDashboardTodos, getScheduleEndDate, getSevenDayKeys, getTodoStatus, scheduleOccursOn, scheduleOverlaps, shiftDateKey, toLocalDateKey } from '@/lib/dashboard-schedules';
import { dailyTimeline, linkedDocuments, linkedTasks } from '@/lib/schedule-assist';
import { Paperclip, ArrowUpRight, BellRing, CalendarDays, CalendarCheck2, Check, ChevronLeft, ChevronRight, FolderOpen, MessageCircle, MonitorDown, MoreHorizontal, Plus, ListChecks, Palmtree, Printer, Siren, X } from 'lucide-react';
import AnchoredPreview, { useAnchoredPreview } from './anchored-preview';
import AbsenceMiniCalendar from './absence-mini-calendar';
import CampusPhoto from './campus-photo';
import ScheduleCountdown from './schedule-countdown';
import ContextPreviewCarousel from './context-preview-carousel';
import WeeklyDayTile from './weekly-day-tile';
import { collectAbsencePersonEntries, getAbsencePeople, groupUpcomingAbsences, type AbsenceMember, type UpcomingAbsenceGroup } from '@/lib/absence-calendar';
import { consumePreviewWheel, createPreviewWheelGesture, getPreviewPageWindow, normalizePreviewWheel } from '@/lib/preview-pagination';
import { getDayProximityLabel, getScheduleProximityLabel } from '@/lib/schedule-proximity';
import styles from './shared-dashboard.module.css';

type DashboardView = 'files' | 'calendar' | 'external_calendar' | 'dashboard';
type DetailKey = 'todo' | 'notice' | 'week' | 'absence' | 'today-absence' | `date:${string}` | `person:${string}`;
interface SharedDashboardProps {
  onInstall?: () => void;
  scopeControl: ReactNode;
  files?: { id: number; document_state?: string | null }[];
  onOpenFiles?: (ids: number[]) => void;
  currentMemberId?: string | null;
  personal?: boolean;
  onAddSchedule: (date: string) => void;
  schedules: Schedule[];
  teamSchedules?: Schedule[];
  members?: AbsenceMember[];
  holidaysByDate?: Record<string, string[]>;
  onChangeView: (view: DashboardView) => void;
  onOpenChat: () => void;
  onOpenSchedule: (schedule: Schedule) => void;
  onToggleScheduleComplete: (schedule: Schedule) => void;
  onOpenAbsenceBoard?: () => void;
  onPrintWeek?: () => void;
  onOpenCalendarDate?: (date: string) => void;
}
const categoryLegend: Array<{ value: ScheduleCategory; label: string }> = [
  { value: 'general', label: '일반' },
  { value: 'internal', label: '내부일정' }, { value: 'business_trip', label: '출장' },
  { value: 'meeting', label: '회의' }, { value: 'leave', label: '휴가' },
];
const sortSchedules = (a: Schedule, b: Schedule) => a.date.localeCompare(b.date)
  || (a.start_time ?? a.end_time ?? '99:99').localeCompare(b.start_time ?? b.end_time ?? '99:99') || a.id - b.id;
const cleanTitle = (title: string) => title.replace(/^(?:회의|출장|내부일정|휴가|연차|조퇴|외출)\s*[)）]\s*/u, '').trim();
const shortDate = (key: string) => `${Number(key.slice(5, 7))}.${Number(key.slice(8, 10))}`;
const absencePeople = (items: Schedule[], members: AbsenceMember[]) => collectAbsencePersonEntries(items, members).map((person) => person.label);
const weekdayDate = (date: string, compact = false) => `${compact ? Number(date.slice(8)) : shortDate(date)}(${new Intl.DateTimeFormat('ko-KR', { weekday: 'short' }).format(new Date(`${date}T12:00:00`))})`;
const absenceDates = (schedule: Schedule) => {
  const end = getScheduleEndDate(schedule);
  return schedule.date === end ? weekdayDate(schedule.date) : `${weekdayDate(schedule.date)}–${weekdayDate(end, schedule.date.slice(0, 7) === end.slice(0, 7))}`;
};

interface ListProps {
  items: Schedule[];
  label: string;
  listKey: 'today' | 'tomorrow' | 'detail';
  today: string;
  showDate?: boolean;
  showProximity?: boolean;
  proximityDate?: string;
  onOpen: (schedule: Schedule) => void;
  onComplete: (schedule: Schedule) => void;
  onAddEmptyDay?: () => void;
  navigation?: 'arrows' | 'dots';
  now?: Date;
  files?: SharedDashboardProps['files'];
  onOpenFiles?: SharedDashboardProps['onOpenFiles'];
}
function TaskAction({ schedule, onOpen, onComplete }: Pick<ListProps, 'onOpen' | 'onComplete'> & { schedule: Schedule }) {
  if (schedule.task_kind === 'handoff' && (schedule.handoff_items?.length ?? 0) > 1) {
    return <button type="button" aria-label={schedule.title + ' 체크리스트 열기'} className={styles.completeButton}
      data-checklist onClick={() => onOpen(schedule)}><ListChecks size={17} /></button>;
  }
  return <button type="button" aria-label={schedule.title + (schedule.is_completed ? ' 완료 취소' : ' 완료 처리')}
    aria-pressed={Boolean(schedule.is_completed)} className={`${styles.completeButton} ${schedule.is_completed ? styles.checked : ''}`}
    onClick={() => onComplete(schedule)}><Check size={17} /></button>;
}

function SchedulePages({ now, files, onOpenFiles, items, label, listKey, today, showDate = false, showProximity = false, proximityDate, onOpen, onComplete, onAddEmptyDay, navigation = 'arrows' }: ListProps) {
  const list = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(1);
  const [page, setPage] = useState<number | null>(null);
  const timeline = listKey === 'today' && now ? dailyTimeline(items, now) : null;
  const [dotLimit, setDotLimit] = useState(7);
  const wheelGesture = useRef(createPreviewWheelGesture());
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = (height: number) => {
      const css = getComputedStyle(element);
      const rowHeight = Number.parseFloat(css.getPropertyValue('--dashboard-row-height')) || 64;
      const navigationHeight = Number.parseFloat(css.getPropertyValue('--dashboard-nav-height')) || 32;
      const withoutNavigation = Math.max(1, Math.floor((height + 6.5) / (rowHeight + 6)));
      // Measure the fixed outer list allocation, not the viewport after navigation
      // renders. This keeps pagination stable when its controls appear/disappear.
      const usableHeight = height - (navigation === 'arrows' && items.length > withoutNavigation ? navigationHeight : 0);
      setPageSize(Math.max(1, Math.floor((usableHeight + 6.5) / (rowHeight + 6))));
      setDotLimit(Math.min(7, Math.max(3, Math.floor((height - 22) / 24))));
    };
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.height));
    let resizeFrame: number | null = null;
    const resized = () => {
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      // Media queries can change row density without changing the list's box.
      resizeFrame = requestAnimationFrame(() => { resizeFrame = null; measure(element.clientHeight); });
    };
    observer.observe(element);
    window.addEventListener('resize', resized);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resized);
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
    };
  }, [items.length, navigation]);
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const suggestedPage = Math.floor((timeline?.focus ?? 0) / pageSize);
  const visiblePage = Math.min(page ?? suggestedPage, pages - 1);
  const rows = items.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize);
  useEffect(() => {
    const element = list.current;
    if (!element || navigation !== 'dots' || pages < 2) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const result = consumePreviewWheel(wheelGesture.current, normalizePreviewWheel(event.deltaY, event.deltaMode, element.clientHeight), performance.now());
      wheelGesture.current = result.state;
      if (result.direction) setPage(Math.max(0, Math.min(pages - 1, visiblePage + result.direction)));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [navigation, pages, visiblePage]);
  const changePage = (next: number) => {
    wheelGesture.current = createPreviewWheelGesture();
    setPage(Math.max(0, Math.min(pages - 1, next)));
  };
  return <div ref={list} className={`${styles.pagedList} ${listKey !== 'detail' ? styles.dayPagedList : ''} ${navigation === 'dots' ? styles.dotPagedList : ''}`} style={{ '--dashboard-item-count': Math.max(1, items.length) } as CSSProperties}
    data-preview-wheel-pages={navigation === 'dots' ? '' : undefined} data-preview-page-current={navigation === 'dots' ? visiblePage + 1 : undefined} data-preview-page-total={navigation === 'dots' ? pages : undefined}
    tabIndex={navigation === 'dots' && pages > 1 ? 0 : undefined} role={navigation === 'dots' ? 'group' : undefined} aria-label={navigation === 'dots' ? `${label} 목록` : undefined}
    onKeyDown={navigation === 'dots' ? (event) => {
      const target = event.target as HTMLElement;
      if (event.altKey || event.ctrlKey || event.metaKey || (target !== event.currentTarget && !target.closest('[data-preview-page-index]'))) return;
      const destination = ['ArrowDown', 'ArrowRight', 'PageDown'].includes(event.key) ? visiblePage + 1 : ['ArrowUp', 'ArrowLeft', 'PageUp'].includes(event.key) ? visiblePage - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? pages - 1 : null;
      if (destination === null || pages < 2) return;
      event.preventDefault(); event.stopPropagation();
      list.current?.focus({ preventScroll: true });
      changePage(destination);
    } : undefined}>
    <div ref={viewport} data-dashboard-list={listKey} className={styles.listViewport}>
      {rows.length ? rows.map((schedule) => {
        const category = getScheduleCategory(schedule);
        const tone = scheduleCategoryStyles[category];
        const title = cleanTitle(schedule.title);
        const statusNow = timeline?.statuses.get(schedule.id);
        const linked = files && onOpenFiles && schedule.linked_file_ids?.length ? linkedDocuments(schedule.linked_file_ids, files) : [];
        const hasFinal = linked[0]?.document_state === 'final';
        const due = schedule.materials_due_date && !schedule.materials_done && !schedule.task_kind
          ? '자료 마감 ' + shortDate(schedule.materials_due_date) + (schedule.materials_due_time ? ' ' + schedule.materials_due_time.slice(0, 5) : '') : '';
        const start = schedule.start_time?.slice(0, 5);
        const end = schedule.end_time?.slice(0, 5);
        const time = formatScheduleTime({ start_time: start ?? null, end_time: end ?? null });
        const dayKind = category === 'leave' ? getAbsenceTypeLabel(schedule) : tone.label;
        const details = [category === 'leave' && listKey === 'detail' ? dayKind : '', showDate ? formatScheduleDateRange(schedule) : '', schedule.owner_name && `담당 ${schedule.owner_name}`, schedule.location].filter(Boolean).join(' · ');
        const status = getTodoStatus(schedule, today);
        const proximity = showProximity ? proximityDate ? getDayProximityLabel(proximityDate, today) : getScheduleProximityLabel(schedule, today) : '';
        return <div key={schedule.id} data-time-status={statusNow?.state} data-schedule-id={schedule.id} data-schedule-category={category} className={`${styles.scheduleRow} border-l-4 ${tone.accent} ${schedule.is_completed ? styles.completed : ''}`}>
          {schedule.is_todo && <TaskAction schedule={schedule} onOpen={onOpen} onComplete={onComplete} />}
          <button type="button" onClick={() => onOpen(schedule)} aria-label={[statusNow?.text, due, proximity, tone.label, schedule.title, time, details].filter(Boolean).join(' · ')} title={[statusNow?.text, due, proximity, schedule.title, time, details].filter(Boolean).join(' · ')} className={styles.scheduleButton}>
            {listKey !== 'detail' && <span className={styles.eventTime}>
              <i data-schedule-dot className={tone.dot} aria-hidden="true" />
              <strong>{start || end || '미정'}</strong>
              {end && <span>{start ? end : '까지'}</span>}
            </span>}
            <span className={styles.titleLine}>
              {proximity && <span className={styles.proximityBadge} data-schedule-proximity={proximity}>{proximity}</span>}
              {schedule.is_urgent && <span className={styles.urgent} aria-label="긴급"><Siren size={13} /><span>긴급</span></span>}
              {schedule.is_notice && <span className={styles.notice} aria-label="공지"><BellRing size={13} /></span>}
              {schedule.is_todo && status === '기한 지남' && <span className={styles.overdue}>지연</span>}
              <span className={styles.eventTitle}>{title}</span>
            </span>
            <span className={styles.metadata}><span className={tone.time}>{listKey === 'detail' ? time : dayKind}</span>
              {statusNow && <strong className={styles.timeNote}>{statusNow.text}</strong>}
              {(due || details) && <span className={styles.eventDetails}>{[due, details].filter(Boolean).join(' · ')}</span>}</span>
          </button>
          {linked.length > 0 && <button type="button" className={styles.fileShortcut} aria-label={title + ' 자료 ' + linked.length + '개 열기' + (hasFinal ? ' · 최종본 먼저' : '')}
            title={hasFinal ? '최종본부터 미리보기' : '연결 문서 미리보기'} onClick={() => onOpenFiles?.(linked.map(file => file.id))}>
            <Paperclip size={14} aria-hidden="true" /><span>{hasFinal && linked.length === 1 ? '최종본' : '자료'}</span>{linked.length > 1 && linked.length}
          </button>}
        </div>;
      }) : <div className={styles.empty}>
        {listKey !== 'detail' && <CalendarCheck2 size={18} aria-hidden="true" />}
        <span>{listKey === 'today' ? '오늘은 일정이 없습니다.' : listKey === 'tomorrow' ? '내일은 일정이 없습니다.' : '등록된 일정이 없습니다.'}</span>
        {onAddEmptyDay && <button type="button" aria-label={`${label} 추가`} onClick={onAddEmptyDay}><Plus size={15} aria-hidden="true" />일정 추가</button>}
      </div>}
    </div>
    {pages > 1 && navigation === 'dots' && <nav className={`${styles.dotPagination} ${pages > dotLimit ? styles.compressedDots : ''}`} data-preview-pagination data-preview-compressed={pages > dotLimit ? 'true' : undefined} aria-label={`${label} 페이지, 전체 ${pages}페이지`}>
      <span className={styles.srOnly} aria-live="polite">{visiblePage + 1} / {pages}페이지</span>
      {getPreviewPageWindow(visiblePage, pages, dotLimit).map((index) => <button type="button" key={index} data-preview-page-index={index} aria-label={`${label} ${index + 1}페이지 / ${pages}페이지`} aria-current={index === visiblePage ? 'page' : undefined} title={`${index + 1} / ${pages}페이지`} onClick={() => changePage(index)}><span data-page-dot aria-hidden="true" /></button>)}
      {pages > dotLimit && <span className={styles.dotTotal} aria-hidden="true" title={`${visiblePage + 1} / ${pages}페이지`}>{visiblePage + 1}/{pages}</span>}
    </nav>}
    {pages > 1 && navigation === 'arrows' && <nav className={styles.pagination} aria-label={`${label} 페이지`}>
      {timeline && page !== null && page !== suggestedPage && <button type="button" className={styles.backToNow} onClick={() => setPage(null)}>지금 일정</button>}
      <span className={styles.pageCount} aria-live="polite">{items.length ? `${visiblePage + 1} / ${pages}` : '0건'}</span>
      <button type="button" aria-label={`${label} 이전 페이지`} disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}><ChevronLeft size={17} /></button>
      <button type="button" aria-label={`${label} 다음 페이지`} disabled={visiblePage >= pages - 1} onClick={() => setPage(visiblePage + 1)}><ChevronRight size={17} /></button>
    </nav>}
  </div>;
}

interface SummaryDetailProps {
  title: string;
  items: Schedule[];
  today: string;
  onClose: () => void;
  onOpen: (schedule: Schedule) => void;
  onComplete: (schedule: Schedule) => void;
  onAbsenceBoard?: () => void;
  openerElement?: HTMLElement | null;
  showProximity?: boolean;
  proximityDate?: string;
}
function SummaryDetail({ title, items, today, onClose, onOpen, onComplete, onAbsenceBoard, openerElement, showProximity, proximityDate }: SummaryDetailProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(openerElement ?? null);
  const restoreFrame = useRef<number | null>(null);
  useEffect(() => {
    if (restoreFrame.current !== null) cancelAnimationFrame(restoreFrame.current);
    const element = dialog.current;
    if (!opener.current) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    return () => {
      element?.close();
      restoreFrame.current = requestAnimationFrame(() => {
        if (document.querySelector('dialog[open]')) return;
        const nextDialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
          .find((target) => target.getClientRects().length && !target.closest('[inert]'));
        if (nextDialog) {
          if (!nextDialog.contains(document.activeElement)) nextDialog.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]')?.focus();
        } else if (opener.current?.isConnected && !opener.current.closest('[inert]')) opener.current.focus();
      });
    };
  }, []);
  return <dialog ref={dialog} className={styles.detailDialog} aria-label={`${title} 상세`} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className={styles.dialogHeader}><h2>{title}<span>{items.length}건</span></h2><div className={styles.dialogActions}>{onAbsenceBoard && <button type="button" className={styles.boardButton} onClick={onAbsenceBoard}>휴가 현황</button>}<button type="button" aria-label="상세 닫기" onClick={onClose} autoFocus><X size={20} /></button></div></header>
    <SchedulePages items={items} label={title} listKey="detail" today={today} showDate showProximity={showProximity} proximityDate={proximityDate} onOpen={onOpen} onComplete={onComplete} />
  </dialog>;
}

function PreviewRows({ kind, items, today, paused, onOpen, onComplete }: { kind: 'notice' | 'todo'; items: Schedule[]; today: string; paused: boolean; onOpen: (schedule: Schedule) => void; onComplete: (schedule: Schedule) => void }) {
  return <ContextPreviewCarousel kind={kind} items={items} paused={paused} empty={<p className={styles.previewEmpty}>등록된 항목이 없습니다.</p>} renderRow={(schedule) => {
    const category = getScheduleCategory(schedule);
    const deadline = kind === 'todo';
    const date = deadline ? getScheduleEndDate(schedule) : schedule.date;
    const detail = category === 'leave' ? getAbsenceTypeLabel(schedule) : formatScheduleTime({
      start_time: schedule.start_time?.slice(0, 5) ?? null,
      end_time: schedule.end_time?.slice(0, 5) ?? null,
    });
    return <div key={schedule.id} className={styles.previewRow} data-schedule-category={category}>
      {schedule.is_todo && <TaskAction schedule={schedule} onOpen={onOpen} onComplete={onComplete} />}
      <button type="button" data-preview-schedule-id={schedule.id} className={styles.previewButton} title={schedule.title} onClick={() => onOpen(schedule)}>
        <span className={styles.previewTitle}>
          {schedule.is_urgent && <Siren size={13} className={styles.urgent} />}
          <span className={styles.previewName}>{cleanTitle(schedule.title)}</span>
          <ScheduleCountdown date={date} today={today} deadline={deadline} />
        </span>
        <span className={styles.previewMetadata}>
          {weekdayDate(date)}<span className={styles.noticeExtras}>
            {deadline && schedule.date !== date ? ' 마감' : ` · ${detail}`}
            {schedule.owner_name && ` · ${schedule.owner_name}`}
          </span>
        </span>
      </button>
    </div>;
  }} />;
}

function UpcomingAbsences({ groups, today, paused, onOpen, onGroup }: {
  groups: UpcomingAbsenceGroup<Schedule>[];
  today: string;
  paused: boolean;
  onOpen: (schedule: Schedule) => void;
  onGroup: (key: DetailKey) => void;
}) {
  const dayLabel = (item: Schedule) => `${scheduleOccursOn(item, today) ? '오늘 · ' : ''}${absenceDates(item)}`;
  return <ContextPreviewCarousel kind="absence" items={groups} paused={paused} empty={<p className={styles.previewEmpty}>예정된 휴가·조퇴·외출이 없습니다.</p>} renderRow={({ id, label, items }) => {
    const [schedule, second] = items;
    const type = getAbsenceTypeLabel(schedule);
    const time = schedule.start_time?.slice(0, 5);
    const pair = items.length === 2 && schedule.date !== second.date
      && items.every(item => item.date === getScheduleEndDate(item) && !item.start_time && !item.end_time && getAbsenceTypeLabel(item) === type);
    const description = [label, ...items.map(item => [getAbsenceTypeLabel(item), dayLabel(item), item.start_time?.slice(0, 5)].filter(Boolean).join(' · '))].join(' · ');
    return <div className={styles.previewRow} data-schedule-category="leave">
      <button type="button" data-preview-schedule-id={schedule.id} className={styles.previewButton}
        onClick={() => second ? onGroup(`person:${id}`) : onOpen(schedule)}
        title={description} aria-label={description} aria-haspopup={second ? 'dialog' : undefined}>
        <span className={styles.previewTitle}>
          <span className={styles.absenceName}>{label}</span>
          <span className={styles.absenceType} data-type={type}>{type}</span>
          {second && <span className={styles.absenceMore}>{items.length}건</span>}
          <ScheduleCountdown date={schedule.date} today={today} />
        </span>
        <span className={`${styles.previewMetadata} ${styles.absenceWhen}`}>
          <span className={styles.absenceDate}>{absenceDates(schedule)}{pair && <span className={styles.secondDate}> · {absenceDates(second)}</span>}</span>
          {time && <time>{time}</time>}
        </span>
      </button>
    </div>;
  }} />;
}

export default function SharedDashboard({ files, onOpenFiles, currentMemberId, personal, scopeControl, onInstall, onAddSchedule, schedules, teamSchedules = schedules, members = [], holidaysByDate = {}, onChangeView, onOpenChat, onOpenSchedule, onToggleScheduleComplete, onOpenAbsenceBoard, onPrintWeek, onOpenCalendarDate }: SharedDashboardProps) {
  const [detailKey, setDetailKey] = useState<DetailKey | null>(null);
  const [detailOpener, setDetailOpener] = useState<HTMLElement | null>(null);
  const [previewRowHeight, setPreviewRowHeight] = useState(64);
  const [now, setNow] = useState(() => new Date());
  const peek = useAnchoredPreview<DetailKey>();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const refresh = () => setNow(new Date());
    const visible = () => { if (!document.hidden) refresh(); };
    const timer = window.setInterval(visible, 60_000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  useEffect(() => {
    // The preview is portaled outside the dashboard's container queries. Its
    // row density follows viewport media queries, not the home card density.
    const observer = new ResizeObserver(() => setPreviewRowHeight(window.innerHeight <= 720 ? window.innerWidth <= 600 ? 48 : 56 : 64));
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false; };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && menu.current?.open) { menu.current.open = false; menu.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, []);
  const today = toLocalDateKey(now);
  const tomorrow = shiftDateKey(today, 1);
  const weekEnd = shiftDateKey(today, 6);
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = toLocalDateKey(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  const todayItems = schedules.filter((schedule) => scheduleOccursOn(schedule, today)).sort(sortSchedules);
  const tomorrowItems = schedules.filter((schedule) => scheduleOccursOn(schedule, tomorrow)).sort(sortSchedules);
  const todos = [...getDashboardTodos(schedules, today), ...linkedTasks(teamSchedules, today, currentMemberId, personal)]
    .sort((a, b) => Number(!!a.is_completed) - Number(!!b.is_completed) || getScheduleEndDate(a).localeCompare(getScheduleEndDate(b)) || (a.start_time ?? a.end_time ?? '99:99').localeCompare(b.start_time ?? b.end_time ?? '99:99'));
  const pendingTodos = todos.filter((schedule) => !schedule.is_completed);
  const overdue = pendingTodos.filter((schedule) => getScheduleEndDate(schedule) < today).length;
  const notices = teamSchedules.filter((schedule) => schedule.is_notice && getScheduleEndDate(schedule) >= today).sort((a, b) => Number(Boolean(b.is_urgent)) - Number(Boolean(a.is_urgent)) || sortSchedules(a, b));
  const week = schedules.filter((schedule) => scheduleOverlaps(schedule, today, weekEnd)).sort(sortSchedules);
  const absences = teamSchedules.filter((schedule) => getScheduleCategory(schedule) === 'leave' && scheduleOverlaps(schedule, monthStart, monthEnd)).sort(sortSchedules);
  const upcomingAbsences = teamSchedules.filter((schedule) => getScheduleCategory(schedule) === 'leave' && getScheduleEndDate(schedule) >= today).sort((a, b) => (a.date < today ? today : a.date).localeCompare(b.date < today ? today : b.date) || sortSchedules(a, b));
  const { groups, people, hasUnknown } = groupUpcomingAbsences(upcomingAbsences, members);
  const upcomingCountLabel = hasUnknown ? people ? `확인 ${people}명` : '인원 미확인' : `예정 ${people}명`;
  const todayAbsences = absencePeople(absences.filter((schedule) => scheduleOccursOn(schedule, today)), members);
  const todayAbsenceItems = absences.filter((schedule) => scheduleOccursOn(schedule, today));
  const cards = [
    { key: 'todo' as const, label: '할 일', count: pendingTodos.length, unit: '건', items: todos, note: overdue ? `지연 ${overdue}건` : `완료 ${todos.length - pendingTodos.length}건` },
    { key: 'notice' as const, label: '공지사항', count: notices.length, unit: '건', items: notices, note: notices.length ? '진행 중' : '진행 중인 공지 없음' },
    { key: 'week' as const, label: '주간 일정', count: week.length, unit: '건', items: week, note: `${shortDate(today)}–${shortDate(weekEnd)}` },
    { key: 'absence' as const, label: '이번 달 휴가', count: absencePeople(absences, members).length, unit: '명', items: absences, note: todayAbsences.length ? `오늘 ${todayAbsences.join(', ')}` : '오늘 없음' },
  ];
  const detailFor = (key: DetailKey | null) => {
    if (key?.startsWith('person:')) {
      const group = groups.find(person => person.id === key.slice(7));
      return group && { key, label: `${group.label} 휴가·조퇴·외출`, items: group.items };
    }
    const date = key?.startsWith('date:') ? key.slice(5) : null;
    return date ? { key, label: `${date === today ? '오늘 · ' : date === tomorrow ? '내일 · ' : ''}${weekdayDate(date)}${holidaysByDate[date]?.length ? ` · ${holidaysByDate[date].join(' · ')}` : ''} 일정`, items: schedules.filter((schedule) => scheduleOccursOn(schedule, date)).sort(sortSchedules) } : key === 'today-absence' ? { key, label: '오늘 휴가·조퇴·외출', items: todayAbsenceItems } : cards.find((card) => card.key === key);
  };
  const selected = detailFor(detailKey);
  const preview = detailFor(peek.active?.key ?? null);
  const previewActive = Boolean(peek.active) || Boolean(selected);
  const openSchedule = (schedule: Schedule) => { peek.close({ immediate: true }); setDetailKey(null); onOpenSchedule(schedule); };
  const openAll = (key: DetailKey) => {
    setDetailOpener(peek.active?.anchor ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null));
    peek.close({ immediate: true, suppressFocusReopen: true });
    setDetailKey(key);
  };
  const runMenu = (action: () => void) => { if (menu.current) menu.current.open = false; action(); };
  const openCalendar = (date: string) => onOpenCalendarDate ? onOpenCalendarDate(date) : onChangeView('calendar');

  return <div data-dashboard-root className={styles.dashboard}>
    <header className={styles.header}>
      <CampusPhoto />
      <div className={styles.heading}>
        <h2>공공의료지원과 일정</h2>
        <time dateTime={today}>{new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' }).format(now)}</time>
      </div>
      <section className={styles.summaries} aria-label="일정 요약">
        {cards.map((card) => {
          const preview = card.key === 'todo' ? pendingTodos[0] : card.key === 'notice' ? notices[0] : card.key === 'absence' ? todayAbsenceItems[0] ?? absences[0] : week[0];
          return <section key={card.key} data-dashboard-summary={card.key} className={styles.summaryCard}>
            <button type="button" className={styles.summaryMain} {...peek.getTriggerProps(card.key)} aria-label={`${card.label} ${card.count}${card.unit} 미리보기`}>
              <span className={styles.summaryLabel} title={card.note}>{card.label}</span>
              <span className={styles.summaryValue}><strong data-dashboard-count>{card.count}</strong><span>{card.unit}</span></span>
            </button>
            {preview ? <button type="button" className={styles.summaryPreview} data-preview-schedule-id={preview.id} onClick={() => openSchedule(preview)} title={card.key === 'absence' ? `${absenceDates(preview)} · ${getAbsencePeople(preview, members).join(', ')} · ${getAbsenceTypeLabel(preview)}` : preview.title}>{preview.is_urgent && <span className={styles.previewStatus}><Siren size={12} />긴급</span>}{card.key === 'todo' && getTodoStatus(preview, today) === '기한 지남' && <span className={styles.previewStatus}>지연</span>}<span className={styles.summaryPreviewTitle}>{card.key === 'absence' ? `${weekdayDate(preview.date)} ${getAbsencePeople(preview, members).join(', ')} · ${getAbsenceTypeLabel(preview)}` : cleanTitle(preview.title)}</span></button> : <span className={styles.summaryPreview}>{card.key === 'todo' ? `완료 ${todos.length - pendingTodos.length}건` : card.key === 'absence' ? '오늘 휴가 없음' : '등록 없음'}</span>}
          </section>;
        })}
      </section>
    </header>
    <div className={styles.toolbar}>
      <div className={styles.scope}>{scopeControl}</div>
      <div className={styles.headerActions}>
        {onInstall && <button type="button" className={styles.installAction} onClick={onInstall} title="공공의료지원과 문서함을 앱으로 설치"><MonitorDown size={17} />앱 설치</button>}
        <button type="button" className={styles.calendarAction} title="달력 보기" aria-label="달력 보기" onClick={() => openCalendar(today)}><CalendarDays size={17} /><span>달력 보기</span></button>
        <button type="button" className={styles.addAction} aria-label="오늘 일정 등록" title="오늘 일정 등록" onClick={() => onAddSchedule(today)}><Plus size={18} /><span>일정 등록</span></button>
        {onPrintWeek && <button type="button" className={styles.printAction} aria-label="주간 인쇄" title="주간 인쇄" onClick={onPrintWeek}><Printer size={18} /></button>}
        <details ref={menu} className={styles.tools}>
          <summary aria-label="대시보드 메뉴" title="더보기"><MoreHorizontal size={20} /></summary>
          <div className={styles.toolsMenu}>
            {onInstall && <button type="button" onClick={() => runMenu(onInstall)}><MonitorDown size={16} />앱 설치</button>}
            <button type="button" onClick={() => runMenu(() => onChangeView('files'))}><FolderOpen size={16} />문서함</button>
            <button type="button" onClick={() => runMenu(() => openCalendar(today))}><CalendarDays size={16} />달력 보기</button>
            {onPrintWeek && <button type="button" onClick={() => runMenu(onPrintWeek)}><Printer size={16} />주간 인쇄</button>}
            <button type="button" onClick={() => runMenu(onOpenChat)}><MessageCircle size={16} />공유방</button>
          </div>
        </details>
      </div>
    </div>
    <div className={styles.workspace}>
      <section className={styles.days} aria-label="오늘과 내일 일정">
      {[{ key: 'today' as const, label: '오늘 일정', date: today, items: todayItems }, { key: 'tomorrow' as const, label: '내일 일정', date: tomorrow, items: tomorrowItems }].map((day) => <section key={day.key} data-dashboard-day={day.key} className={styles.dayPanel}>
        <header className={styles.dayHeading}>
          <h3>{day.label}<span data-dashboard-count>{day.items.length}</span></h3>
          <time dateTime={day.date}>{weekdayDate(day.date)}</time>
          <button type="button" aria-label={`${day.label} 달력 보기`} title="달력 보기" onClick={() => openCalendar(day.date)}><ArrowUpRight size={16} /></button>
        </header>
        <SchedulePages key={day.date + ':' + personal} now={now} files={files} onOpenFiles={onOpenFiles} items={day.items} label={day.label} listKey={day.key} today={today} onOpen={openSchedule} onComplete={onToggleScheduleComplete} onAddEmptyDay={() => onAddSchedule(day.date)} />
      </section>)}
      </section>
      <aside className={styles.context} aria-label="확인할 내용">
        {[{ key: 'notice' as const, title: '공지사항', icon: <BellRing size={18} />, items: notices }, { key: 'todo' as const, title: '할 일', icon: <ListChecks size={18} />, items: pendingTodos }, { key: 'absence' as const, title: '휴가·조퇴·외출', icon: <Palmtree size={18} />, items: upcomingAbsences }].map((section) => <section key={section.key} className={styles.contextPanel} data-dashboard-context={section.key}>
          <header className={styles.contextHeading}><h3>{section.icon}{section.title}<span data-context-count title={section.key === 'absence' ? hasUnknown ? '일부 일정의 인원이 확인되지 않았습니다.' : '오늘 이후 진행 중이거나 예정된 일정의 인원 (중복 제외)' : undefined}>{section.key === 'absence' ? upcomingCountLabel : `${section.items.length}건`}</span></h3><button type="button" {...peek.getTriggerProps(section.key)} aria-label={`${section.title} 미리보기`}>{section.key === 'absence' ? '월간' : '전체'} <ArrowUpRight size={13} /></button></header>
          {section.key === 'absence' ? <UpcomingAbsences groups={groups} today={today} paused={previewActive} onOpen={openSchedule} onGroup={openAll} /> : <PreviewRows kind={section.key} items={section.items} today={today} paused={previewActive} onOpen={openSchedule} onComplete={onToggleScheduleComplete} />}
        </section>)}
      </aside>
    </div>
    <section className={styles.week} data-dashboard-week aria-label="주간 일정 날짜별 보기">
      <header className={styles.weekHeading}>
        <h3>주간 일정</h3>
        <span>{shortDate(today)}–{shortDate(weekEnd)}</span>
        <div className={styles.legend} data-dashboard-legend aria-label="일정 유형 색상 안내" role="list">
          {categoryLegend.map(({ value, label }) => <span key={value} data-dashboard-legend-category={value} className={styles.legendItem} role="listitem">
            <span data-legend-dot aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${scheduleCategoryStyles[value].dot}`} />{label}
          </span>)}
        </div>
        <div className={styles.weekControls}>
          <button type="button" onClick={() => openAll('week')}>전체 보기 <ArrowUpRight size={13} /></button>
        </div>
      </header>
      <div className={styles.weekGrid}>{getSevenDayKeys(today).map((date) => {
        const items = schedules.filter((schedule) => scheduleOccursOn(schedule, date)).sort(sortSchedules);
        return <WeeklyDayTile key={date} date={date} today={today} items={items} dayLabel={date === today ? '오늘' : date === tomorrow ? '내일' : undefined} holidayNames={holidaysByDate[date]} triggerProps={peek.getTriggerProps(`date:${date}`)} paused={previewActive} />;
      })}</div>
    </section>
    <AnchoredPreview controller={peek} title={preview?.label ?? ''} preferredHeight={peek.active?.key === 'absence' ? 480 : Math.min(620, Math.max(155, Math.max(1, preview?.items.length ?? 0) * (previewRowHeight + 6) + 98))}>
      {peek.active?.key === 'absence' ? <AbsenceMiniCalendar schedules={teamSchedules} members={members} referenceDate={today} onOpenSchedule={openSchedule} onOpenAbsenceBoard={onOpenAbsenceBoard ? () => { peek.close({ immediate: true }); onOpenAbsenceBoard(); } : undefined} /> : preview && <div className={styles.peekList}>
        <SchedulePages key={`peek:${preview.key}`} items={preview.items} label={preview.label} listKey="detail" today={today} showDate showProximity={peek.active?.key === 'week' || Boolean(peek.active?.key.startsWith('date:'))} proximityDate={peek.active?.key.startsWith('date:') ? peek.active.key.slice(5) : undefined} onOpen={openSchedule} onComplete={onToggleScheduleComplete} navigation="dots" />
        <button type="button" className={styles.peekAll} onClick={() => openAll(peek.active!.key)}>전체 목록 보기 <ArrowUpRight size={14} /></button>
      </div>}
    </AnchoredPreview>
    {selected && <SummaryDetail key={selected.key} title={selected.label} items={selected.items} today={today} onClose={() => setDetailKey(null)} onOpen={openSchedule} onComplete={onToggleScheduleComplete} openerElement={detailOpener} showProximity={detailKey === 'week' || Boolean(detailKey?.startsWith('date:'))} proximityDate={detailKey?.startsWith('date:') ? detailKey.slice(5) : undefined} onAbsenceBoard={selected.key === 'absence' && onOpenAbsenceBoard ? () => { setDetailKey(null); onOpenAbsenceBoard(); } : undefined} />}
  </div>;
}
