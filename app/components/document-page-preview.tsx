'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlignLeft, ChevronDown, ChevronUp, FileText, LoaderCircle, Search } from 'lucide-react';
import { INVALID_FORMAT, PREVIEW_LIMIT, PROTECTED_FILE } from '@/lib/document-preview';
import { controlClass, PreviewControls } from './document-preview-controls';

// Only immutable compiled code survives closing the dialog. Each worker creates
// a separate WASM instance and owns all the bytes and state of its document.
let compiledHancom: WebAssembly.Module | undefined;
async function getHancomEngine(signal: AbortSignal) {
  if (compiledHancom) return compiledHancom;
  const response = await fetch('/preview-runtime/rhwp/rhwp_bg.wasm.gz', { signal, credentials: 'omit' });
  if (!response.ok || !response.body) throw new Error('Hancom viewer unavailable');
  // Some hosts set Content-Encoding for .gz and the browser decodes it already.
  const stream = response.headers.get('Content-Encoding')?.includes('gzip')
    ? response.body : response.body.pipeThrough(new DecompressionStream('gzip'));
  const engine = await WebAssembly.compileStreaming(new Response(stream, { headers: { 'Content-Type': 'application/wasm' } }));
  if (!signal.aborted) compiledHancom = engine;
  return engine;
}

interface PageImage {
  source: string;
  count: number;
  index: number;
  text?: string;
  aspect?: number;
  reader?: Worker;
}

interface ImagePreviewProps {
  name: string;
  onError: (message: string) => void;
  source?: string;
  bytes?: Uint8Array;
  format?: 'hwp' | 'tiff' | 'ppt';
}

function SlideSearch({ reader, index, onPage }: { reader: Worker; index: number; onPage: (i: number) => void }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const move = (back: boolean) => {
    if (busy || !query.trim()) return;
    if (!result) {
      setBusy(true);
      reader.postMessage({ query });
    } else if (result.length) {
      const pages = back ? [...result].reverse() : result;
      onPage(pages.find(page => back ? page < index : page > index) ?? pages[0]);
    }
  };
  useEffect(() => {
    const receive = ({ data }: MessageEvent<{ query?: string; matches: number[] }>) => {
      if (data.query !== query) return;
      setBusy(false);
      setResult(data.matches);
      if (data.matches.length) onPage(data.matches[0]);
    };
    reader.addEventListener('message', receive);
    return () => reader.removeEventListener('message', receive);
  }, [reader, query, onPage]);
  return (
    <form role="search" aria-label="슬라이드 찾기" className="flex max-w-full items-center rounded-md border border-slate-200 bg-white pl-2 text-xs max-sm:w-[calc(100%-7rem)]"
      onSubmit={event => { event.preventDefault(); move(false); }}>
      <Search size={14} className="text-slate-500" />
      <input type="search" className="mx-1.5 h-7 w-28 min-w-0 font-medium max-sm:flex-1" placeholder="문서 안에서 찾기" aria-label="문서 안에서 찾기"
        value={query} maxLength={128} onChange={event => { setQuery(event.target.value); setBusy(false); setResult(null); }} />
      <span role="status" className="shrink-0 text-slate-600">{busy ? '검색 중' : result && (result.length ? (result.indexOf(index) + 1 || '–') + '/' + result.length : '결과 없음')}</span>
      <button type="button" aria-label="이전 검색 결과" className={controlClass} disabled={!result?.length} onClick={() => move(true)}><ChevronUp size={16} /></button>
      <button type="submit" aria-label="다음 검색 결과" className={controlClass} disabled={!query.trim() || busy}><ChevronDown size={16} /></button>
    </form>
  );
}

export function DocumentPagePreview({ name, onError, source, bytes, format }: ImagePreviewProps) {
  const slides = format === 'ppt';
  const [page, setPage] = useState<PageImage | null>(source ? { source, count: 0, index: 0 } : null);
  const [index, setIndex] = useState(0);
  const [reading, setReading] = useState(false);
  const [textZoom, setTextZoom] = useState(1);
  const [fit, setFit] = useState<'page' | 'width' | 'none'>(bytes && !slides ? 'width' : 'page');
  const [zoom, setZoom] = useState<number | null>(null);
  const [naturalWidth, setNaturalWidth] = useState(0);
  const image = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!bytes) return;
    const failure = '뷰어를 시작할 수 없습니다. 최신 브라우저에서 다시 열어 주세요.';
    let reader: Worker;
    let imageUrl: string | undefined;
    try {
      reader = format === 'tiff' ? new Worker('/tiff-preview.worker.js')
        : new Worker(format === 'ppt' ? '/ppt-preview.worker.mjs' : '/hancom-preview.worker.mjs', { type: 'module' });
    } catch {
      onError(failure);
      return;
    }
    reader.onerror = (error) => {
      error.preventDefault();
      onError(failure);
    };
    reader.onmessage = ({ data }: MessageEvent<PageImage & { error?: string; image?: Blob }>) => {
      if ('query' in data) return;
      if (data.error) {
        onError(data.error === 'encrypted' ? PROTECTED_FILE : data.error === 'limit' ? PREVIEW_LIMIT : INVALID_FORMAT);
      } else {
        if (imageUrl) URL.revokeObjectURL(imageUrl);
        imageUrl = data.image ? URL.createObjectURL(data.image) : undefined;
        setPage({ reader, index: data.index, count: data.count, text: data.text, aspect: data.aspect, source: imageUrl ?? data.source });
        frame.current?.scrollTo(0, 0);
      }
    };
    const controller = new AbortController();
    const { signal } = controller;
    const open = async () => {
      const engine = format === 'hwp' ? await getHancomEngine(signal) : undefined;
      if (!signal.aborted) reader.postMessage({ bytes, index: 0, engine });
    };
    void open().catch(() => { if (!signal.aborted) onError(failure); });
    return () => {
      controller.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      reader.terminate();
    };
  }, [bytes, format, onError]);

  const loading = page?.index !== index;
  useEffect(() => {
    if (!loading) return;
    const timeout = window.setTimeout(() => onError('문서를 여는 데 시간이 오래 걸립니다. 원본을 다운로드해 주세요.'), 45000);
    return () => window.clearTimeout(timeout);
  }, [loading, onError]);

  const textMode = reading && Boolean(page?.text);
  const goTo = useCallback((next: number) => {
    if (loading || !page || next === index || next < 0 || next >= page.count) return;
    // A disabled navigation button drops keyboard focus at the ends of the deck.
    if (slides && (next === 0 || next === page.count - 1) &&
        document.activeElement?.matches('button[aria-label="이전 슬라이드"], button[aria-label="다음 슬라이드"]')) {
      frame.current?.focus({ preventScroll: true });
    }
    setIndex(next);
    page.reader?.postMessage({ index: next });
  }, [index, loading, page, slides]);
  useEffect(() => {
    if (!slides) return;
    const modal = frame.current?.closest<HTMLElement>('[role="dialog"]');
    const navigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable="true"]')) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      // Arrow keys scroll horizontally while a magnified slide is wider than its frame.
      if (frame.current && frame.current.scrollWidth > frame.current.clientWidth + 1) return;
      event.preventDefault();
      goTo(index + (event.key === 'ArrowLeft' ? -1 : 1));
    };
    modal?.addEventListener('keydown', navigate);
    return () => modal?.removeEventListener('keydown', navigate);
  }, [goTo, index, slides]);
  const changeZoom = (direction: number) => {
    if (textMode) {
      setTextZoom(previous => Math.max(0.75, Math.min(2.5, previous + 0.25 * direction)));
      return;
    }
    const element = image.current;
    if (!element?.naturalWidth) return;
    const scale = zoom ?? element.clientWidth / element.naturalWidth;
    setZoom(Math.max(0.25, Math.min(4, scale * Math.pow(1.25, direction))));
    setFit('none');
  };

  return (
    <>
      {page && <PreviewControls index={index} count={page.count} label={slides ? '슬라이드' : '쪽'} zoom={textMode ? textZoom : zoom} fit={fit} textMode={textMode}
        onPage={goTo}
        onZoom={changeZoom} onFit={() => {
          if (textMode) setTextZoom(1);
          else { setFit(fit === 'page' ? 'width' : 'page'); setZoom(null); }
        }}>
        {slides && page.reader && <SlideSearch reader={page.reader} index={index} onPage={goTo} />}
        {page.text && <button type="button" onClick={() => { setReading(!reading); frame.current?.scrollTo(0, 0); }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 text-xs hover:bg-slate-100">
          {reading ? <><FileText size={15} />원본 보기</> : <><AlignLeft size={15} />본문 보기</>}
        </button>}
      </PreviewControls>}
      <div className="relative min-h-0 flex-1 bg-slate-200/75">
        <div ref={frame} tabIndex={0} className="absolute inset-0 flex overflow-auto p-2 outline-offset-[-3px] sm:p-4"
          style={slides ? { containerType: 'size' } : undefined}>
          {textMode && <section aria-label={slides ? '슬라이드 본문' : '한글 문서 본문'} className="mx-auto min-h-full w-full max-w-3xl self-start rounded-lg bg-white p-5 leading-[1.85] whitespace-pre-wrap text-slate-800 shadow-sm [overflow-wrap:anywhere] sm:p-9"
            style={{ fontSize: 17 * textZoom }}>{page?.text}</section>}
          {page && !textMode && (
            // Browser image mode disables scripts and external resources in the generated page.
            // eslint-disable-next-line @next/next/no-img-element
            <img ref={image} alt={slides ? name + ' 슬라이드 ' + (index + 1) : bytes ? name + ' ' + (index + 1) + '쪽' : name} src={page.source}
              onLoad={event => setNaturalWidth(event.currentTarget.naturalWidth)}
              onError={() => onError('이미지를 표시하지 못했습니다. 다운로드하여 확인해 주세요.')}
              className={'m-auto shrink-0 shadow-sm ' + (bytes ? 'bg-white ' : '') +
                (fit === 'page' ? 'max-h-full max-w-full' : fit === 'width' ? 'w-full' : 'max-w-none')}
              style={zoom ? { width: naturalWidth * zoom } : slides && fit === 'page' && page.aspect
                ? { width: `min(100cqw, ${100 * page.aspect}cqh)` } : undefined} />
          )}
        </div>
        {loading && <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-100/95 text-sm font-semibold text-slate-600">
          <LoaderCircle size={20} className="motion-safe:animate-spin" />{slides ? '슬라이드를 여는 중…' : format === 'tiff' ? '스캔 문서를 여는 중…' : '한글 문서를 여는 중…'}
        </div>}
      </div>
    </>
  );
}
