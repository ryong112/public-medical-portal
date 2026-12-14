'use client';

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { CalendarDays, Files, Folder, FolderOpen, GripVertical, LayoutDashboard, LoaderCircle, Plus, RefreshCw, Search, X } from 'lucide-react';
import CategoryActions from './category-actions';

interface DocumentSidebarProps {
  open: boolean;
  onClose: () => void;
  onHome: () => void;
  onFolder: (name: string) => void;
  view: 'files' | 'calendar' | 'external_calendar' | 'dashboard';
  selectedCategory: string;
  categories: { id: number; name: string; order_index: number }[];
  files: { category?: string | null }[];
  meetingDate: (name: string) => string | null;
  onRename: (id: number, name: string) => Promise<void>;
  onDelete: (id: number, name: string) => void;
  onCreate: (name: string) => Promise<void>;
  onReorder: (fromId: number, toId: number) => Promise<void>;
  loadError: string;
  loading: boolean;
  onRefresh: () => void;
}

function folderStyle(name: string, date: string | null) {
  if (/회의록/.test(name)) return 'bg-violet-100 text-violet-600';
  if (date || /회의/.test(name)) return 'bg-blue-100 text-blue-600';
  if (/공유/.test(name)) return 'bg-teal-100 text-teal-700';
  return 'bg-amber-100 text-amber-600';
}
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const navStyle = (active: boolean) => `flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 text-[15px] font-bold transition-colors ${active
  ? 'bg-blue-600 text-white shadow-sm'
  : 'bg-slate-100 text-slate-800 hover:bg-slate-200 hover:text-slate-950'}`;
const iconStyle = 'grid size-9 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-200 hover:text-slate-950 disabled:opacity-50';

export default function DocumentSidebar({
  open, onClose, onHome, onFolder, view, selectedCategory, categories, files, meetingDate,
  onRename, onDelete, onCreate, onReorder, loadError, loading, onRefresh,
}: DocumentSidebarProps) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState('');
  const [createError, setCreateError] = useState('');
  const [orderError, setOrderError] = useState('');
  const creating = useRef(false);
  const [saving, setSaving] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropId, setDropId] = useState<number | null>(null);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const { category } of files) {
      if (category) map.set(category, (map.get(category) ?? 0) + 1);
    }
    return map;
  }, [files]);
  const needle = normalize(filter);
  const shown = needle ? categories.filter(({ name }) => normalize(name).includes(needle)) : categories;
  const allSelected = view === 'files' && selectedCategory === '전체';
  const busy = saving || reordering || loading;
  const showCounts = files.length > 0 || (!loading && !loadError);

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
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:enabled,input:enabled')];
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
      className={`absolute inset-y-0 left-0 z-50 flex w-[min(23rem,95vw)] shrink-0 flex-col overflow-x-hidden border-r border-slate-300 bg-white text-slate-900 shadow-xl transition-transform duration-200 motion-reduce:transition-none xl:visible xl:relative xl:inset-auto xl:z-auto xl:w-[clamp(19rem,21vw,24rem)] xl:translate-x-0 xl:shadow-none ${open ? 'translate-x-0' : 'invisible -translate-x-full'}`}
    >
      <nav aria-label="주요 화면" className="flex shrink-0 items-center gap-2 border-b border-slate-200 p-2 xl:p-3">
        <button type="button" onClick={() => { onHome(); onClose(); }} aria-current={view === 'dashboard' ? 'page' : undefined} className={navStyle(view === 'dashboard')}>
          <LayoutDashboard size={18} aria-hidden="true" />홈
        </button>
        <button type="button" aria-label="🏠 전체 문서 보기" aria-current={allSelected ? 'page' : undefined} className={`flex-1 ${navStyle(allSelected)}`}
          onClick={() => { setFilter(''); onFolder('전체'); onClose(); }}>
          <Files size={18} aria-hidden="true" /><span>전체 문서<span className="hidden sm:inline"> 보기</span></span>
          {showCounts && <span className={`ml-0.5 rounded-md px-1.5 py-0.5 text-[13px] tabular-nums ${allSelected ? 'bg-white/15' : 'bg-white text-blue-800'}`}>{files.length.toLocaleString('ko-KR')}</span>}
        </button>
        <button ref={closeButton} type="button" aria-label="분류 메뉴 닫기" onClick={onClose} className={`${iconStyle} xl:hidden`}><X size={20} /></button>
      </nav>

      <div className="flex min-h-0 flex-1 flex-col px-3">
        <div className="flex shrink-0 items-center gap-2 px-1 pt-2 pb-1">
          <h2 className="text-[18px] font-extrabold tracking-tight text-slate-950">문서 분류</h2>
          <span className="text-base font-bold tabular-nums text-blue-700">{needle ? `${shown.length} / ` : ''}{categories.length}</span>
          <button type="button" aria-label="분류 새로고침" title="분류 새로고침" onClick={() => { setOrderError(''); onRefresh(); }} disabled={busy} className={`ml-auto ${iconStyle}`}>
            <RefreshCw className={loading ? 'animate-spin motion-reduce:animate-none' : ''} size={15} />
          </button>
        </div>
        <div className="mb-2 flex shrink-0 items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 pl-3 pr-1 text-slate-500 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
          <Search size={16} className="shrink-0" aria-hidden="true" />
          <input ref={filterInput} aria-label="분류 검색" placeholder="분류 검색" autoComplete="off" value={filter} onChange={(event) => setFilter(event.target.value)}
            className="h-10 min-w-0 flex-1 text-base font-medium text-slate-900 outline-none placeholder:text-slate-500 xl:text-[15px]" />
          {filter && <button className={iconStyle} type="button" aria-label="분류 검색어 지우기" onClick={() => { setFilter(''); filterInput.current?.focus(); }}><X size={16} /></button>}
        </div>
        {(loadError || orderError) && <p role="alert" className="mb-2 max-h-24 shrink-0 overflow-auto rounded-lg bg-amber-50 p-3 text-sm text-amber-900 [overflow-wrap:anywhere]">{loadError || orderError}</p>}
        <div className="-mx-1 min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto overscroll-contain px-1 pb-1 [scrollbar-width:thin]" aria-busy={loading || reordering}>
          {shown.map(({ id, name }, index) => {
            const active = view === 'files' && selectedCategory === name;
            const count = counts.get(name) ?? 0;
            const date = meetingDate(name);
            const canOrder = !busy && !needle && !loadError && shown.length > 1;
            return (
              <div key={id} draggable={canOrder}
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
                className={`group flex items-center gap-1 ${active ? 'rounded-xl bg-blue-50 ring-1 ring-inset ring-blue-300' : 'hover:rounded-xl hover:bg-slate-50'} ${dragId === id ? 'opacity-40' : dropId === id ? 'ring-2 ring-blue-500' : ''}`}
              >
                <button type="button" aria-label={`📁 ${name}`} title={name} aria-current={active ? 'page' : undefined}
                  aria-describedby={`folder-detail-${id}`}
                  aria-keyshortcuts={canOrder ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                  onClick={() => { onFolder(name); onClose(); }}
                  onKeyDown={(event) => {
                    if (!canOrder || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                    event.preventDefault();
                    const target = shown[index + (event.key === 'ArrowUp' ? -1 : 1)];
                    if (target) void reorder(id, target.id);
                  }}
                  className={`flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-lg py-2 pl-1 [@media(max-height:820px)]:min-h-11 [@media(max-height:820px)]:py-1.5 text-left text-base tracking-[-0.025em] [@media(min-height:920px)]:min-h-14 [@media(min-width:1600px)]:text-[17px] focus-visible:outline-blue-600 ${active ? 'font-bold text-blue-800' : 'font-bold text-[#182943]'}`}
                >
                  <span id={`folder-detail-${id}`} className="sr-only">{[showCounts && `문서 ${count}개`, date].filter(Boolean).join(' · ')}</span>
                  <span aria-hidden="true" className={`relative grid size-8 shrink-0 place-items-center rounded-[9px] ${active ? 'bg-blue-600 text-white' : folderStyle(name, date)}`}>
                    {active ? <FolderOpen size={20} /> : <Folder size={19} fill="currentColor" strokeWidth={1.5} />}
                    {canOrder && <GripVertical size={20} className="absolute size-full cursor-grab rounded-[inherit] bg-slate-200 p-1.5 text-slate-700 opacity-0 group-hover:opacity-100" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 break-keep leading-[1.32] [overflow-wrap:anywhere]">{name}</span>
                    {date && <span className="mt-1 flex w-fit max-w-full items-center gap-1 rounded-md bg-blue-50 px-1.5 py-0.5 text-[13px] font-bold leading-tight text-blue-800 2xl:text-sm">
                      <CalendarDays size={14} className="shrink-0" />{date}
                    </span>}
                  </span>
                  {showCounts && <span className={`min-w-7 shrink-0 rounded-lg px-1 py-0.5 text-center text-sm font-bold tabular-nums ${active ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{count.toLocaleString('ko-KR')}</span>}
                </button>
                <CategoryActions name={name} onRename={(nextName) => onRename(id, nextName)} onDelete={() => onDelete(id, name)} />
              </div>
            );
          })}
          {!shown.length && !loadError && <p role="status" className="px-2 py-4 text-center text-sm text-slate-600">
            {loading ? '분류를 불러오는 중…' : needle ? '일치하는 분류가 없습니다.' : '등록된 분류가 없습니다.'}
          </p>}
        </div>
      </div>

      <form aria-label="새 분류 추가" className="shrink-0 border-t border-slate-200 bg-white p-3" onSubmit={(event) => void create(event)}>
        <div className="flex items-center gap-2">
          <input ref={createInput} aria-label="새 분류 이름" placeholder="새 분류 이름" maxLength={200} autoComplete="off" value={draft} readOnly={saving}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
            }}
            onChange={(event) => { setDraft(event.target.value); setCreateError(''); }}
            className="h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 text-base font-medium text-slate-900 outline-none placeholder:text-slate-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 xl:text-[15px]" />
          <button type="submit" disabled={busy || Boolean(loadError)} aria-label="분류 추가" className="flex h-11 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
            {saving ? <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" /> : <Plus size={16} />}추가
          </button>
        </div>
        {createError && <p role="alert" className="mt-2 text-sm font-medium text-red-700 [overflow-wrap:anywhere]">{createError}</p>}
      </form>
    </aside>
    {open && <div aria-hidden="true" onClick={onClose} className="fixed inset-0 z-40 bg-slate-950/35 xl:hidden" />}
  </>;
}
