'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Download, FolderArchive, LoaderCircle, RefreshCw, Trash2, X } from 'lucide-react';
import { documentSnapshot } from '@/lib/document-archive';
import { useDocumentDialog } from './document-library';

export interface YearlyCleanupCategory {
  id: number | string;
  name: string;
  [key: string]: unknown;
}

export interface YearlyCleanupFile {
  version_no?: number;
  id: number | string;
  name: string;
  url: string;
  category?: string | null;
  size?: number | null;
  [key: string]: unknown;
}

export interface YearlyDocumentCleanupTarget {
  category: YearlyCleanupCategory;
  files: YearlyCleanupFile[];
  nextCategoryName: string;
}

interface YearlyDocumentCleanupModalProps {
  open: boolean;
  onClose: () => void;
  categories: YearlyCleanupCategory[];
  files: YearlyCleanupFile[];
  currentYear: number;
  onDownloadCategoryZip: (category: YearlyCleanupCategory, files: YearlyCleanupFile[], signal?: AbortSignal) => Promise<void>;
  onExecuteCleanup: (targets: YearlyDocumentCleanupTarget[]) => Promise<void>;
  onRefresh?: () => void | Promise<void>;
  unavailableReason?: string;
}

type DownloadStatus = { snapshot: string; state: 'loading' | 'done' | 'error' };

const meetingLabels = {
  team: '팀회의',
  minutes: '팀회의록',
  policy: '정책결정회의',
  executives: '확대간부회의',
  monthly: '월례회의',
} as const;

// A meeting number or day of the month (제26회, 26일) is not a year label.
const getNextCategoryName = (name: string, currentYear: number) => {
  const match = /(?:^|[^0-9])([0-9]{4}|[0-9]{2})(?=\s*년)/u.exec(name)
    ?? /(?:^|[\s_-])([0-9]{4}|[0-9]{2})(?!\s*(?:일|회|차|월))(?=$|[\s_-])/u.exec(name);
  if (!match) return null;
  const year = match[1];
  if ((year.length === 2 ? 2000 + Number(year) : Number(year)) !== currentYear) return null;
  const next = String(currentYear + 1).slice(-year.length);
  const offset = match.index + match[0].length - year.length;
  return name.slice(0, offset) + next + name.slice(offset + year.length);
};

const getMeetingKind = (name: string): keyof typeof meetingLabels | null => {
  if (name.includes('팀회의록')) return 'minutes';
  if (name.includes('정책결정회의')) return 'policy';
  if (name.includes('확대간부회의')) return 'executives';
  if (name.includes('월례회의')) return 'monthly';
  if (name.includes('팀회의')) return 'team';
  return null;
};

const formatTotalSize = (files: YearlyCleanupFile[]) => {
  if (files.some((file) => file.size == null || !Number.isFinite(file.size) || file.size < 0)) return '크기 미상';
  const bytes = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
  if (bytes === 0) return '0 B';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('ko-KR')}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`;
};

export default function YearlyDocumentCleanupModal({ open, ...props }: YearlyDocumentCleanupModalProps) {
  return open ? <CleanupDialog {...props} /> : null;
}

function CleanupDialog({
  onClose,
  categories,
  files,
  currentYear,
  onDownloadCategoryZip,
  onExecuteCleanup,
  onRefresh,
  unavailableReason,
}: Omit<YearlyDocumentCleanupModalProps, 'open'>) {
  const [downloadStatuses, setDownloadStatuses] = useState<Record<string, DownloadStatus>>({});
  const [confirmation, setConfirmation] = useState<{ snapshot: string; text: string } | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');
  const activeDownload = useRef<AbortController | null>(null);
  useEffect(() => () => activeDownload.current?.abort(), []);
  const dialog = useDocumentDialog(onClose, isExecuting);

  const targets = useMemo<YearlyDocumentCleanupTarget[]>(() => categories
    .flatMap((category) => {
      const nextCategoryName = getNextCategoryName(category.name, currentYear);
      if (!nextCategoryName || !getMeetingKind(category.name)) return [];
      // Folder names that differ only by year or a suffix may contain independent records.
      const categoryFiles = files.filter((file) => file.category === category.name);
      return [{ category, files: categoryFiles, nextCategoryName }];
    })
    .sort((left, right) => {
      const order: Record<keyof typeof meetingLabels, number> = { team: 0, minutes: 1, policy: 2, executives: 3, monthly: 4 };
      const leftKind = getMeetingKind(left.category.name) ?? 'team';
      const rightKind = getMeetingKind(right.category.name) ?? 'team';
      return order[leftKind] - order[rightKind] || left.category.name.localeCompare(right.category.name, 'ko-KR');
    }), [categories, currentYear, files]);

  const snapshots = useMemo(() => new Map(targets.map(({ category, files }) =>
    [category.id, JSON.stringify([category.name, documentSnapshot(files)])])), [targets]);
  const snapshot = useMemo(() => JSON.stringify(Array.from(snapshots)), [snapshots]);
  const allFiles = useMemo(() => targets.flatMap((target) => target.files), [targets]);
  const requiredConfirmation = `${currentYear}년 문서 정리`;
  const downloading = Object.values(downloadStatuses).some((status) => status.state === 'loading');
  const duplicateNames = new Set(targets.map((target) => target.category.name)).size !== targets.length;
  const blockedReason = unavailableReason || (duplicateNames ? '같은 이름의 회의 분류가 여러 개 있습니다. 분류 이름을 먼저 확인해 주세요.' : '');
  const blocked = !!blockedReason || isRefreshing || isExecuting || downloading;
  const statusOf = ({ category }: YearlyDocumentCleanupTarget) => {
    const status = downloadStatuses[String(category.id)];
    if (!status) return 'idle';
    return status.snapshot === snapshots.get(category.id) ? status.state : 'changed';
  };
  const allDownloadsComplete = targets.length > 0 && targets.every((target) => target.files.length === 0 || statusOf(target) === 'done');
  const confirmationText = confirmation?.snapshot === snapshot ? confirmation.text : '';
  const canExecute = !blocked && allDownloadsComplete && confirmationText.trim() === requiredConfirmation;

  const downloadTarget = async (target: YearlyDocumentCleanupTarget) => {
    if (blocked || activeDownload.current) return;
    const key = String(target.category.id);
    const version = snapshots.get(target.category.id);
    if (!version) return;
    const controller = new AbortController();
    activeDownload.current = controller;
    const mark = (state: DownloadStatus['state']) =>
      setDownloadStatuses((current) => ({ ...current, [key]: { state, snapshot: version } }));
    mark('loading');
    setConfirmation(null);
    setError('');
    try {
      await onDownloadCategoryZip(target.category, target.files, controller.signal);
      if (!controller.signal.aborted) mark('done');
    } catch (downloadError) {
      if (controller.signal.aborted) return;
      mark('error');
      setError(downloadError instanceof Error ? downloadError.message : `${target.category.name} ZIP 파일을 만들지 못했습니다.`);
    } finally {
      activeDownload.current = null;
    }
  };

  const refresh = async () => {
    if (!onRefresh) return;
    setConfirmation(null);
    setIsRefreshing(true);
    setError('');
    try {
      await onRefresh();
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : '문서 목록을 새로고침하지 못했습니다.');
    } finally {
      setIsRefreshing(false);
    }
  };

  const executeCleanup = async () => {
    if (!canExecute) return;
    setIsExecuting(true);
    setError('');
    try {
      await onExecuteCleanup(targets);
      onClose();
    } catch (executeError) {
      setConfirmation(null);
      setError(executeError instanceof Error ? executeError.message : '연도 문서 정리를 완료하지 못했습니다.');
      setIsExecuting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[320] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-sm md:p-6" onMouseDown={(event) => event.target === event.currentTarget && !isExecuting && onClose()}>
      <section ref={dialog} role="dialog" aria-modal="true" aria-label={`${currentYear}년 회의 문서 정리`} tabIndex={-1} className="flex max-h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4 md:px-7 md:py-5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-50 text-amber-600"><FolderArchive size={21} /></div>
            <div className="min-w-0"><h2 className="text-base font-black text-slate-900 md:text-xl">{currentYear}년 회의 문서 정리</h2><p className="mt-0.5 hidden text-xs font-semibold text-slate-600 sm:block">회의 문서를 백업하고 분류를 다음 연도로 전환합니다.</p></div>
          </div>
          <div className="flex gap-2">
            {onRefresh && <button disabled={isRefreshing || isExecuting || downloading} onClick={() => void refresh()} aria-label="새로고침" className="rounded-xl bg-slate-100 p-2 text-slate-600 hover:bg-slate-200 disabled:opacity-50"><RefreshCw size={17} className={isRefreshing ? 'animate-spin' : ''} /></button>}
            <button disabled={isExecuting} onClick={onClose} aria-label="닫기" className="rounded-xl bg-slate-100 p-2 text-slate-600 hover:bg-slate-200 disabled:opacity-50"><X size={17} /></button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-5 custom-scrollbar md:p-7">
          {blockedReason && <p role="status" className="mb-4 rounded-xl bg-amber-50 p-4 text-sm font-bold text-amber-900">{blockedReason}</p>}
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl bg-slate-50 p-3 md:p-4"><p className="text-xs font-bold text-slate-600">대상 분류</p><p className="mt-1 text-lg font-black text-slate-900 md:text-2xl">{targets.length}개</p></div>
            <div className="rounded-2xl bg-slate-50 p-3 md:p-4"><p className="text-xs font-bold text-slate-600">전체 문서</p><p className="mt-1 text-lg font-black text-slate-900 md:text-2xl">{allFiles.length}건</p></div>
            <div className="rounded-2xl bg-slate-50 p-3 md:p-4"><p className="text-xs font-bold text-slate-600">전체 용량</p><p className="mt-1 break-all text-base font-black text-slate-900 md:text-2xl">{formatTotalSize(allFiles)}</p></div>
          </div>

          <div className="mt-4 rounded-2xl border border-blue-100 bg-blue-50/60 p-4 text-sm font-medium leading-relaxed text-blue-900">
            정리를 실행하면 아래 분류에 있는 <strong>문서와 등록 기록이 모두 삭제</strong>됩니다. 분류의 위치와 고유 ID는 유지되고 이름만 {currentYear + 1}년으로 바뀝니다.
          </div>

          <div className="mt-4 space-y-3">
            {!blockedReason && targets.length === 0 && <div className="rounded-2xl bg-slate-50 py-14 text-center text-sm font-bold text-slate-600">{currentYear}년 정리 대상 회의 분류가 없습니다.</div>}
            {targets.map((target) => {
              const key = String(target.category.id);
              const status = statusOf(target);
              const kind = getMeetingKind(target.category.name);
              return (
                <article key={key} className="rounded-2xl border border-slate-200 p-4 md:p-5">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2"><span className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-bold text-slate-600">{kind ? meetingLabels[kind] : '회의'}</span><h3 className="break-all text-sm font-black text-slate-800">{target.category.name}</h3></div>
                      <p className="mt-2 text-xs font-medium text-slate-600">문서 {target.files.length}건 · {formatTotalSize(target.files)}</p>
                      <p className="mt-1 break-all text-xs font-bold text-blue-700">정리 후 {target.nextCategoryName}</p>
                      {status === 'changed' && target.files.length > 0 && <p role="status" className="mt-2 text-sm font-bold text-amber-800">문서가 변경됐습니다. ZIP을 다시 받아 주세요.</p>}
                    </div>
                    {target.files.length === 0 ? (
                      <span className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-bold text-slate-600"><Check size={14} /> 백업할 문서 없음</span>
                    ) : (
                      <button disabled={blocked} onClick={() => void downloadTarget(target)} className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${status === 'done' ? 'bg-emerald-50 text-emerald-700' : status === 'error' ? 'bg-red-50 text-red-700' : 'bg-slate-900 text-white hover:bg-black'}`}>
                        {status === 'loading' ? <LoaderCircle size={15} className="animate-spin" /> : status === 'done' ? <Check size={15} /> : <Download size={15} />}
                        {status === 'loading' ? 'ZIP 생성 중' : status === 'done' ? 'ZIP 생성 완료 · 다시 받기' : status === 'error' || status === 'changed' ? '다시 다운로드' : 'ZIP 다운로드'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          <div className="mt-5 rounded-2xl border border-red-100 bg-red-50/60 p-4 md:p-5">
            <div className="flex items-start gap-3"><AlertTriangle size={18} className="mt-0.5 shrink-0 text-red-700" /><div><h3 className="text-sm font-black text-red-800">실행 전 확인</h3><p className="mt-1 text-sm font-medium leading-relaxed text-red-800">ZIP에는 이전 버전도 포함됩니다. 내려받은 ZIP을 직접 열어 문서가 모두 저장됐는지 확인한 뒤 아래 문구를 입력해 주세요. 삭제한 문서는 이 화면에서 복원할 수 없습니다.</p></div></div>
            <label className="mt-4 block">
              <span className="mb-2 block text-sm font-bold text-slate-800">확인 문구 · {requiredConfirmation}</span>
              <input value={confirmationText} onChange={(event) => setConfirmation({ snapshot, text: event.target.value })} disabled={!allDownloadsComplete || blocked} placeholder={allDownloadsComplete ? requiredConfirmation : '먼저 ZIP을 모두 받아 주세요.'} className="w-full rounded-xl border border-red-200 bg-white px-4 py-3 text-sm font-bold text-slate-800 outline-none placeholder:text-sm placeholder:font-medium placeholder:text-slate-500 focus:border-red-400 disabled:cursor-not-allowed disabled:bg-slate-100" />
            </label>
          </div>

          {error && <p role="alert" className="mt-4 break-words rounded-xl bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{error}</p>}
        </div>

        <footer className="flex shrink-0 gap-3 border-t border-slate-100 p-4 md:px-7">
          <button disabled={isExecuting} onClick={onClose} className="flex-1 rounded-2xl bg-slate-100 py-3.5 text-sm font-black text-slate-600 hover:bg-slate-200 disabled:opacity-50">취소</button>
          <button disabled={!canExecute} onClick={() => void executeCleanup()} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-red-500 py-3.5 text-sm font-black text-white shadow-lg transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none">{isExecuting ? <LoaderCircle size={17} className="animate-spin" /> : <Trash2 size={17} />}{isExecuting ? '정리 중...' : `${currentYear}년 문서 정리 실행`}</button>
        </footer>
      </section>
    </div>
  );
}
