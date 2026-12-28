'use client';

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Baby, CalendarDays, CalendarRange, ChevronDown, Files, Folder, FolderOpen,
  GripVertical, LayoutDashboard, LoaderCircle, MessagesSquare, Network, NotebookPen,
  Plus, RefreshCw, Scale, Search, X,
} from 'lucide-react';
import type { FolderMeeting } from '@/lib/folder-meetings';
import ScheduleCountdown from './schedule-countdown';
import { useDisplayToggle } from './use-display-toggle';
import styles from './document-sidebar.module.css';
import CategoryActions from './category-actions';

interface DocumentSidebarProps {
  open: boolean;
  onClose: () => void;
  onHome: () => void;
  onFolder: (name: string) => void;
  view: 'files' | 'calendar' | 'external_calendar' | 'dashboard';
  selectedCategory: string;
  categories: { id: number; name: string; order_index: number }[];
  fileCount: number;
  today: string;
  meetingDate: (name: string) => FolderMeeting | null;
  onRename: (id: number, name: string) => Promise<void>;
  onDelete: (id: number, name: string) => void;
  onCreate: (name: string) => Promise<void>;
  onReorder: (fromId: number, toId: number) => Promise<void>;
  loadError: string;
  loading: boolean;
  onRefresh: () => void;
}

function MeetingDate({ meeting: { date, inferred }, today, id, largeText }: { meeting: FolderMeeting; today: string; id: number; largeText: boolean }) {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = '일월화수목금토'[new Date(year, month - 1, day).getDay()];
  const yearLabel = year === Number(today.slice(0, 4)) ? '' : `${year}년 `;
  const status = inferred ? ' 예상' : date > today && !largeText && !yearLabel ? ' 예정' : '';
  return <span id={`folder-detail-${id}`} className={styles.date}
    title={inferred ? '팀회의 일정 미등록 · 정책결정회의가 있는 주의 월요일 기준' : undefined}>
    <time dateTime={date}><CalendarDays size={13} aria-hidden="true" />{`${yearLabel}${month}월 ${day}일(${weekday})${status}`}</time>
    <ScheduleCountdown date={date} today={today} />
  </span>;
}

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');

// Use the meeting name so its visual cue survives year changes, filtering and reordering.
const meetingTopics = new Map([
  ['팀회의', { Icon: MessagesSquare, tone: styles.team }],
  ['팀회의록', { Icon: NotebookPen, tone: styles.minutes }],
  ['정책결정회의', { Icon: Scale, tone: styles.policy }],
  ['확대간부회의', { Icon: Network, tone: styles.executives }],
  ['월례회의', { Icon: CalendarRange, tone: styles.monthly }],
  ['공공어린이재활운영단', { Icon: Baby, tone: styles.children }],
]);

// Keep adjacent folders in their saved order for both drag and Alt+Arrow.
function folderSections(folders: DocumentSidebarProps['categories'], searching: boolean) {
  const rows = folders.map(({ id, name }) => {
    const label = name.replace(/^\s*\d{2}(?:\d{2})?년(?:도)?\s*/u, '');
    const topic = normalize(label).replace(/\([^()]*\)$/u, '');
    const marker = meetingTopics.get(topic);
    const meeting = Boolean(marker) || /회의(?:록)?$/u.test(topic);
    return { id, name, label: meeting ? label : name, meeting, marker };
  });
  if (searching || !rows.some(row => row.meeting)) {
    return [{ heading: null, items: rows.map(row => ({ ...row, label: row.name })) }];
  }

  const sections: { heading: string; items: typeof rows }[] = [];
  const labels = new Set<string>();
  const duplicates = new Set<string>();
  for (const { label } of rows) {
    if (labels.has(label)) duplicates.add(label);
    labels.add(label);
  }
  for (const row of rows) {
    // Keep the year visible when different years have the same meeting name.
    if (duplicates.has(row.label)) row.label = row.name;
    const heading = row.meeting ? '회의·운영 자료' : '공유 자료';
    const current = sections.at(-1);
    if (current?.heading === heading) current.items.push(row);
    else sections.push({ heading, items: [row] });
  }
  return sections;
}

function FolderLabel({ label }: { label: string }) {
  const note = label.match(/^(.+?)\s*(\([^()]+\))$/u);
  return <span className={styles.label}>
    {note ? <>{note[1]}<span className={styles.note}>{note[2]}</span></> : label}
  </span>;
}

const iconStyle = 'grid size-9 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-200 hover:text-slate-950 disabled:opacity-50';

export default function DocumentSidebar({
  open, onClose, onHome, onFolder, view, selectedCategory, categories, fileCount, today, meetingDate,
  onRename, onDelete, onCreate, onReorder, loadError, loading, onRefresh,
}: DocumentSidebarProps) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState('');
  const [largeText, toggleLargeText] = useDisplayToggle('portal-folder-large-text');
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [draft, setDraft] = useState('');
  const [createError, setCreateError] = useState('');
  const [orderError, setOrderError] = useState('');
  const creating = useRef(false);
  const [saving, setSaving] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropId, setDropId] = useState<number | null>(null);

  const needle = normalize(filter);
  const shown = needle ? categories.filter(({ name }) => normalize(name).includes(needle)) : categories;
  const sections = folderSections(shown, Boolean(needle)).map(section => ({
    ...section,
    closed: Boolean(!needle && section.heading && collapsed.has(section.items[0].id)),
  }));
  const visible = sections.flatMap(({ closed, items }) => closed ? [] : items);
  const allSelected = view === 'files' && selectedCategory === '전체';
  const busy = saving || reordering || loading;
  const showTotal = fileCount > 0 || (!loading && !loadError);

  useEffect(() => {
    if (!open) return;
    const trigger = document.querySelector<HTMLButtonElement>('header button[aria-label="분류 메뉴"]');
    closeButton.current?.focus({ preventScroll: true });
    return () => { trigger?.focus({ preventScroll: true }); };
  }, [open]);

  const drawerKeys = (event: KeyboardEvent<HTMLElement>) => {
    // CategoryActions mounts its menu and rename dialog outside this drawer.
    if (!open || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      || !event.currentTarget.contains(event.target as Node) || !closeButton.current?.offsetWidth) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (event.target === filterInput.current && filter) setFilter('');
      else onClose();
    }
    if (event.key === 'Tab') {
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled')]
        .filter(control => !control.closest('[hidden]'));
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && event.target === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && event.target === last) { event.preventDefault(); first?.focus(); }
    }
  };

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || creating.current || loadError) return;
    const name = draft.trim();
    setCreateError('');
    if (!name) { setCreateError('분류 이름을 입력해 주세요.'); createInput.current?.focus(); return; }
    creating.current = true;
    setSaving(true);
    try {
      await onCreate(name);
      setDraft('');
      setFilter('');
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : '분류를 추가하지 못했습니다. 다시 시도해 주세요.');
    } finally {
      creating.current = false;
      setSaving(false);
    }
  };

  const reorder = async (from: number, to: number) => {
    if (busy || from === to || needle || loadError) return;
    setOrderError('');
    setReordering(true);
    try { await onReorder(from, to); }
    catch (error) { setOrderError(error instanceof Error ? error.message : '순서를 변경하지 못했습니다. 다시 시도해 주세요.'); }
    finally { setReordering(false); }
  };

  return <>
    <aside
      aria-label="문서 분류"
      onKeyDown={drawerKeys}
      className={`absolute inset-y-0 left-0 z-50 flex w-[min(23rem,95vw)] shrink-0 flex-col overflow-x-hidden border-r border-(--portal-line) bg-(--portal-sidebar) text-slate-900 shadow-xl transition-transform duration-200 motion-reduce:transition-none xl:visible xl:relative xl:inset-auto xl:z-auto xl:w-[clamp(278px,17vw,308px)] xl:translate-x-0 xl:shadow-none ${open ? 'translate-x-0' : 'invisible -translate-x-full'}`}
    >
      <nav aria-label="주요 화면" className={styles.nav}>
        <button type="button" onClick={() => { onHome(); onClose(); }} aria-current={view === 'dashboard' ? 'page' : undefined}>
          <LayoutDashboard size={17} aria-hidden="true" />홈
        </button>
        <button type="button" aria-label="🏠 전체 문서 보기" aria-current={allSelected ? 'page' : undefined}
          onClick={() => { setFilter(''); onFolder('전체'); onClose(); }}>
          <Files size={17} aria-hidden="true" />전체 문서
          {showTotal && <span>{fileCount.toLocaleString('ko-KR')}</span>}
        </button>
        <button ref={closeButton} type="button" aria-label="분류 메뉴 닫기" onClick={onClose} className="xl:hidden!"><X size={20} /></button>
      </nav>

      <div className={styles.library} data-large={largeText || undefined}>
        <div className={styles.heading}>
          <h2>문서 분류</h2>
          <span>{needle ? `${shown.length} / ` : ''}{categories.length}</span>
          <button type="button" aria-pressed={largeText} className={styles.textToggle} onClick={toggleLargeText}>큰 글씨</button>
          <button type="button" aria-label="분류 새로고침" title="분류 새로고침" onClick={() => { setOrderError(''); onRefresh(); }} disabled={busy} className={iconStyle}>
            <RefreshCw className={loading ? 'animate-spin motion-reduce:animate-none' : ''} size={16} />
          </button>
        </div>
        <div className={styles.search}>
          <Search size={16} className="shrink-0" aria-hidden="true" />
          <input ref={filterInput} aria-label="분류 검색" placeholder="분류 검색" autoComplete="off" value={filter} onChange={(event) => setFilter(event.target.value)}
            className="h-9 min-w-0 flex-1 text-base font-medium text-slate-900 outline-none placeholder:text-slate-500 xl:text-sm" />
          {filter && <button className={iconStyle} type="button" aria-label="분류 검색어 지우기" onClick={() => { setFilter(''); filterInput.current?.focus(); }}><X size={16} /></button>}
        </div>
        {(loadError || orderError) && <p role="alert" className="mb-2 max-h-24 shrink-0 overflow-auto rounded-lg bg-amber-50 p-3 text-sm text-amber-900 [overflow-wrap:anywhere]">{loadError || orderError}</p>}
        <div className={styles.list} aria-busy={loading || reordering}>
          {sections.map(({ heading, items, closed }) => {
            if (!items.length) return null;
            const key = items[0].id;
            const shared = heading === '공유 자료';
            return <div key={key} className={styles.section} data-shared={shared || undefined}>
              {heading && <h3 className={styles.sectionTitle}>
                <button type="button" aria-expanded={!closed} aria-controls={`folders-${key}`} disabled={Boolean(needle)}
                  onClick={() => setCollapsed(previous => {
                    const next = new Set(previous);
                    if (closed) next.delete(key);
                    else next.add(key);
                    return next;
                  })}>
                  {heading}
                  {!needle && <ChevronDown className={styles.chevron} size={18} aria-hidden="true" />}
                </button>
              </h3>}
              <div id={`folders-${key}`} hidden={closed}>
                {items.map(({ id, name, label, marker }) => {
                  const active = view === 'files' && selectedCategory === name;
                  const FolderIcon = marker?.Icon ?? (active ? FolderOpen : Folder);
                  const meeting = meetingDate(name);
                  const canOrder = !busy && !needle && !loadError && visible.length > 1;
                  return (
                    <div key={id} draggable={canOrder}
                      data-scheduled={Boolean(meeting) || undefined} data-selected={active || undefined}
                      onDragStart={(event) => {
                        if (!canOrder) { event.preventDefault(); return; }
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('application/x-portal-category', String(id));
                        setDragId(id);
                      }}
                      onDragEnd={() => { setDragId(null); setDropId(null); }}
                      onDragOver={(event) => {
                        if (dragId === null || !canOrder) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        setDropId(id);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        setDragId(null);
                        setDropId(null);
                        if (dragId !== null && event.dataTransfer.getData('application/x-portal-category') === String(dragId)) void reorder(dragId, id);
                      }}
                      className={`group ${styles.entry} ${marker?.tone ?? ''} ${dragId === id ? 'opacity-40' : dropId === id ? 'ring-2 ring-teal-600' : ''}`}
                    >
                      <button type="button" aria-label={`📁 ${name}`} title={name} aria-current={active ? 'page' : undefined}
                        aria-describedby={meeting ? `folder-detail-${id}` : undefined}
                        aria-keyshortcuts={canOrder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                        onClick={() => { onFolder(name); onClose(); }}
                        onKeyDown={(event) => {
                          if (!canOrder || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                          event.preventDefault();
                          const index = visible.findIndex(row => row.id === id);
                          const target = visible[index + (event.key === 'ArrowUp' ? -1 : 1)];
                          if (target) void reorder(id, target.id);
                        }}
                        className={styles.folder}
                      >
                        <span className={marker ? styles.topicIcon : styles.folderIcon} aria-hidden="true">
                          <FolderIcon size={18} />
                        </span>
                        {canOrder && <GripVertical className={styles.grip} size={14} aria-hidden="true" />}
                        <span className={styles.description}>
                          <FolderLabel label={label} />
                          {meeting && <MeetingDate meeting={meeting} today={today} id={id} largeText={largeText} />}
                        </span>
                      </button>
                      <CategoryActions name={name} onRename={(nextName) => onRename(id, nextName)} onDelete={() => onDelete(id, name)} />
                    </div>
                  );
                })}
              </div>
            </div>;
          })}
          {!shown.length && !loadError && <p role="status" className="px-2 py-4 text-center text-sm text-slate-600">
            {loading ? '분류를 불러오는 중…' : needle ? '일치하는 분류가 없습니다.' : '등록된 분류가 없습니다.'}
          </p>}
        </div>
      </div>

      <form aria-label="새 분류 추가" className="shrink-0 border-t border-(--portal-line) px-3 py-2.5 2xl:px-4 2xl:py-3" onSubmit={(event) => void create(event)}>
        <div className="flex items-center gap-2">
          <input ref={createInput} aria-label="새 분류 이름" placeholder="새 분류 이름" maxLength={200} autoComplete="off" value={draft} readOnly={saving}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
            }}
            onChange={(event) => { setDraft(event.target.value); setCreateError(''); }}
            className="h-10 min-w-0 flex-1 rounded-lg border border-(--portal-line) bg-slate-50 px-3 text-base font-medium text-slate-900 outline-none placeholder:text-slate-600 focus:border-teal-600 focus:ring-2 focus:ring-teal-50 xl:text-sm" />
          <button type="submit" disabled={busy || Boolean(loadError)} aria-label="분류 추가" className="flex h-10 shrink-0 items-center gap-1 rounded-lg bg-[#d9eee9] px-3 text-sm font-semibold text-[#085e58] hover:bg-teal-800 hover:text-white disabled:opacity-50">
            {saving ? <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" /> : <Plus size={16} />}추가
          </button>
        </div>
        {createError && <p role="alert" className="mt-2 text-sm font-medium text-red-700 [overflow-wrap:anywhere]">{createError}</p>}
      </form>
    </aside>
    {open && <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-40 bg-slate-950/35 xl:hidden" />}
  </>;
}
