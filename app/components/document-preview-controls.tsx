import { ChevronLeft, ChevronRight, Columns2, Minus, Plus, Scan } from 'lucide-react';
import type { ReactNode } from 'react';

interface ControlsProps {
  index: number;
  count: number;
  label: string;
  zoom: number | null;
  sheets?: readonly string[];
  textMode?: boolean;
  onPage: (index: number) => void;
  onZoom: (direction: -1 | 1) => void;
  fit: 'page' | 'width' | 'none';
  onFit: () => void;
  children?: ReactNode;
}

export const controlClass = 'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-slate-700 transition-colors hover:bg-slate-200 focus-visible:outline-teal-600 disabled:pointer-events-none disabled:opacity-30';

export function PreviewControls({ index, count, label, zoom, sheets, onPage, onZoom, fit, onFit, textMode, children }: ControlsProps) {
  const fitLabel = label === '시트' || textMode ? '원래 배율로 보기' : fit === 'width' ? '한 쪽 맞춤' : '너비 맞춤';
  return (
    <div role="group" aria-label="미리보기 도구" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-slate-200 bg-slate-50 px-2 py-1.5 text-sm font-semibold tabular-nums text-slate-700">
      {count > 0 && <div className="flex items-center gap-1">
        <button type="button" aria-label={'이전 ' + label} className={controlClass} disabled={index < 1} onClick={() => onPage(index - 1)}><ChevronLeft size={17} /></button>
        {sheets?.length ? (
          <select className="max-w-36 rounded border border-slate-300 bg-white p-1 text-xs" aria-label="시트 선택" value={index} onChange={event => onPage(Number(event.target.value))}>
            {sheets.map((name, i) => <option key={i} value={i}>{name}</option>)}
          </select>
        ) : <span aria-live="polite" className="min-w-12 text-center text-xs">
          {label === '슬라이드' && <span className="mr-1 text-slate-500 max-[360px]:sr-only">슬라이드{' '}</span>}
          {index + 1} / {count}{label !== '슬라이드' && <span className="sr-only">{label}</span>}
        </span>}
        <button type="button" aria-label={'다음 ' + label} className={controlClass} disabled={index + 1 >= count} onClick={() => onPage(index + 1)}><ChevronRight size={17} /></button>
      </div>}
      <div className="flex items-center">
        <button type="button" className={controlClass} aria-label="축소" disabled={zoom !== null && zoom <= (textMode ? 0.75 : 0.25)} onClick={() => onZoom(-1)}><Minus size={16} /></button>
        <span className="min-w-12 text-center text-xs">{zoom === null ? '맞춤' : Math.round(zoom * 100) + '%'}</span>
        <button type="button" className={controlClass} aria-label="확대" disabled={zoom !== null && zoom >= (textMode ? 2.5 : 4)} onClick={() => onZoom(1)}><Plus size={16} /></button>
        <button type="button" className={controlClass} title={fitLabel} aria-label={fitLabel} onClick={onFit}>{fit === 'width' ? <Scan size={16} /> : <Columns2 size={16} />}</button>
      </div>
      {children}
    </div>
  );
}
