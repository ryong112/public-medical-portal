'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Archive, ArrowDownWideNarrow, CircleAlert, FilePlus, FolderOpen, LoaderCircle, Pencil, RefreshCw, Search, Upload, X } from 'lucide-react';
import { normalizeTerm, portalQuery, searchDate, searchMemberText } from '@/lib/portal-search';
import { documentStates } from '@/lib/document-versions';
import { downloadDocumentBlob } from '@/lib/document-access';
import { createDocumentArchive } from '@/lib/document-archive';
import {
  documentMatches, documentType, documentTypes, folderDocuments, saveDocumentBlob, sortDocuments,
  type DocumentOrder, type DocumentType,
} from '@/lib/document-folder';
import DocumentLibrary, { formatDocumentSize, type DocumentFile, type DocumentLibraryProps } from './document-library';
import { RenameCategoryDialog } from './category-actions';

type Props = Omit<DocumentLibraryProps, 'selectedCategory' | 'selection' | 'searchQuery' | 'allFiles' | 'onPreview'> & {
  onPreview: (file: DocumentFile, results: readonly DocumentFile[]) => void;
  selectedCategory: string;
  error: string;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onUpload: (files: File[]) => Promise<void>;
  onRename?: (name: string) => Promise<void>;
};

const button = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--portal-accent)] disabled:cursor-not-allowed disabled:opacity-55';
const secondary = button + ' border border-[var(--portal-line)] bg-white enabled:hover:border-[var(--portal-accent)] enabled:hover:text-[var(--portal-accent)]';
const pageSize = 60;

export default function DocumentWorkspace({
  selectedCategory, files, loading, error, onUpload, onRefresh, onRename, onPreview, uploadItems = [], ...library
}: Props) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [query, setQuery] = useState('');
  const [type, setType] = useState<DocumentType>('전체');
  const [order, setOrder] = useState<DocumentOrder>('recent');
  const [renaming, setRenaming] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [checked, setChecked] = useState(new Set<number>());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [zipError, setZipError] = useState('');
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const all = selectedCategory === '전체';
  const destination = all ? '일반' : selectedCategory;
  const destinationId = useId();
  const filtered = !!query.trim() || type !== '전체';
  const folder = useMemo(() => folderDocuments(files, selectedCategory), [files, selectedCategory]);
  const matches = useMemo(() => documentMatches(query), [query]);
  const searched = useMemo(() => {
    const ownerOf = searchMemberText(library.teamMembers ?? []);
    const parsed = portalQuery(query);
    return folder.filter(file => {
      const owner = ownerOf(file.owner_member_id);
      return parsed.scope('문서', owner, searchDate(file.created_at), undefined, file.name) &&
        parsed.matches(normalizeTerm([file.name, file.category || '미분류', owner, file.document_state && documentStates[file.document_state]].join(' ')));
    });
  }, [folder, library.teamMembers, query]);
  const counts = useMemo(() => {
    const result = new Map<DocumentType, number>([['전체', searched.length]]);
    for (const file of searched) {
      const key = documentType(file.name);
      result.set(key, (result.get(key) ?? 0) + 1);
    }
    return result;
  }, [searched]);
  const results = useMemo(() => sortDocuments(type === '전체' ? searched : searched.filter((file) =>
    documentType(file.name) === type), order), [searched, type, order]);
  const selection = results.filter((file) => checked.has(file.id));
  const selectionChanged = checked.size !== selection.length;
  const targets = checked.size ? selection : results;
  const totalBytes = targets.reduce((sum, file) => sum + (file.size ?? 0), 0);
  const unknownSize = targets.some((file) => file.size == null);
  const sizeLabel = unknownSize && !totalBytes ? '크기 미확인' : formatDocumentSize(totalBytes) + (unknownSize ? ' 이상' : '');
  const visibleUploads = uploadItems.filter((item) => matches(item.file.name, item.targetCategory)
    && (type === '전체' || documentType(item.file.name) === type));
  const zipScope = checked.size ? '선택' : filtered ? '검색 결과' : '전체';

  useEffect(() => () => active.current?.abort(), []);

  const resetList = () => {
    setChecked(new Set());
    setZipError('');
    setLimit(pageSize);
    list.current?.scrollTo(0, 0);
  };
  const resetFilters = () => { setQuery(''); setType('전체'); resetList(); };
  const downloadZip = async () => {
    if (active.current || !targets.length || selectionChanged || error || loading) return;
    const controller = new AbortController();
    active.current = controller;
    setProgress({ done: 0, total: targets.length });
    setZipError('');
    try {
      const blob = await createDocumentArchive(targets, downloadDocumentBlob, {
        signal: controller.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      controller.signal.throwIfAborted();
      const date = new Date().toLocaleDateString('sv-SE');
      saveDocumentBlob(blob, `${selectedCategory}_${zipScope}_${targets.length}건_${date}.zip`);
    } catch (failure) {
      if (!controller.signal.aborted) setZipError(failure instanceof Error ? failure.message : 'ZIP을 만들지 못했습니다.');
    } finally {
      active.current = null;
      setProgress(null);
    }
  };

  return <section aria-label="공유 문서함" className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto text-[var(--portal-ink)] [&_button:enabled]:cursor-pointer sm:gap-5 [@media(max-height:640px)]:block"
    onDragOver={(event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setIsDragOver(true);
    }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragOver(false); }}
    onDrop={(event) => {
      event.preventDefault();
      setIsDragOver(false);
      const entries = Array.from(event.dataTransfer.files);
      if (entries.length) { resetFilters(); void onUpload(entries); }
    }}>
    {isDragOver && <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-[var(--portal-accent)] bg-teal-50/95 p-6 text-center font-semibold text-teal-900">
      <FilePlus size={36} /><p className="break-all">‘{destination}’에 파일 업로드</p>
    </div>}
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 [@media(max-height:640px)]:mb-3">
      <div className="flex min-w-0 flex-auto items-center gap-2 sm:flex-1 sm:gap-3">
        <FolderOpen size={25} className="hidden w-8 shrink-0 text-[var(--portal-accent)] md:block" />
        <h2 id={all ? undefined : destinationId} title={selectedCategory} className="line-clamp-2 min-w-0 break-all text-xl font-bold tracking-tight sm:text-2xl">{all ? '전체 문서' : selectedCategory}</h2>
        {onRename && <button type="button" aria-label="분류 이름 변경" title="분류 이름 변경" onClick={() => setRenaming(true)}
          className="-mx-1 shrink-0 rounded-lg p-2 text-[var(--portal-muted)] transition-colors hover:bg-white hover:text-[var(--portal-accent)] focus-visible:outline-[var(--portal-accent)]">
          <Pencil size={16} />
        </button>}
        <p className="shrink-0 text-xs font-medium text-[var(--portal-muted)] sm:text-sm">
          {loading && !folder.length ? '문서 확인 중…' : error && !folder.length ? '목록 확인 필요' : `문서 ${folder.length.toLocaleString('ko-KR')}개`}
          {all && <span id={destinationId} className="ml-2 border-l border-[var(--portal-line)] pl-2">업로드 위치 <strong>{destination}</strong></span>}
        </p>
      </div>
      <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
        <button type="button" aria-label="문서 새로고침" title="문서 새로고침" className={secondary} disabled={loading} onClick={() => void onRefresh()}><RefreshCw size={16} className={loading ? 'motion-safe:animate-spin' : ''} /></button>
        {progress ? <button type="button" className={secondary + ' flex-1 sm:flex-none'} onClick={() => active.current?.abort()} aria-label="ZIP 취소">
          <span role="status">{progress.done === progress.total ? '압축 중' : `${progress.done}/${progress.total}`}</span><X size={15} />
        </button> : <button type="button" onClick={() => void downloadZip()} disabled={!targets.length || selectionChanged || !!error || loading}
          className={secondary + ' flex-1 sm:flex-none'} aria-label={`${zipScope} ${targets.length}개 ZIP 다운로드`} title={`${zipScope} ${targets.length}개 · ${sizeLabel}`}>
          <Archive size={17} /><span>{checked.size ? '선택' : filtered ? '결과' : '전체'} ZIP</span>
        </button>}
        <label title={`${destination}에 파일 업로드`} className={`${button} flex-1 bg-[var(--portal-accent)] text-white shadow-sm hover:bg-teal-900 focus-within:ring-2 focus-within:ring-[var(--portal-accent)] focus-within:ring-offset-2 sm:flex-none sm:px-5 ${library.uploading || error || loading ? 'cursor-wait opacity-60' : 'cursor-pointer'}`}>
          {library.uploading ? <LoaderCircle size={17} className="motion-safe:animate-spin" /> : <Upload size={17} />}
          <span>{library.uploading ? '전송 중' : '업로드'}</span>
          <input aria-label="파일 업로드" aria-describedby={destinationId} type="file" className="sr-only" multiple disabled={library.uploading || !!error || loading}
            onChange={(event) => {
              const entries = Array.from(event.target.files ?? []);
              event.target.value = '';
              if (entries.length) { resetFilters(); void onUpload(entries); }
            }} />
        </label>
      </div>
    </header>

    {selectionChanged && <div role="alert" className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      선택한 문서의 목록이 달라졌습니다. 다시 선택해 주세요.
      <button type="button" className="shrink-0 font-bold underline" onClick={resetList}>선택 해제</button>
    </div>}
    {(error || zipError) && <div role="alert" className="flex shrink-0 items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
      <CircleAlert size={18} className="shrink-0" /><span className="min-w-0 flex-1 break-all">{error || zipError} {error && files.length ? '마지막으로 확인한 목록입니다.' : ''}</span>
      <button type="button" className="shrink-0 font-bold underline" onClick={() => error ? void onRefresh() : setZipError('')}>{error ? '다시 시도' : '닫기'}</button>
    </div>}

    <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-[var(--portal-line)] bg-white">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3 sm:gap-3 sm:px-5 sm:pt-5">
        <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-[var(--portal-line)] bg-[var(--portal-paper)] px-3 focus-within:border-[var(--portal-accent)] focus-within:bg-white focus-within:ring-2 focus-within:ring-teal-100">
          <Search size={18} className="shrink-0 text-[var(--portal-muted)]" />
          <input ref={input} aria-label="파일명 검색" placeholder="파일명, 분류, 담당자 검색" className="min-w-0 flex-1 bg-transparent text-sm font-medium outline-none placeholder:text-[var(--portal-muted)]"
            value={query} onChange={(event) => { setQuery(event.target.value); resetList(); }}
            onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { setQuery(''); resetList(); } }} />
          {query && <button aria-label="문서 검색어 지우기" className="text-slate-600" onClick={() => { setQuery(''); resetList(); input.current?.focus(); }}><X size={17} /></button>}
        </div>
        <label className="relative flex h-11 shrink-0 items-center rounded-xl border border-[var(--portal-line)] focus-within:border-[var(--portal-accent)] focus-within:ring-2 focus-within:ring-teal-100">
          <ArrowDownWideNarrow size={16} className="pointer-events-none absolute left-3 hidden text-slate-500 sm:block" />
          <select aria-label="문서 정렬" value={order} onChange={(event) => { setOrder(event.target.value as DocumentOrder); list.current?.scrollTo(0, 0); }} className="h-full cursor-pointer rounded-xl px-1 text-sm font-medium outline-none sm:pr-2 sm:pl-9">
            <option value="recent">최신순</option><option value="old">오래된순</option><option value="name">이름순</option><option value="size">큰 용량순</option>
          </select>
        </label>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-5 sm:py-4">
        <div role="group" aria-label="파일 형식" className="grid w-full grid-cols-3 gap-1.5 min-[360px]:grid-cols-4 sm:flex sm:w-auto sm:flex-wrap">
          {documentTypes.map((item) => <button key={item} type="button" aria-pressed={type === item}
            onClick={() => { if (type !== item) { setType(item); resetList(); } }}
            className={`flex min-h-8 cursor-pointer flex-wrap items-center justify-center gap-x-1.5 rounded-lg px-1 text-[13px] transition-colors first:col-span-3 focus-visible:outline-[var(--portal-accent)] min-[360px]:first:col-span-2 sm:px-3 sm:text-sm ${type === item ? 'bg-(--portal-soft) font-bold text-teal-900' : 'font-medium text-[var(--portal-muted)] hover:bg-slate-100 hover:text-[var(--portal-ink)]'}`}>
            {item}{!!counts.get(item) && <span className="tabular-nums">{counts.get(item)}</span>}
          </button>)}
        </div>
        {results.length > 0 && <span className="hidden text-xs font-medium text-(--portal-muted) 2xl:inline">파일명을 누르면 미리보기가 열립니다</span>}
        <div className="flex w-full items-center justify-between gap-3 text-xs sm:w-auto sm:text-sm">
          {results.length > 0 && <label className="flex cursor-pointer items-center gap-2 font-medium">
            <input type="checkbox" className="size-4 cursor-pointer accent-[var(--portal-accent)]" checked={selection.length === results.length}
              ref={(node) => { if (node) node.indeterminate = selection.length > 0 && selection.length < results.length; }}
              onChange={(event) => setChecked(event.target.checked ? new Set(results.map((item) => item.id)) : new Set())} />
            {filtered ? '결과 전체 선택' : '전체 선택'}
          </label>}
          <span role="status" className={selection.length ? 'font-bold text-[var(--portal-accent)]' : 'text-[var(--portal-muted)]'}>
            {selection.length ? `${selection.length}개 선택` : `${results.length}개`} · {sizeLabel}
          </span>
        </div>
      </div>
      <div ref={list} className="custom-scrollbar min-h-0 flex-1 overflow-y-auto md:scroll-pt-12 overscroll-contain rounded-b-2xl border-t border-[var(--portal-line)] bg-[var(--portal-paper)] [@media(max-height:640px)]:overflow-visible">
        {(!loading && !error || results.length > 0 || visibleUploads.length > 0) ? <>
          <DocumentLibrary {...library} onPreview={file => onPreview(file, results)} files={results.slice(0, limit)} allFiles={files} uploadItems={visibleUploads} selectedCategory={selectedCategory}
            selection={{ checked, toggle: (id) => setChecked((current) => {
              const next = new Set(current);
              if (next.has(id)) next.delete(id); else next.add(id);
              return next;
            }) }} />
          {results.length > limit && <button className="w-full py-4 text-sm font-semibold text-[var(--portal-accent)] hover:bg-teal-50" onClick={() => setLimit(limit + pageSize)}>문서 더 보기 ({limit} / {results.length})</button>}
          {!results.length && filtered && <button className="mx-auto mb-6 block rounded-lg bg-teal-100 px-4 py-2 text-sm font-semibold text-teal-900" onClick={resetFilters}>검색 조건 초기화</button>}
        </> : loading && <p role="status" className="p-8 text-center text-sm text-slate-600">문서를 불러오는 중…</p>}
      </div>
    </div>
    {renaming && onRename && <RenameCategoryDialog name={selectedCategory} onRename={onRename} onClose={() => setRenaming(false)} />}
  </section>;
}
