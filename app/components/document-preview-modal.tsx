'use client';

import { documentStates } from '@/lib/document-versions';

import { useEffect, useId, useState } from 'react';
import { ArrowUpRight, CalendarDays, ChevronLeft, ChevronRight, Download, FileText, LoaderCircle, X } from 'lucide-react';
import { type DocumentFile, formatDocumentSize, getDocumentPreviewKind, useDocumentDialog } from './document-library';
import { downloadDocumentBlob } from '@/lib/document-access';
import {
  type ArchiveEntry, checkHancomFile, decodeKoreanText, getVerifiedDocumentMime,
  INVALID_FORMAT, MAX_PREVIEW_BYTES, PREVIEW_LIMIT, readArchiveDirectory,
} from '@/lib/document-preview';
import { DocumentPagePreview } from './document-page-preview';
import { DocumentOfficePreview } from './document-office-preview';

interface DocumentPreviewModalProps {
  file: DocumentFile | null;
  group?: readonly DocumentFile[];
  onSelect: (file: DocumentFile) => void;
  onClose: () => void;
  onDownload: (file: DocumentFile) => void;
  relatedSchedules?: readonly { id: number; date: string; title: string }[];
  onOpenSchedule?: (id: number) => void;
}

function decodeHeic(blob: Blob, signal: AbortSignal) {
  return new Promise<Blob>((resolve, reject) => {
    const worker = new Worker('/heic-preview.worker.mjs', { type: 'module' });
    const abort = () => finish();
    const timeout = window.setTimeout(abort, 30000);
    function finish(image?: Blob, error?: string) {
      signal.removeEventListener('abort', abort);
      clearTimeout(timeout);
      worker.terminate();
      if (image) resolve(image);
      else reject(new Error(error === 'limit' ? PREVIEW_LIMIT : 'HEIC 사진을 열지 못했습니다. 원본을 다운로드해 주세요.'));
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => { event.preventDefault(); finish(); };
    worker.onmessage = ({ data }) => finish(data.image, data.error);
    worker.postMessage(blob);
  });
}

type Preview =
  | { kind: 'image' | 'media'; url: string; mime: string }
  | { kind: 'hwp' | 'tiff' | 'ppt' | 'document' | 'pdf'; bytes: Uint8Array }
  | { kind: 'text'; value: string }
  | { kind: 'archive'; files: ArchiveEntry[] };

function PreviewContent({ file, onDownload }: Pick<DocumentPreviewModalProps, 'onDownload'> & { file: DocumentFile }) {
  const kind = getDocumentPreviewKind(file);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!kind) return;
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | null = null;
    const load = async () => {
      if (file.size && file.size > MAX_PREVIEW_BYTES) throw new Error('50 MB보다 큰 문서는 다운로드하여 확인해 주세요.');
      const blob = await downloadDocumentBlob(file.url, signal, MAX_PREVIEW_BYTES);
      if (signal.aborted) return;
      if (!blob.size) throw new Error('내용이 없는 파일입니다.');
      const extension = file.name.split('.').pop()!.toLowerCase();
      if (kind === 'image' || kind === 'media') {
        const header = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
        const mime = getVerifiedDocumentMime(header, extension);
        if (!mime) throw new Error(INVALID_FORMAT);
        if (signal.aborted) return;
        const displayBlob = mime === 'image/heic' ? await decodeHeic(blob, signal) : new Blob([blob], { type: mime });
        if (signal.aborted) return;
        objectUrl = URL.createObjectURL(displayBlob);
        setPreview({ kind, url: objectUrl, mime });
        return;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (signal.aborted) return;
      if (kind === 'text' || extension === 'csv' || extension === 'tsv') {
        if (bytes.length > 4 * 1024 * 1024) throw new Error(PREVIEW_LIMIT);
        const value = decodeKoreanText(bytes);
        setPreview(kind === 'text' ? { kind, value } : { kind: 'document', bytes: new TextEncoder().encode(value) });
      } else if (kind === 'archive') {
        setPreview({ kind, files: readArchiveDirectory(bytes) });
      } else {
        if (kind === 'pdf' && !getVerifiedDocumentMime(bytes, extension)) throw new Error(INVALID_FORMAT);
        if (kind === 'hwp') checkHancomFile(bytes, extension);
        setPreview({ kind: extension === 'tiff' || extension === 'tif' ? 'tiff' : kind, bytes });
      }
    };
    void load().catch(failure => {
      if (!signal.aborted) setError(failure instanceof Error && /[가-힣]/.test(failure.message) ? failure.message : '미리보기를 불러오지 못했습니다. 다운로드하여 확인해 주세요.');
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.name, file.size, file.url, kind]);

  if (!kind || error) return (
    <div className="flex flex-1 flex-col items-center justify-center overflow-auto bg-slate-50 px-5 py-8 text-center">
      <FileText size={38} className="mb-4 shrink-0 text-slate-400" />
      <p role={error ? 'alert' : undefined} className="max-w-lg text-sm font-semibold leading-relaxed text-slate-700">{error || '이 형식은 미리보기를 지원하지 않습니다. 원본 파일을 다운로드해 주세요.'}</p>
      <p className="mt-2 text-xs text-slate-500">문서는 외부 변환 서비스로 전송하지 않습니다.</p>
      <button type="button" onClick={() => onDownload(file)} className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[var(--portal-accent)] px-5 py-3 text-sm font-bold text-white"><Download size={16} />다운로드</button>
    </div>
  );
  if (!preview) return <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 text-sm font-semibold text-slate-500"><LoaderCircle className="motion-safe:animate-spin text-[var(--portal-accent)]" size={30} /><span>미리보기를 불러오는 중…</span></div>;
  switch (preview.kind) {
    case 'hwp':
    case 'ppt':
    case 'tiff': return <DocumentPagePreview name={file.name} bytes={preview.bytes} format={preview.kind} onError={setError} />;
    case 'image': return <DocumentPagePreview name={file.name} source={preview.url} onError={setError} />;
    case 'pdf':
    case 'document': return <DocumentOfficePreview name={file.name} bytes={preview.bytes} onError={setError} />;
    case 'text': return <pre tabIndex={0} className="flex-1 overflow-auto bg-slate-50 p-5 text-sm leading-7 whitespace-pre-wrap text-slate-800 [overflow-wrap:anywhere] sm:p-8">{preview.value}</pre>;
    case 'media': {
      const props = { src: preview.url, controls: true, onError: () => setError('이 브라우저에서 재생할 수 없는 형식입니다. 원본을 다운로드해 주세요.') };
      return <div className="flex min-h-0 flex-1 items-center justify-center bg-slate-900 p-3">
        {preview.mime.startsWith('video/') ? <video {...props} className="max-h-full max-w-full" /> : <audio {...props} className="w-full max-w-xl" />}
      </div>;
    }
    case 'archive': return <section className="flex-1 overflow-auto bg-slate-50 p-5 text-sm text-slate-800 sm:px-10">
      <h3 className="mb-3 font-bold">압축 파일 안의 문서 {preview.files.length.toLocaleString('ko-KR')}개</h3>
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">{preview.files.map((entry, index) =>
        <li key={index} className="flex items-center justify-between gap-4 px-4 py-3"><bdi className="break-all">{entry.name}</bdi><span className="shrink-0 text-xs tabular-nums text-slate-600">{formatDocumentSize(entry.size)}</span></li>)}</ul>
    </section>;
  }
}

function PreviewDialog({ file, group, onSelect, onClose, onDownload, relatedSchedules, onOpenSchedule }: Omit<DocumentPreviewModalProps, 'file'> & { file: DocumentFile }) {
  const dialog = useDocumentDialog(onClose);
  const id = useId();
  const [showRelated, setShowRelated] = useState(false);
  const position = group?.findIndex(item => item.id === file.id) ?? -1;
  const changeFile = (index: number) => {
    const next = group?.[index];
    if (!group || !next) return;
    // The clicked arrow can become disabled at the end of the list.
    // Keep focus inside the dialog so Escape and Tab still work there.
    if (index === 0 || index === group.length - 1) dialog.current?.focus();
    setShowRelated(false);
    onSelect(next);
  };
  return (
    <div className="fixed inset-0 z-[310] flex items-center justify-center bg-slate-950/70 p-2 backdrop-blur-sm sm:p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} className="flex h-[94dvh] max-h-[1280px] w-full max-w-7xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl outline-none">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-3 sm:gap-4 sm:px-5">
          <div className="min-w-0 flex-1" aria-live="polite" aria-atomic="true">
            <h2 id={`${id}-title`} className="truncate text-sm font-bold text-slate-900 sm:text-base" title={file.name}>{file.name}</h2>
            <p className="mt-0.5 truncate text-xs text-slate-500">{file.document_state && documentStates[file.document_state] + ' · '}{file.version_no && file.version_no > 1 ? 'v' + file.version_no + ' · ' : ''}{file.category || '미분류'} · {formatDocumentSize(file.size)}</p>
          </div>
          {group && group.length > 1 && position !== -1 && (
            <nav aria-label="문서 이동" className="order-3 flex w-full shrink-0 items-center justify-center gap-2 text-xs font-semibold tabular-nums text-slate-600 sm:order-none sm:w-auto">
              <button type="button" disabled={position === 0} onClick={() => changeFile(position - 1)} title={group[position - 1]?.name}
                className="inline-flex h-8 items-center gap-1 rounded-md px-1.5 hover:bg-slate-100 disabled:opacity-40"><ChevronLeft size={15} />이전 파일</button>
              <span>{position + 1} / {group.length}</span>
              <button type="button" disabled={position === group.length - 1} onClick={() => changeFile(position + 1)} title={group[position + 1]?.name}
                className="inline-flex h-8 items-center gap-1 rounded-md px-1.5 hover:bg-slate-100 disabled:opacity-40">다음 파일<ChevronRight size={15} /></button>
            </nav>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => onDownload(file)} aria-label={`${file.name} 다운로드`} className="inline-flex items-center gap-2 rounded-lg bg-teal-50 p-2.5 text-xs font-bold text-[var(--portal-accent)] hover:bg-teal-100"><Download size={17} /><span className="hidden sm:inline">다운로드</span></button>
            <button type="button" onClick={onClose} aria-label="미리보기 닫기" className="rounded-lg bg-slate-100 p-2.5 text-slate-600 hover:bg-slate-200"><X size={18} /></button>
          </div>
        </header>
        <PreviewContent key={`${file.id}:${file.url}:${file.name}:${file.size}`} file={file} onDownload={onDownload} />
        {relatedSchedules && relatedSchedules.length > 0 && onOpenSchedule && <footer className="shrink-0 border-t border-slate-200 bg-white px-4 py-2 sm:px-6">
          <button type="button" aria-expanded={showRelated} aria-controls={`${id}-schedules`} onClick={() => setShowRelated(!showRelated)} className="flex min-h-10 w-full items-center gap-2 rounded-lg text-left text-sm font-bold text-blue-800 hover:text-blue-600 focus-visible:ring-2 focus-visible:ring-blue-500">
            <CalendarDays size={17} aria-hidden="true" /> 연결된 일정 <span className="rounded-md bg-blue-50 px-1.5 text-xs text-blue-800">{relatedSchedules.length}건</span>
            <span className="ml-auto text-xs text-slate-600">{showRelated ? '접기' : '보기'}</span>
          </button>
          {showRelated && <ul id={`${id}-schedules`} className="max-h-32 space-y-1 overflow-auto pb-1">
            {relatedSchedules.map((schedule) => <li key={schedule.id}><button type="button" onClick={() => onOpenSchedule(schedule.id)} className="flex min-h-10 w-full items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-left text-sm font-semibold text-slate-900 hover:bg-blue-50"><span className="min-w-0 flex-1 break-words">{schedule.title}</span><time className="shrink-0 text-xs text-slate-600">{schedule.date}</time><ArrowUpRight size={14} aria-hidden="true" /></button></li>)}
          </ul>}
        </footer>}
      </section>
    </div>
  );
}

export default function DocumentPreviewModal({ file, ...props }: DocumentPreviewModalProps) {
  return file ? <PreviewDialog file={file} {...props} /> : null;
}
