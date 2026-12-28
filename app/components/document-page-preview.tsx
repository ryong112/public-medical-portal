'use client';

import { useEffect, useRef, useState } from 'react';
import { AlignLeft, FileText, LoaderCircle } from 'lucide-react';
import { INVALID_FORMAT, PREVIEW_LIMIT, PROTECTED_FILE } from '@/lib/document-preview';
import { PreviewControls } from './document-preview-controls';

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
}

interface ImagePreviewProps {
  name: string;
  onError: (message: string) => void;
  source?: string;
  bytes?: Uint8Array;
  format?: 'hwp' | 'tiff';
}

export function DocumentPagePreview({ name, onError, source, bytes, format }: ImagePreviewProps) {
  const [page, setPage] = useState<PageImage | null>(source ? { source, count: 0, index: 0 } : null);
  const [index, setIndex] = useState(0);
  const [reading, setReading] = useState(false);
  const [textZoom, setTextZoom] = useState(1);
  const [fit, setFit] = useState<'page' | 'width' | 'none'>(bytes ? 'width' : 'page');
  const [zoom, setZoom] = useState<number | null>(null);
  const [naturalWidth, setNaturalWidth] = useState(0);
  const image = useRef<HTMLImageElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const worker = useRef<Worker | null>(null);

  useEffect(() => {
    if (!bytes) return;
    const failure = '뷰어를 시작할 수 없습니다. 최신 브라우저에서 다시 열어 주세요.';
    let reader: Worker;
    let imageUrl: string | undefined;
    try {
      reader = format === 'tiff' ? new Worker('/tiff-preview.worker.js') : new Worker('/hancom-preview.worker.mjs', { type: 'module' });
    } catch {
      onError(failure);
      return;
    }
    worker.current = reader;
    reader.onerror = (error) => {
      error.preventDefault();
      onError(failure);
    };
    reader.onmessage = ({ data }: MessageEvent<PageImage & { error?: string; image?: Blob }>) => {
      if (data.error) {
        onError(data.error === 'encrypted' ? PROTECTED_FILE : data.error === 'limit' ? PREVIEW_LIMIT : INVALID_FORMAT);
      } else {
        if (imageUrl) URL.revokeObjectURL(imageUrl);
        imageUrl = data.image ? URL.createObjectURL(data.image) : undefined;
        setPage({ index: data.index, count: data.count, text: data.text, source: imageUrl ?? data.source });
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
      worker.current = null;
    };
  }, [bytes, format, onError]);

  const loading = page?.index !== index;
  useEffect(() => {
    if (!loading) return;
    const timeout = window.setTimeout(() => onError('문서를 여는 데 시간이 오래 걸립니다. 원본을 다운로드해 주세요.'), 45000);
    return () => window.clearTimeout(timeout);
  }, [loading, onError]);

  const textMode = reading && Boolean(page?.text);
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
      {page && <PreviewControls index={index} count={page.count} label="쪽" zoom={textMode ? textZoom : zoom} fit={fit} textMode={textMode}
        onPage={next => {
          if (loading) return;
          setIndex(next);
          worker.current?.postMessage({ index: next });
        }}
        onZoom={changeZoom} onFit={() => {
          if (textMode) setTextZoom(1);
          else { setFit(fit === 'page' ? 'width' : 'page'); setZoom(null); }
        }}>
        {page.text && <button type="button" onClick={() => { setReading(!reading); frame.current?.scrollTo(0, 0); }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 text-xs hover:bg-slate-100">
          {reading ? <><FileText size={15} />원본 보기</> : <><AlignLeft size={15} />본문 보기</>}
        </button>}
      </PreviewControls>}
      <div className="relative min-h-0 flex-1 bg-slate-200/75">
        <div ref={frame} tabIndex={0} className="absolute inset-0 flex overflow-auto p-2 outline-offset-[-3px] sm:p-4">
          {textMode && <section aria-label="한글 문서 본문" className="mx-auto min-h-full w-full max-w-3xl self-start rounded-lg bg-white p-5 leading-[1.85] whitespace-pre-wrap text-slate-800 shadow-sm [overflow-wrap:anywhere] sm:p-9"
            style={{ fontSize: 17 * textZoom }}>{page?.text}</section>}
          {page && !textMode && (
            // Browser image mode disables scripts and external resources in the generated page.
            // eslint-disable-next-line @next/next/no-img-element
            <img ref={image} alt={bytes ? name + ' ' + (index + 1) + '쪽' : name} src={page.source}
              onLoad={event => setNaturalWidth(event.currentTarget.naturalWidth)}
              onError={() => onError('이미지를 표시하지 못했습니다. 다운로드하여 확인해 주세요.')}
              className={'m-auto shrink-0 shadow-sm ' + (bytes ? 'bg-white ' : '') +
                (fit === 'page' ? 'max-h-full max-w-full' : fit === 'width' ? 'w-full' : 'max-w-none')}
              style={zoom ? { width: naturalWidth * zoom } : undefined} />
          )}
        </div>
        {loading && <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-100/95 text-sm font-semibold text-slate-600">
          <LoaderCircle size={20} className="motion-safe:animate-spin" />{format === 'tiff' ? '스캔 문서를 여는 중…' : '한글 문서를 여는 중…'}
        </div>}
      </div>
    </>
  );
}
