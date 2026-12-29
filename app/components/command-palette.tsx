'use client';

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentSearch } from './use-document-search';
import { normalizeTerm as normalize, portalQuery, searchDate, searchMemberText } from '@/lib/portal-search';
import { documentStates } from '@/lib/document-versions';
import { getScheduleCategory, scheduleCategoryStyles } from '@/lib/schedule-category';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  ChevronDown,
  CornerDownLeft,
  FileText,
  FolderOpen,
  MessageCircle,
  Search,
  X,
} from 'lucide-react';

export interface CommandPaletteFile {
  id: number | string;
  name: string;
  category?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
}

export interface CommandPaletteCategory {
  id: number | string;
  name: string;
  [key: string]: unknown;
}

export interface CommandPaletteSchedule {
  id: number | string;
  title: string;
  date?: string | null;
  end_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  schedule_type?: string | null;
  owner_name?: string | null;
  attendee_names?: string[] | null;
  location?: string | null;
  is_notice?: boolean | null;
  created_at?: string | null;
  [key: string]: unknown;
}

export interface CommandPaletteMessage {
  id: number | string;
  content: string;
  sender_display_name?: string | null;
  created_at?: string | null;
  [key: string]: unknown;
}

interface CommandPaletteProps {
  open: boolean;
  onOpen?: () => void;
  onClose: () => void;
  files: CommandPaletteFile[];
  members?: { id: string; display_name: string; handle?: string }[];
  categories: CommandPaletteCategory[];
  schedules: CommandPaletteSchedule[];
  messages: CommandPaletteMessage[];
  onSelectFile: (file: CommandPaletteFile, matchingIds: readonly (number | string)[]) => void;
  onSelectCategory: (category: CommandPaletteCategory) => void;
  onSelectSchedule: (schedule: CommandPaletteSchedule) => void;
  onSelectMessage: (message: CommandPaletteMessage) => void;
}

type PaletteResult =
  | { group: '문서'; item: CommandPaletteFile }
  | { group: '분류'; item: CommandPaletteCategory }
  | { group: '일정'; item: CommandPaletteSchedule }
  | { group: '공유방'; item: CommandPaletteMessage };

type Group = PaletteResult['group'];
type SearchRow = { key: string; target: string; owner: string; start: string; end?: string; result: PaletteResult };
const groupOrder: Group[] = ['문서', '분류', '일정', '공유방'];
const groupStyle = {
  문서: { icon: FileText, iconClass: 'bg-blue-50 text-blue-700' },
  분류: { icon: FolderOpen, iconClass: 'bg-emerald-50 text-emerald-700' },
  일정: { icon: CalendarDays, iconClass: 'bg-violet-50 text-violet-700' },
  공유방: { icon: MessageCircle, iconClass: 'bg-amber-50 text-amber-700' },
};

const scheduleLabel = (item: CommandPaletteSchedule) => scheduleCategoryStyles[getScheduleCategory(item)].label;
const messageTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

// Only visible rows need formatted dates and descriptions.
function describe(result: PaletteResult) {
  switch (result.group) {
    case '문서':
      return { title: result.item.name, detail: result.item.category || '미분류' };
    case '분류':
      return { title: result.item.name, detail: '문서함 분류로 이동' };
    case '일정': {
      const item = result.item;
      const date = item.end_date && item.end_date !== item.date
        ? `${item.date ?? '날짜 미정'} ~ ${item.end_date}` : item.date ?? '날짜 미정';
      const time = item.start_time?.slice(0, 5) || (item.end_time && `${item.end_time.slice(0, 5)}까지`);
      const detail = [date, time, scheduleLabel(item), item.is_notice && '공지사항', item.owner_name, item.location];
      return { title: item.title, detail: detail.filter(Boolean).join(' · ') };
    }
    case '공유방': {
      const item = result.item;
      const date = Date.parse(item.created_at ?? '');
      const detail = [item.sender_display_name, Number.isFinite(date) && messageTime.format(date)];
      return { title: item.content, detail: detail.filter(Boolean).join(' · ') || '공유방 메시지' };
    }
  }
}

export default function CommandPalette(props: CommandPaletteProps) {
  const { open, onOpen } = props;
  useEffect(() => {
    if (open || !onOpen) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      onOpen();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [open, onOpen]);

  // Keep the global shortcut, but no index, listeners for selection or query state while closed.
  return open ? <SearchDialog {...props} /> : null;
}

function SearchDialog({ members, files, categories, schedules, messages, onSelectFile, onSelectCategory, onSelectSchedule, onSelectMessage, onClose }: CommandPaletteProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState('');
  const [limits, setLimits] = useState<Partial<Record<Group, number>>>({});

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.focus();
    return () => element.close();
  }, []);

  const index = useMemo(() => {
    const groups: Record<Group, SearchRow[]> = { 문서: [], 분류: [], 일정: [], 공유방: [] };
    const person = searchMemberText(members ?? []);
    const add = (result: PaletteResult, fields: (string | null | undefined)[], owner = '') => {
      const schedule = result.group === '일정' ? result.item : null;
      const start = searchDate(schedule ? schedule.date : result.group === '분류' ? null : result.item.created_at as string);
      const end = searchDate(schedule?.end_date) || undefined;
      groups[result.group].push({
        key: `${result.group}-${result.item.id}`,
        owner, start, end,
        target: normalize([...fields, owner, start].join(' ')),
        result,
      });
    };
    for (const item of files) {
      const state = documentStates[item.document_state as keyof typeof documentStates];
      add({ group: '문서', item }, [item.name, item.category, state], person(item.owner_member_id));
    }
    for (const item of categories) add({ group: '분류', item }, [item.name]);
    for (const item of schedules) {
      add({ group: '일정', item }, [
        item.title, item.date, item.end_date, item.schedule_type, scheduleLabel(item),
        item.is_notice ? '공지사항' : '', item.owner_name, item.attendee_names?.join(' '), item.location,
        Array.isArray(item.attendee_member_ids) ? item.attendee_member_ids.map(person).join(' ') : '',
        person(item.handoff_member_id),
      ], person(item.owner_member_id) || item.owner_name || '');
    }
    const recent = messages.map((item) => ({ item, time: Date.parse(item.created_at ?? '') || 0 }))
      .sort((a, b) => b.time - a.time || Number(b.item.id) - Number(a.item.id));
    for (const { item } of recent) add({ group: '공유방', item }, [item.content, item.sender_display_name]);
    return groups;
  }, [files, categories, schedules, messages, members]);

  const parsed = useMemo(() => portalQuery(query), [query]);
  const scoped = useMemo(() => groupOrder.map(group => ({
    group, items: index[group].filter(row => parsed.scope(group, row.owner, row.start, row.end,
      row.result.group === '문서' ? row.result.item.name : '')),
  })), [index, parsed]);
  const candidates = useMemo(() => scoped[0].items.flatMap(({ key, result, target }) =>
    result.group === '문서' ? [{ key, file: result.item, terms: parsed.tokens.filter(term => !target.includes(term)) }] : []), [parsed, scoped]);
  const body = useDocumentSearch(candidates);
  const matches = useMemo(() => scoped.map(({ group, items }) => ({
    group, items: items.filter(({ key, target }) => parsed.matches(target) || body.hits.has(key)),
  })).filter(section => section.items.length), [parsed, scoped, body.hits]);

  const initialLimit = query.trim() ? 6 : 3;
  const groups = matches.map(({ group, items }) => ({
    group, count: items.length, visible: items.slice(0, limits[group] ?? initialLimit),
  }));
  const total = groups.reduce((sum, section) => sum + section.count, 0);
  const rows = groups.flatMap(({ visible }) => visible);
  const activeIndex = Math.max(0, rows.findIndex(({ key }) => key === activeKey));
  const active = rows[activeIndex];

  const search = (value: string) => {
    setQuery(value);
    setActiveKey('');
    setLimits({});
    if (list.current) list.current.scrollTop = 0;
  };
  const select = (result: PaletteResult) => {
    switch (result.group) {
      case '문서': {
        const ids = matches.find(section => section.group === '문서')?.items.map(row => row.result.item.id) ?? [];
        onSelectFile(result.item, ids);
        break;
      }
      case '분류': onSelectCategory(result.item); break;
      case '일정': onSelectSchedule(result.item); break;
      case '공유방': onSelectMessage(result.item); break;
    }
    onClose();
  };
  const showMore = (group: Group, visible: number) => {
    setLimits((current) => ({ ...current, [group]: visible + 20 }));
    // The original button moves or disappears. Continue at the first new result.
    requestAnimationFrame(() => {
      const row = list.current?.querySelectorAll<HTMLButtonElement>(`[data-search-group="${group}"] [data-search-result]`)[visible];
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    });
  };

  return (
    <dialog
      ref={dialog}
      aria-label="통합 검색"
      aria-modal="true"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          input.current?.select();
          return;
        }
        if (event.target !== input.current || !active) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          select(active.result);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const offset = event.key === 'ArrowDown' ? 1 : -1;
          const next = rows[(activeIndex + offset + rows.length) % rows.length];
          setActiveKey(next.key);
          document.getElementById(`${listId}-${next.key}`)?.scrollIntoView({ block: 'nearest' });
        }
      }}
      className="mx-auto mt-[3dvh] w-[calc(100%-1rem)] max-w-2xl overflow-hidden rounded-2xl bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/55 backdrop:backdrop-blur-sm sm:mt-[8dvh]"
    >
      <div className="flex max-h-[90dvh] flex-col sm:max-h-[82dvh]">
        <header className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-3 py-2 sm:gap-3 sm:px-5 sm:py-3">
          <Search className="shrink-0 text-blue-700" size={20} aria-hidden="true" />
          <input
            ref={input}
            value={query}
            onChange={(event) => search(event.target.value)}
            placeholder="문서, 분류, 일정, 공유방 검색"
            aria-label="통합 검색어"
            autoComplete="off"
            enterKeyHint="go"
            aria-controls={listId}
            aria-activedescendant={active ? `${listId}-${active.key}` : undefined}
            className="h-11 min-w-0 flex-1 text-base font-semibold outline-none placeholder:font-medium placeholder:text-slate-500"
          />
          {query && <button type="button" aria-label="검색어 지우기" onClick={() => { search(''); input.current?.focus(); }}
            className="min-h-11 shrink-0 px-1 text-sm font-semibold text-blue-700 hover:underline">지우기</button>}
          <button type="button" aria-label="통합 검색 닫기" onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200">
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        {!query.trim() && <p className="px-5 pt-3 text-xs text-slate-600">예시 · 지난달 출장 · 12월 확대간부회의 · 이름 담당 문서</p>}
        {parsed.period && <div className="flex flex-wrap items-center gap-2 bg-slate-50 px-5 pt-2 text-xs text-slate-600">
          <span>{parsed.period} 기준</span>
          <button type="button" onClick={() => { search('"' + query.trim() + '"'); input.current?.focus(); }} className="min-h-8 font-semibold text-teal-800 underline underline-offset-2">날짜 대신 문구로 찾기</button>
        </div>}
        {body.count > 0 && <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600">
          <span className="flex-1 basis-40" role="status">{body.busy || body.cursor
            ? `본문 ${body.cursor}/${body.count}개 · 일치 ${body.hits.size}개${body.skipped ? ' · 읽기 불가 ' + body.skipped + '개' : ''}`
            : '이 기기에서만 파일을 읽습니다.'}</span>
          {body.busy ? <button type="button" onClick={body.stop} className="min-h-9 px-2 font-bold text-rose-700">검색 중지</button> : body.remaining > 0 && <>
            <button type="button" onClick={() => void body.scan()} className="min-h-9 rounded-lg bg-teal-800 px-3 font-bold text-white">
              {body.cursor ? '다음' : '본문 검색'} {Math.min(body.batch, body.remaining)}개
            </button>
            {body.remaining > body.batch && <button type="button" className="min-h-9 font-bold text-teal-900" onClick={() => void body.scan(true)}>전체 {body.remaining}개</button>}
          </>}
        </div>}
        <div ref={list} id={listId} className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-3 sm:px-4">
          <p className="sr-only" role="status">검색 결과 {total}건</p>
          {groups.map(({ group, count, visible }) => {
            const { icon: Icon, iconClass } = groupStyle[group];
            return (
              <section key={group} data-search-group={group} aria-label={group} className="border-b border-slate-200 pb-2 last:border-none">
                <h3 className="flex items-center gap-2 px-2 pb-1 pt-3 text-sm font-bold">
                  {group}<span className="text-xs font-semibold tabular-nums text-slate-600">{count.toLocaleString('ko-KR')}건</span>
                </h3>
                {visible.map(({ key, result, owner }) => {
                  const hit = body.hits.get(key);
                  const { title, detail } = describe(result);
                  const highlighted = active?.key === key;
                  return (
                    <button
                      type="button" key={key} id={`${listId}-${key}`} data-search-result={key}
                      onMouseMove={() => setActiveKey(key)}
                      onFocus={() => setActiveKey(key)}
                      onClick={() => select(result)}
                      className={`flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 ${highlighted ? 'bg-blue-50 text-blue-950' : 'text-slate-900 hover:bg-slate-50'}`}
                    >
                      <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${highlighted ? 'bg-blue-700 text-white' : iconClass}`}>
                        <Icon size={18} aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1" title={`${title} · ${detail}`}>
                        <span className="block truncate text-sm font-bold sm:text-[15px]">{title}</span>
                        <span className="mt-0.5 block truncate text-xs font-medium text-slate-600">{detail}{result.group === '문서' && owner ? ' · 담당 ' + owner.split(' ')[0] : ''}</span>
                        {hit && <span className="mt-1 line-clamp-2 text-xs leading-5 text-teal-800 [overflow-wrap:anywhere]">본문 {hit.page}쪽 · {hit.excerpt}</span>}
                      </span>
                      {highlighted && <CornerDownLeft className="hidden shrink-0 text-blue-700 sm:block" size={17} aria-hidden="true" />}
                    </button>
                  );
                })}
                {count > visible.length && (
                  <button type="button" onClick={() => showMore(group, visible.length)} aria-label={`${group} 더 보기`}
                    className="mt-1 flex min-h-11 w-full items-center justify-center gap-1 rounded-lg text-sm font-semibold text-blue-700 hover:bg-blue-50">
                    {group} 더 보기 <span className="text-xs tabular-nums text-slate-600">({visible.length}/{count})</span><ChevronDown size={15} />
                  </button>
                )}
              </section>
            );
          })}
          {total === 0 && !body.busy && (
            <div className="px-4 py-12 text-center">
              <p className="font-bold text-slate-900">검색 결과가 없습니다.</p>
              <p className="mt-1 text-sm text-slate-600">{query.trim() ? '다른 이름이나 날짜로 검색해 보세요.' : '표시할 항목이 없습니다.'}</p>
            </div>
          )}
        </div>
        <footer className="hidden shrink-0 items-center gap-4 border-t border-slate-200 bg-slate-50 px-6 py-3 text-xs font-medium text-slate-600 sm:flex">
          <span className="inline-flex items-center"><ArrowUp size={14} /><ArrowDown size={14} className="mr-1" />이동</span>
          <span>Enter 열기</span><span>Esc 닫기</span>
          <span className="ml-auto tabular-nums">전체 {total.toLocaleString('ko-KR')}건</span>
        </footer>
      </div>
    </dialog>
  );
}
