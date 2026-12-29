'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { CircleAlert, Download, Eye, FileImage, FileText, FolderOpen, LoaderCircle, Pencil, Presentation, RotateCcw, Trash2, X } from 'lucide-react';
import { getDocumentListRows, type UploadItem } from '@/lib/document-upload';
import { documentType } from '@/lib/document-folder';
import { getDocumentStoragePath } from '@/lib/document-access';
import { documentStates, type DocumentVersion } from '@/lib/document-versions';
import DocumentRevisions from './document-revisions';
import TeamMemberPicker, { type TeamMember } from '@/app/components/team-member-picker';

export type DocumentFile = {
  id: number;
  name: string;
  url: string;
  size?: number | null;
  category?: string | null;
  created_at?: string | null;
  owner_member_id?: string | null;
  document_state?: 'draft' | 'review' | 'final' | null;
  version_no?: number;
}

export interface DocumentUpdateValues {
  replacement?: File | DocumentVersion;
  document_state?: DocumentFile['document_state'];
  name: string;
  category: string;
  owner_member_id?: string | null;
}

export interface DocumentLibraryProps {
  files: DocumentFile[];
  allFiles?: DocumentFile[];
  selection?: { checked: Set<number>; toggle: (id: number) => void };
  categories: string[];
  uploadItems?: UploadItem[];
  uploading?: boolean;
  selectedCategory?: string;
  searchQuery?: string;
  onRetryUpload?: (id: string) => void;
  onDismissUpload?: (id: string) => void;
  teamMembers?: TeamMember[];
  teamMembersLoading?: boolean;
  teamMembersError?: string | null;
  ownerAssignmentAvailable?: boolean;
  onDownload: (file: DocumentFile) => void;
  onDelete: (file: DocumentFile) => void;
  onUpdate: (file: DocumentFile, values: DocumentUpdateValues) => Promise<void>;
  onPreview: (file: DocumentFile) => void;
}

export function getDocumentPreviewKind(file: Pick<DocumentFile, 'name' | 'url'>) {
  if (!getDocumentStoragePath(file.url)) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (!ext) return null;
  if (ext === 'pdf') return 'pdf' as const;
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif'].includes(ext)) return 'image' as const;
  if (['hwp', 'hwpx'].includes(ext)) return 'hwp' as const;
  if (ext === 'ppt' || ext === 'pps') return 'ppt' as const;
  if (['doc', 'docx', 'docm', 'pptx', 'pptm', 'ppsx', 'ppsm', 'xls', 'xlsx', 'xlsm', 'csv', 'tsv', 'tif', 'tiff'].includes(ext)) return 'document' as const;
  if (['txt', 'md', 'log', 'json'].includes(ext)) return 'text' as const;
  if (['mp4', 'webm', 'mov', 'wav', 'mp3', 'm4a', 'ogg'].includes(ext)) return 'media' as const;
  if (ext === 'zip') return 'archive' as const;
  return null;
}

export function formatDocumentSize(size?: number | null): string {
  if (size === undefined || size === null || !Number.isFinite(size) || size < 0) return '크기 정보 없음';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(1)} GB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value?: string | null): string {
  if (!value) return '등록일 정보 없음';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '등록일 정보 없음' : date.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** Focus trapping and restoration shared by the two document dialogs. */
export function useDocumentDialog(onClose: () => void, busy = false) {
  const ref = useRef<HTMLElement>(null);
  const handlers = useRef({ onClose, busy });
  const restoreTarget = useRef<HTMLElement | null>(null);
  const restoreFrame = useRef<number | null>(null);
  useEffect(() => { handlers.current = { onClose, busy }; }, [onClose, busy]);
  useEffect(() => {
    if (restoreFrame.current !== null) window.cancelAnimationFrame(restoreFrame.current);
    // Keep the opener through React's development setup/cleanup/setup cycle.
    // A background dialog can be inert until the preview has finished unmounting.
    if (!restoreTarget.current) restoreTarget.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = ref.current;
    if (!container) return;
    const focusable = () => Array.from(container.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], audio[controls], video[controls], iframe, [tabindex="0"]')).filter((element) => element.getClientRects().length > 0);
    (focusable()[0] ?? container).focus();
    const keydown = (event: KeyboardEvent) => {
      if (container.closest('[inert]') || event.isComposing) return;
      if (event.key === 'Escape') {
        // The picker gets the first Escape; a second Escape closes the dialog.
        if (event.target instanceof Element && event.target.closest('[role="combobox"][aria-expanded="true"]')) return;
        event.preventDefault();
        event.stopPropagation();
        if (!handlers.current.busy) handlers.current.onClose();
      }
      if (event.key !== 'Tab') return;
      const targets = focusable();
      if (targets.length === 0) { event.preventDefault(); container.focus(); return; }
      const first = targets[0];
      const last = targets[targets.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === container)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === container)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      restoreFrame.current = window.requestAnimationFrame(() => {
        const previous = restoreTarget.current;
        const currentDialog = document.activeElement?.closest('dialog[open], [role="dialog"][aria-modal="true"]');
        if (currentDialog && !currentDialog.contains(previous)) return;
        if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({ preventScroll: true });
      });
    };
  }, []);
  return ref;
}

function DocumentEditor({ file, categories, teamMembers, teamMembersLoading, teamMembersError, ownerAssignmentAvailable, onUpdate, onClose }: {
  file: DocumentFile;
  categories: string[];
  teamMembers: TeamMember[];
  teamMembersLoading: boolean;
  teamMembersError?: string | null;
  ownerAssignmentAvailable: boolean;
  onUpdate: DocumentLibraryProps['onUpdate'];
  onClose: () => void;
}) {
  const lastDot = file.name.lastIndexOf('.');
  const extension = lastDot > 0 ? file.name.slice(lastDot) : '';
  const [name, setName] = useState(extension ? file.name.slice(0, lastDot) : file.name);
  const [category, setCategory] = useState(file.category ?? '');
  const [state, setState] = useState(file.document_state);
  const [next, setNext] = useState<File | DocumentVersion | null>(null);
  const [ownerMemberId, setOwnerMemberId] = useState(file.owner_member_id ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useDocumentDialog(onClose, busy);
  const id = useId();
  const options = Array.from(new Set([file.category ?? '', ...categories]));
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const baseName = name.trim();
    if (!baseName || /^[.]+$/.test(baseName) || /[\\/\x00-\x1f]/.test(baseName)) {
      setError('파일 이름을 입력해 주세요. 경로 구분자나 제어 문자는 사용할 수 없습니다.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onUpdate(file, {
        name: `${baseName}${extension}`,
        category,
        ...(next ? { replacement: next } : {}),
        ...(next || state !== file.document_state ? { document_state: state ?? null } : {}),
        ...(ownerAssignmentAvailable && ownerMemberId !== (file.owner_member_id ?? null) ? { owner_member_id: ownerMemberId } : {}),
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '변경 내용을 저장하지 못했습니다. 다시 시도해 주세요.');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[310] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} aria-busy={busy} className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl outline-none sm:p-7">
        <header className="mb-5 flex items-center justify-between gap-3"><h2 id={`${id}-title`} className="text-lg font-black text-slate-900">문서 정보 수정</h2><button type="button" disabled={busy} onClick={onClose} aria-label="문서 변경 창 닫기" className="rounded-xl bg-slate-100 p-2 text-slate-500 disabled:opacity-40"><X size={18} /></button></header>
        <p id={`${id}-description`} className="mb-5 text-xs leading-relaxed text-slate-500">{file.version_no ? '파일 이름, 분류, 담당자와 버전을 관리합니다.' : '파일 내용과 다운로드 주소는 유지됩니다. 확장자는 변경되지 않습니다.'}</p>
        <form onSubmit={(event) => void submit(event)} className="space-y-5">
          <div><label htmlFor={`${id}-name`} className="mb-2 block text-xs font-bold text-slate-700">파일 이름</label><div className="flex items-center gap-2"><input id={`${id}-name`} disabled={busy} maxLength={240} value={name} onChange={(event) => setName(event.target.value)} className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-3 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" />{extension && <span className="max-w-28 truncate rounded-lg bg-slate-100 px-2 py-2 text-xs font-bold text-slate-500" title={extension}>{extension}</span>}</div></div>
          <div><label htmlFor={`${id}-category`} className="mb-2 block text-xs font-bold text-slate-700">이동할 분류</label><select id={`${id}-category`} disabled={busy} value={category} onChange={(event) => setCategory(event.target.value)} className="w-full rounded-xl border border-slate-200 bg-white px-3 py-3 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100">{options.map((option) => <option key={option} value={option}>{option || '미분류'}</option>)}</select></div>
          {file.version_no != null && <DocumentRevisions file={file} disabled={busy} state={state} onState={setState} next={next} onNext={setNext} />}
          {ownerAssignmentAvailable && <TeamMemberPicker members={teamMembers} selectedIds={ownerMemberId ? [ownerMemberId] : []} onChange={(ids) => setOwnerMemberId(ids[0] ?? null)} multiple={false} label="문서 담당자" placeholder="담당 팀원 선택 (선택 사항)" loading={teamMembersLoading} error={teamMembersError} disabled={busy} />}
          {error && <p role="alert" className="rounded-xl bg-red-50 px-3 py-3 text-xs font-semibold text-red-600">{error}</p>}
          <footer className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={onClose} className="rounded-xl bg-slate-100 px-4 py-3 text-xs font-bold text-slate-600 disabled:opacity-40">취소</button><button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50">{busy && <LoaderCircle size={14} className="animate-spin" />}{busy ? '저장 중…' : '변경 저장'}</button></footer>
        </form>
      </section>
    </div>
  );
}

const actionButton = 'inline-grid size-10 shrink-0 place-items-center rounded-lg text-[var(--portal-muted)] transition-colors md:size-9';
const action = actionButton + ' hover:bg-[#dcedeb] hover:text-[var(--portal-accent)] focus-visible:outline-[var(--portal-accent)]';
const deleteAction = actionButton + ' hover:bg-red-50 hover:text-red-700 focus-visible:text-red-700 focus-visible:outline-red-600';

export default function DocumentLibrary({ files, selection, allFiles = files, categories, uploadItems = [], uploading = false, selectedCategory = '전체', searchQuery = '', onRetryUpload, onDismissUpload, teamMembers = [], teamMembersLoading = false, teamMembersError, ownerAssignmentAvailable = false, onDownload, onDelete, onUpdate, onPreview }: DocumentLibraryProps) {
  const [editing, setEditing] = useState<DocumentFile | null>(null);
  const rows = getDocumentListRows(files, uploadItems, selectedCategory, searchQuery, allFiles);
  const showCategory = selectedCategory === '전체';
  const actions = (file: DocumentFile) => <div className="flex items-center justify-end gap-0.5">
    {getDocumentPreviewKind(file) && <button type="button" onClick={() => onPreview(file)} title="미리보기" aria-label={`${file.name} 미리보기`} className={action}><Eye size={17} /></button>}
    <button type="button" onClick={() => onDownload(file)} title="다운로드" aria-label={`${file.name} 다운로드`} className={action}><Download size={17} /></button>
    <button type="button" onClick={() => setEditing(file)} title="문서 정보 수정" aria-label={`${file.name} 문서 정보 수정`} className={action}><Pencil size={16} /></button>
    <button type="button" onClick={() => onDelete(file)} title="삭제" aria-label={`${file.name} 삭제`} className={deleteAction}><Trash2 size={17} /></button>
  </div>;
  const owners = new Map(teamMembers.map((member) => [member.id, member]));
  const title = (file: DocumentFile) => {
    const kind = getDocumentPreviewKind(file);
    const owner = file.owner_member_id ? owners.get(file.owner_member_id) : null;
    const extension = file.name.match(/\.([a-z0-9]+)$/i)?.[1]?.toUpperCase() || 'FILE';
    const type = documentType(file.name);
    const Icon = type === 'PPT' ? Presentation : kind === 'image' ? FileImage : FileText;
    const tone = {
      '한글': 'text-blue-700', PDF: 'text-red-700', '엑셀': 'text-emerald-800',
      PPT: 'text-orange-800', '이미지': 'text-violet-700', '기타': 'text-[var(--portal-muted)]',
    }[type];
    return <div className="flex min-w-0 items-center gap-2 sm:gap-3">
      {selection && <input type="checkbox" className="size-4 shrink-0 cursor-pointer accent-[var(--portal-accent)]" checked={selection.checked.has(file.id)}
        aria-label={`${file.name} 선택`} onChange={() => selection.toggle(file.id)} />}
      <button type="button" onClick={() => onPreview(file)} className="flex min-h-9 min-w-0 items-center gap-2 rounded-md text-left transition-colors hover:text-[var(--portal-accent)] focus-visible:outline-[var(--portal-accent)] sm:gap-3" title={kind ? '미리보기' : '문서 열기'}>
        <span className={`flex w-8 shrink-0 flex-col items-center justify-center ${tone}`}><Icon size={18} /><span className="mt-0.5 max-w-9 truncate text-[10px] font-bold leading-none">{extension}</span></span>
        <span className="min-w-0">
          <span className="block break-all text-sm font-semibold lg:text-[15px]">
            {file.document_state && <span className={`mr-1.5 inline-block rounded-md px-1.5 py-0.5 align-middle text-xs font-bold ${file.document_state === 'final' ? 'bg-teal-100 text-teal-900' : file.document_state === 'review' ? 'bg-amber-100 text-amber-900' : 'bg-slate-200 text-slate-700'}`}>{documentStates[file.document_state]}</span>}
            {file.name}{(file.version_no ?? 1) > 1 && <span className="ml-1.5 text-xs font-medium text-slate-500">v{file.version_no}</span>}
          </span>
          {file.owner_member_id && <span data-document-owner={file.owner_member_id} className="mt-1 block text-xs font-medium text-slate-600" title={owner ? `@${owner.handle}` : '현재 팀원 목록에 없는 기존 담당자입니다.'}>담당 {owner?.display_name ?? '기존 담당자'}</span>}
        </span>
      </button>
    </div>;
  };
  const uploadTitle = (item: UploadItem) => <div className="flex min-w-0 items-center gap-3">
    <span className={`flex size-9 shrink-0 items-center justify-center ${item.status === 'failed' ? 'text-red-700' : 'text-[var(--portal-accent)]'}`}>
      {item.status === 'failed' ? <CircleAlert size={21} /> : <LoaderCircle size={21} className={item.status === 'queued' ? '' : 'motion-safe:animate-spin'} />}
    </span>
    <div className="min-w-0 flex-1">
      <p className="break-all text-sm font-semibold">{item.file.name}</p>
      <p role="status" className={`mt-1 text-xs ${item.status === 'failed' ? 'text-red-700' : 'text-[var(--portal-accent)]'}`}>
        {item.status === 'queued' ? '업로드 대기' : item.status === 'uploading' ? `업로드 중${item.progress === null ? '…' : ` · ${Math.round(item.progress)}%`}` : item.status === 'failed' ? item.storageUploaded ? '파일 전송 완료 · 목록 저장 실패' : '업로드 실패' : item.status === 'succeeded' ? '등록 완료 · 목록 확인 중' : '문서 목록에 반영 중…'}
      </p>
      {item.status !== 'failed' && <progress aria-label={`${item.file.name} 전송 진행률`} max={100} value={item.status === 'uploading' && item.progress !== null ? item.progress : undefined} className="mt-2 block h-1 w-full max-w-72 overflow-hidden rounded-full accent-[var(--portal-accent)]" />}
      {item.status === 'failed' && item.error && <p className="mt-1 break-words text-xs leading-relaxed text-red-600">{item.error}</p>}
    </div>
  </div>;
  const retryAction = 'inline-flex items-center gap-1.5 rounded-lg border border-[var(--portal-line)] bg-white px-2.5 py-2 text-xs font-semibold text-[var(--portal-accent)] hover:bg-teal-50 focus-visible:outline-[var(--portal-accent)] disabled:cursor-not-allowed disabled:opacity-40';
  const uploadActions = (item: UploadItem) => item.status === 'failed' ? <div className="flex flex-wrap items-center justify-end gap-1.5">
    {onRetryUpload && <button type="button" disabled={uploading} onClick={() => onRetryUpload(item.id)} aria-label={`${item.file.name} 다시 시도`} className={retryAction}><RotateCcw size={13} />재시도</button>}
    {onDismissUpload && <button type="button" onClick={() => onDismissUpload(item.id)} aria-label={`${item.file.name} 업로드 항목 닫기`} title="실패한 업로드만 목록에서 닫기" className="rounded-lg p-2 text-[var(--portal-muted)] hover:bg-slate-100 hover:text-[var(--portal-ink)] focus-visible:outline-[var(--portal-accent)]"><X size={16} /></button>}
  </div> : item.status === 'succeeded' && onRetryUpload ? <button type="button" disabled={uploading} onClick={() => onRetryUpload(item.id)} aria-label={`${item.file.name} 목록 새로고침`} className={retryAction}><RotateCcw size={13} />목록 새로고침</button> : null;

  return (
    <>
      {rows.length === 0 ? <div className="px-5 py-14 text-center">
        <FolderOpen className="mx-auto mb-3 text-[var(--portal-muted)]" size={32} />
        <p className="font-semibold">표시할 문서가 없습니다.</p>
        <p className="mt-2 text-sm text-[var(--portal-muted)]">검색어나 분류를 확인하거나 문서를 업로드해 주세요.</p>
      </div> : <>
        <div className="divide-y divide-[var(--portal-line)] md:hidden">
          {rows.map((row) => row.type === 'upload' ?
            <article key={`upload-${row.item.id}`} data-document-upload-id={row.item.id} data-upload-state={row.item.status} aria-busy={row.item.status !== 'failed'} className={`p-3 ${row.item.status === 'failed' ? 'bg-red-50/50' : 'bg-teal-50/50'}`}>
              {uploadTitle(row.item)}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 break-all text-xs text-[var(--portal-muted)]">
                <span>{showCategory && `${row.item.targetCategory || '미분류'} · `}{formatDocumentSize(row.item.file.size)}</span>
                {uploadActions(row.item)}
              </div>
            </article> :
            <article key={row.uploadId ? `upload-${row.uploadId}` : `file-${row.file.id}`} data-document-file-id={row.file.id} className={`px-3 pt-3 pb-1.5 ${selection?.checked.has(row.file.id) ? 'bg-(--portal-soft)' : ''}`}>
              {title(row.file)}
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-xs text-[var(--portal-muted)]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1">
                  {showCategory && <span className="max-w-full break-all font-semibold text-[var(--portal-ink)]">{row.file.category || '미분류'}</span>}
                  <span>{formatDate(row.file.created_at)}</span><span>{formatDocumentSize(row.file.size)}</span>
                </div>
                <div className="ml-auto">{actions(row.file)}</div>
              </div>
            </article>)}
        </div>
        <table className="hidden w-full table-fixed text-left md:table">
          <thead className="sticky top-0 z-10 bg-(--portal-wash) text-[13px] text-[var(--portal-muted)]">
            <tr>
              <th scope="col" className="px-5 py-3">문서 이름</th>
              {showCategory && <th scope="col" className="w-[18%] px-2">분류</th>}
              <th scope="col" className="w-28 px-2 lg:w-32">등록일</th>
              <th scope="col" className="w-24 px-2 text-right lg:w-28">크기</th>
              <th scope="col" className="w-44 pr-6 text-right lg:w-52">관리</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--portal-line)] text-[13px] text-[var(--portal-muted)]">
            {rows.map((row) => row.type === 'upload' ?
              <tr key={`upload-${row.item.id}`} data-document-upload-id={row.item.id} data-upload-state={row.item.status} aria-busy={row.item.status !== 'failed'} className={row.item.status === 'failed' ? 'bg-red-50/50' : 'bg-teal-50/50'}>
                <td className="px-5 py-3 text-[var(--portal-ink)]">{uploadTitle(row.item)}</td>
                {showCategory && <td className="break-all px-2">{row.item.targetCategory || '미분류'}</td>}
                <td className="px-2">—</td>
                <td className="px-2 text-right tabular-nums">{formatDocumentSize(row.item.file.size)}</td>
                <td className="py-2 pr-3 text-right">{uploadActions(row.item)}</td>
              </tr> :
              <tr key={row.uploadId ? `upload-${row.uploadId}` : `file-${row.file.id}`} data-document-file-id={row.file.id}
                className={selection?.checked.has(row.file.id) ? 'bg-(--portal-soft)' : 'transition-colors hover:bg-[#edf2fa] focus-within:bg-[#edf2fa]'}>
                <td className="px-5 py-[9px] text-[var(--portal-ink)]">{title(row.file)}</td>
                {showCategory && <td className="break-all px-2 py-2 font-medium">{row.file.category || '미분류'}</td>}
                <td className="px-2 tabular-nums">{formatDate(row.file.created_at)}</td>
                <td className="px-2 text-right tabular-nums">{formatDocumentSize(row.file.size)}</td>
                <td className="pr-3">{actions(row.file)}</td>
              </tr>)}
          </tbody>
        </table>
      </>}
      {editing && <DocumentEditor key={editing.id} file={editing} categories={categories} teamMembers={teamMembers} teamMembersLoading={teamMembersLoading} teamMembersError={teamMembersError} ownerAssignmentAvailable={ownerAssignmentAvailable} onUpdate={onUpdate} onClose={() => setEditing(null)} />}
    </>
  );
}
