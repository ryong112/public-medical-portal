'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, LoaderCircle, Search } from 'lucide-react';
import type { DocumentInfo, DocumentViewer, SearchResult, ViewerClient, ViewerState } from '@zrimo/viewer';
import { INVALID_FORMAT, MAX_PREVIEW_BYTES, PREVIEW_LIMIT, PROTECTED_FILE } from '@/lib/document-preview';
import { controlClass, PreviewControls } from './document-preview-controls';

function describeFailure(error: unknown) {
  const code = (error as { code?: string })?.code;
  if (code === 'encrypted-document' || /password|encrypted/i.test(String(error))) return PROTECTED_FILE;
  if (code === 'resource-limit') return PREVIEW_LIMIT;
  if (code === 'invalid-file' || code === 'unsupported-format') return INVALID_FORMAT;
  return '이 문서의 미리보기를 만들지 못했습니다. 원본을 다운로드해 주세요.';
}

function DocumentSearch({ viewer }: { viewer: DocumentViewer }) {
  const [result, setResult] = useState<SearchResult | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const move = async (back: boolean) => {
    if (busy || !query.trim()) return;
    setBusy(true);
    try {
      setResult(result ? (back ? viewer.searchPrevious() : viewer.searchNext()) : await viewer.search(query.trim()));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form role="search" aria-label="문서 안에서 찾기" className="flex max-w-full items-center rounded-md border border-slate-200 bg-white pl-2 text-xs"
      onSubmit={event => { event.preventDefault(); void move(false); }}>
      <Search size={14} className="text-slate-500" />
      <input type="search" className="mx-1.5 h-7 w-28 min-w-0 font-medium" placeholder="문서 안에서 찾기" aria-label="문서 안에서 찾기"
        value={query} readOnly={busy} maxLength={128} onChange={event => {
          setQuery(event.target.value);
          setResult(null);
          setFailed(false);
          viewer.clearSearch();
        }} />
      <span role="status" className="shrink-0 text-slate-500">
        {busy ? '검색 중' : failed ? '검색 불가' : result ? (result.matches.length ? (result.activeIndex + 1) + '/' + result.matches.length : '결과 없음') : ''}
      </span>
      <button type="button" aria-label="이전 검색 결과" className={controlClass} disabled={!result?.matches.length || busy} onClick={() => void move(true)}><ChevronUp size={14} /></button>
      <button type="submit" aria-label="다음 검색 결과" className={controlClass} disabled={!query.trim() || busy}><ChevronDown size={14} /></button>
    </form>
  );
}

interface OfficePreviewProps {
  bytes: Uint8Array;
  name: string;
  onError: (message: string) => void;
}

export function DocumentOfficePreview({ bytes, name, onError }: OfficePreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<{ viewer: DocumentViewer; info: DocumentInfo } | null>(null);
  const [view, setView] = useState<ViewerState | null>(null);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const controller = new AbortController();
    const { signal } = controller;
    let client: ViewerClient | undefined;
    let resize: ResizeObserver | undefined;
    const open = async () => {
      const runtime = await import('@zrimo/viewer');
      if (signal.aborted) return;
      const fileName = name.replace(/\.pps$/i, '.ppt').replace(/\.ppsm$/i, '.pptm');
      const expected = runtime.formatFromFileName(fileName);
      if (!expected || expected === 'svg' || runtime.detectFormat(bytes, { fileName }).format !== expected) {
        onError(INVALID_FORMAT);
        return;
      }
      const assetBaseUrl = new URL('/preview-runtime/zrimo/', window.location.origin);
      client = runtime.ViewerClient.create({
        assetBaseUrl,
        adapters: [runtime.createOfficeAdapter(), runtime.createPdfAdapter(), runtime.createCsvAdapter()],
        fontPolicy: { mode: 'offline' },
        fetch(input, init) {
          const url = new URL(input instanceof Request ? input.url : input, assetBaseUrl);
          if (!url.href.startsWith(assetBaseUrl.href)) throw new Error('External viewer resource');
          return fetch(url, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
        },
        limits: {
          maxInputBytes: MAX_PREVIEW_BYTES, maxExpandedOfficeBytes: 180 * 1024 * 1024,
          maxZipEntryBytes: MAX_PREVIEW_BYTES, maxDocumentUnits: 2000,
          maxDecodedPixels: 32000000, maxCsvCells: 250000, maxOperationMs: 30000,
        },
      });
      const sheet = /^(xls|csv|tsv)/.test(expected);
      const slide = expected.startsWith('pp');
      const viewer = client.createViewer({
        container, ui: false, fit: sheet ? 'none' : slide ? 'page' : 'width',
        layout: slide ? 'single' : 'continuous', overscan: 1,
      });
      viewer.on('statechange', state => { if (!signal.aborted && state.status === 'ready') setView(state); });
      viewer.on('error', error => { if (!signal.aborted) onError(describeFailure(error)); });
      await viewer.load(bytes, { fileName, signal });
      if (signal.aborted) return;
      // The toolbar, linked schedules and screen rotation can all change available space.
      resize = new ResizeObserver(() => {
        if (!signal.aborted && viewer.state.fit !== 'none') viewer.setFit(viewer.state.fit);
      });
      resize.observe(container);
      setView(viewer.state);
      setCurrent({ viewer, info: viewer.getDocumentInfo() });
    };
    void open().catch(error => { if (!signal.aborted) onError(describeFailure(error)); });
    return () => {
      resize?.disconnect();
      controller.abort();
      void client?.destroy().catch(() => undefined);
    };
  }, [bytes, name, onError]);

  const { viewer, info } = current ?? {};
  return (
    <>
      {view && viewer && info && (
        <PreviewControls index={view.pageIndex} count={view.pageCount} fit={view.fit} zoom={view.zoom} sheets={info.sheetNames}
          label={info.unit === 'sheet' ? '시트' : info.unit === 'slide' ? '슬라이드' : '쪽'}
          onPage={i => info.unit === 'sheet' ? viewer.setSheet(i) : viewer.goToPage(i)}
          onZoom={direction => direction === 1 ? viewer.zoomIn() : viewer.zoomOut()}
          onFit={() => info.unit === 'sheet' ? viewer.setZoom(1) : viewer.setFit(view.fit === 'width' ? 'page' : 'width')}>
          {info.capabilities?.search && <DocumentSearch viewer={viewer} />}
        </PreviewControls>
      )}
      <div className="relative min-h-0 flex-1 bg-slate-100">
        <div ref={host} className="absolute inset-0" role="region" aria-label={name + ' 미리보기'} />
        {!current && <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-100 text-sm font-semibold text-slate-600">
          <LoaderCircle className="motion-safe:animate-spin" size={20} />문서를 여는 중…
        </div>}
      </div>
      {info?.warnings?.some(warning => warning.code === 'fidelity-degraded' || warning.code === 'unsupported-feature') &&
        <p className="px-2 py-1.5 text-center text-xs text-slate-600">일부 서식이나 기능은 원본과 다르게 보일 수 있습니다.</p>}
    </>
  );
}
