import type { DragEvent, ReactNode } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock, Plus, Printer, ScanLine, Siren } from 'lucide-react';
import { compareCalendarDaySchedules, getScheduleCategory, scheduleCategoryOrder, scheduleCategoryStyles } from '@/lib/schedule-category';
import type { NewScheduleInput } from './schedule-form-modal';
import { formatScheduleDateRange, formatScheduleTime, getScheduleEndDate, scheduleOccursOn } from '@/lib/dashboard-schedules';
import styles from './monthly-calendar.module.css';

type Entry = NewScheduleInput & { id: number };

interface CalendarProps<T extends Entry> {
  month: Date;
  today: string;
  selectedDate: string;
  holidays: Record<string, string[]>;
  schedules: T[];
  unreadIds: ReadonlySet<number>;
  scope: ReactNode;
  news: ReactNode;
  titleFor: (schedule: T) => string;
  typeFor: (schedule: T) => string;
  onMove: (offset: number) => void;
  onToday: () => void;
  onSelect: (date: string) => void;
  onAdd: (date: string) => void;
  onDetail: (schedule: T) => void;
  onPrint: () => void;
  onImport: () => void;
  onDragStart: (event: DragEvent, id: number) => void;
  onDragEnd: () => void;
  onDrop: (date: string) => void;
}

const formatCalendarScheduleTime = (schedule: Entry, dateStr: string) => {
  const endDate = getScheduleEndDate(schedule);
  if (endDate === schedule.date) return formatScheduleTime(schedule);
  if (dateStr === schedule.date) return schedule.start_time ? `${schedule.start_time}부터` : '일정 시작';
  if (dateStr === endDate) return schedule.end_time ? `${schedule.end_time}까지` : '일정 종료';
  return '기간 일정';
};

const fullDate = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'full' });

const categoryKey = scheduleCategoryOrder.map((category) => (
  <span key={category} title={category === 'internal' ? '부서 내부 협의회·간담회·업무협약식 등' : undefined}>
    <i aria-hidden="true" className={scheduleCategoryStyles[category].dot} />{scheduleCategoryStyles[category].label}
  </span>
));

export default function MonthlyCalendar<T extends Entry>({
  month, today, selectedDate, holidays, schedules, unreadIds, scope, news, titleFor, typeFor,
  onMove, onToday, onSelect, onAdd, onDetail, onPrint, onImport, onDragStart, onDragEnd, onDrop,
}: CalendarProps<T>) {
  const year = month.getFullYear();
  const monthNumber = month.getMonth() + 1;
  const first = new Date(year, monthNumber - 1, 1).getDay();
  const days = new Date(year, monthNumber, 0).getDate();
  const weeks = Math.ceil((first + days) / 7);
  const entriesFor = (date: string) => schedules
    .filter((entry) => scheduleOccursOn(entry, date))
    .sort(compareCalendarDaySchedules);
  const selected = entriesFor(selectedDate);

  return (
    <section className={styles.calendar} aria-label="일정 공유 달력">
      <div className={styles.toolbar}>
        <div className={styles.navigation}>
          <h3>{year}년 {monthNumber}월</h3>
          <button type="button" onClick={() => onMove(-1)} aria-label="이전 달"><ChevronLeft size={18} /></button>
          <button type="button" onClick={() => onMove(1)} aria-label="다음 달"><ChevronRight size={18} /></button>
          <button type="button" className={styles.todayButton} onClick={onToday}>오늘</button>
        </div>
        {scope}
        {news}
        <div className={styles.key}>
          <div aria-label="일정 분류 색상" className={styles.legend}>{categoryKey}</div>
          <button type="button" className={styles.legendButton} popoverTarget="calendar-key">
            유형 안내 <ChevronDown size={14} />
          </button>
          <div id="calendar-key" popover="auto" className={styles.legendPopup}>{categoryKey}</div>
        </div>
        <div className={styles.actions}>
          <button type="button" onClick={onPrint} aria-label="주간 출력" title="주간 출력"><Printer size={16} /><span>주간 출력</span></button>
          <button type="button" onClick={onImport}>
            <ScanLine size={18} /><span className="hidden sm:inline">화이트보드 가져오기</span><span className="sm:hidden">사진 분석</span>
          </button>
        </div>
      </div>

      <div className={styles.layout}>
        <div className={styles.month}>
          <div className={styles.weekdays}>
            {['일', '월', '화', '수', '목', '금', '토'].map((name) => <span key={name}>{name}</span>)}
          </div>
          <div className={styles.grid} style={{ gridTemplateRows: `repeat(${weeks}, minmax(var(--day-height), 1fr))` }}>
            {Array.from({ length: weeks * 7 }, (_, index) => {
              const day = index - first + 1;
              if (day < 1 || day > days) return <div key={index} className={styles.blank} />;
              const date = `${year}-${String(monthNumber).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
              const entries = entriesFor(date);
              const newCount = entries.filter((item) => unreadIds.has(item.id)).length;
              const weekday = index % 7;
              const isToday = today === date;
              const holiday = holidays[date]?.join(', ');
              const visible = entries.slice(0, 3);
              const extra = entries.length - visible.length;
              return (
                <div key={index} className={styles.day} data-calendar-date={date}
                  data-new-day-count={newCount || undefined} data-holiday={holiday ? true : undefined}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => { event.preventDefault(); onSelect(date); onDrop(date); }}
                >
                  <button type="button" className={styles.dayHead}
                    aria-label={`${monthNumber}월 ${day}일, 일정 ${entries.length}건`}
                    aria-pressed={date === selectedDate} aria-current={isToday ? 'date' : undefined}
                    aria-describedby={newCount ? `schedule-news-${date}` : undefined}
                    onClick={() => onSelect(date)}
                  >
                    <span data-calendar-day-number={date} className={isToday ? styles.today : holiday ? 'text-red-600' : weekday === 0 ? 'text-red-500' : weekday === 6 ? 'text-blue-500' : 'text-slate-800'}>{day}</span>
                    {newCount > 0 && <span className={styles.news} id={`schedule-news-${date}`} title={`새 일정 ${newCount}건`}>새 {newCount}</span>}
                    {holiday ? <span className={styles.holiday} title={holiday}>{holiday}</span>
                      : isToday && !newCount && <span className={styles.todayText}>오늘</span>}
                    {entries.length > 0 && <span className={extra ? styles.more : styles.count}
                      title={extra ? `전체 ${entries.length}건 · ${extra}건 더보기` : undefined}>
                      {entries.length}<span>건</span>{extra > 0 && <ChevronRight size={13} aria-hidden="true" />}
                    </span>}
                  </button>
                  <button type="button" aria-label={`${monthNumber}월 ${day}일 일정 추가`} className={styles.quickAdd}
                    onClick={() => { onSelect(date); onAdd(date); }}>
                    <Plus size={15} />
                  </button>
                  <div className={styles.dots} aria-hidden="true">
                    {visible.map((item) => {
                      const category = getScheduleCategory(item);
                      return <span key={item.id} data-calendar-dot-category={category} className={`${scheduleCategoryStyles[category].dot} ${item.is_urgent ? 'ring-1 ring-red-500 ring-offset-1' : ''}`} />;
                    })}
                    {extra > 0 && <b>+</b>}
                  </div>
                  <div className={styles.events}>
                    {visible.map((item) => {
                      const category = getScheduleCategory(item);
                      const palette = scheduleCategoryStyles[category];
                      const end = getScheduleEndDate(item);
                      const label = titleFor(item);
                      const time = formatCalendarScheduleTime(item, date);
                      const starts = date === item.date;
                      const finishes = date === end;
                      const compactTime = starts && item.start_time ? item.start_time.slice(0, 5)
                        : finishes && item.end_time ? `~${item.end_time.slice(0, 5)}` : '';
                      return (
                        <button type="button" key={item.id} draggable
                          className={`${styles.event} ${category === 'leave' || end !== item.date ? palette.chip : ''}`}
                          data-calendar-category={category} data-new-schedule={unreadIds.has(item.id) || undefined}
                          data-continues-left={!starts && weekday !== 0 || undefined}
                          data-continues-right={!finishes && weekday !== 6 || undefined}
                          title={`${time} · ${label}`} aria-label={`${time} · ${label}`}
                          onDragStart={(event) => onDragStart(event, item.id)} onDragEnd={onDragEnd}
                          onClick={() => { onSelect(date); onDetail(item); }}
                        >
                          <i className={palette.dot} aria-hidden="true" />
                          {unreadIds.has(item.id) && <b className={styles.news}>새</b>}
                          <span className={`truncate ${item.is_completed ? 'line-through opacity-65' : ''}`}>
                            {category === 'leave' ? label : item.title}
                          </span>
                          {compactTime && category !== 'leave' && !item.is_notice && !item.is_urgent && <time>{compactTime}</time>}
                          {item.is_urgent ? <Siren size={14} aria-label="긴급" className="shrink-0 text-red-600" />
                            : item.is_notice && <b className={styles.notice}>공지</b>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <aside aria-labelledby="selected-calendar-date-heading" aria-live="polite" className={styles.detail}>
          <div className={styles.detailHead}>
            <p>선택한 날짜 <span>{selected.length}건</span></p>
            <h4 id="selected-calendar-date-heading">{fullDate.format(new Date(`${selectedDate}T12:00:00`))}</h4>
            {holidays[selectedDate]?.map((name) => <span key={name} className={styles.holidayName}>{name}</span>)}
          </div>
          <button type="button" className={styles.add} onClick={() => onAdd(selectedDate)}><Plus size={17} />이 날짜에 일정 추가</button>
          <div key={selectedDate} className={styles.list}>
            {selected.length === 0 && (
              <div className={styles.empty}>
                <CalendarDays size={32} />
                <p>등록된 일정이 없습니다.</p>
              </div>
            )}
            {selected.map((item) => {
              const category = getScheduleCategory(item);
              const palette = scheduleCategoryStyles[category];
              const range = getScheduleEndDate(item) > item.date;
              return (
                <button key={item.id} type="button" className={styles.entry}
                  data-calendar-detail-category={category} data-new-schedule={unreadIds.has(item.id) || undefined}
                  onClick={() => onDetail(item)}>
                  <span className={styles.meta}>
                    <span className={`ring-1 ring-inset ${palette.badge}`}>{typeFor(item)}</span>
                    {unreadIds.has(item.id) && <span className={styles.news}>새 일정</span>}
                    {item.is_notice && <span className={styles.notice}>공지</span>}
                    {item.is_urgent && <span className={styles.notice}>긴급</span>}
                    <span className={styles.time}><Clock size={14} />{formatScheduleTime(item)}</span>
                  </span>
                  <strong className={item.is_completed ? 'line-through opacity-65' : ''}>{category === 'leave' ? titleFor(item) : item.title}</strong>
                  {range && <span>{formatScheduleDateRange(item)}</span>}
                  {(item.owner_name || item.location) && <span>{[item.owner_name && `담당 ${item.owner_name}`, item.location].filter(Boolean).join(' · ')}</span>}
                  {!!item.linked_file_ids?.length && <span className="text-blue-700">관련 문서 {item.linked_file_ids.length}개</span>}
                </button>
              );
            })}
          </div>
        </aside>
      </div>
    </section>
  );
}
