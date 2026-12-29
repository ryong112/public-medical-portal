'use client';

import { useRef, useState } from 'react';
import { Download, History, Upload, X } from 'lucide-react';
import type { DocumentFile } from './document-library';
import { downloadDocumentBlob } from '@/lib/document-access';
import { saveDocumentBlob } from '@/lib/document-folder';
import { documentStates, readVersions, type DocumentVersion } from '@/lib/document-versions';

type Props = {
  file: DocumentFile;
  disabled: boolean;
  state: DocumentFile['document_state'];
  onState: (value: DocumentFile['document_state']) => void;
  next: File | DocumentVersion | null;
  onNext: (next: File | DocumentVersion | null) => void;
};

export default function DocumentRevisions({ file, disabled, state, onState, next, onNext }: Props) {
  const [history, setHistory] = useState<DocumentVersion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const extension = file.name.match(/\.[^.]+$/u)?.[0];
  const choose = (value: File | DocumentVersion | null) => {
    setError('');
    if (input.current) input.current.value = '';
    if (value instanceof File && (!value.size || (value.name.match(/\.[^.]+$/u)?.[0]?.toLowerCase() ?? '') !== (extension?.toLowerCase() ?? ''))) {
      setError('파일 내용과 확장자(' + (extension ?? '없음') + ')를 확인해 주세요.');
      return;
    }
    onNext(value);
    onState(value ? 'draft' : file.document_state);
  };
  const load = async (version?: DocumentVersion) => {
    setBusy(true);
    setError('');
    try {
      if (version) saveDocumentBlob(await downloadDocumentBlob(version.url), version.name);
      else setHistory(await readVersions(file.id));
    } catch { setError('이전 버전을 불러오지 못했습니다. 연결을 확인해 주세요.'); }
    finally { setBusy(false); }
  };
  return <fieldset className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3" disabled={disabled || busy}>
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm font-bold text-slate-800">문서 상태 · v{file.version_no}</span>
      <button type="button" onClick={() => input.current?.click()} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-teal-200 bg-white px-2 text-xs font-bold text-teal-800 hover:bg-teal-50">
        <Upload size={15} />새 버전 선택
      </button>
      <input ref={input} hidden type="file" accept={extension} aria-label="새 버전 파일" onChange={e => choose(e.target.files?.[0] ?? null)} />
    </div>
    <div className="grid grid-cols-4 gap-1" role="group" aria-label="문서 상태">
      {([null,'draft','review','final'] as const).map(value =>
        <button key={value ?? 'none'} type="button" aria-pressed={(state ?? null) === value} onClick={() => onState(value)}
          className="min-h-9 rounded-lg bg-white text-xs font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-teal-50 aria-pressed:bg-teal-800 aria-pressed:text-white">
          {value ? documentStates[value] : '미지정'}
        </button>)}
    </div>
    {next && <div className="flex items-center gap-1 text-sm font-bold text-teal-900">
      <span className="min-w-0 flex-1 break-all">{next instanceof File ? next.name : 'v' + next.version_no + ' 복원'} → v{(file.version_no ?? 1) + 1}</span>
      <button type="button" aria-label="버전 변경 취소" className="p-1" onClick={() => choose(null)}><X size={17} /></button>
    </div>}
    <p className="text-xs leading-5 text-slate-600">{next ? '변경 저장을 누르면 기존 파일을 보관하고 새 버전을 연결합니다.' : '새 버전을 올려도 문서 이름과 연결된 일정은 유지됩니다.'}</p>
    {(file.version_no ?? 1) > 1 && <button type="button" className="flex min-h-8 items-center gap-1 text-xs font-semibold text-teal-800" onClick={() => history ? setHistory(null) : void load()}>
      <History size={14} />이전 버전 {busy ? '불러오는 중…' : history ? '접기' : '보기'}
    </button>}
    {history && <ul className="max-h-44 divide-y divide-slate-200 overflow-auto">
      {history.map(version => <li key={version.version_no} className="flex items-center gap-2 py-1.5 text-xs text-slate-700">
        <span className="min-w-0 flex-1"><strong>v{version.version_no} {version.document_state && documentStates[version.document_state]}</strong> · {new Date(version.replaced_at).toLocaleDateString('ko-KR')}
          <span className="block truncate" title={version.name}>{version.name}</span></span>
        <button type="button" className="p-2" aria-label={'v' + version.version_no + ' 다운로드'} onClick={() => void load(version)}><Download size={16} /></button>
        <button type="button" className="rounded-lg bg-white px-2 py-2 font-bold text-teal-800" onClick={() => choose(version)}>복원</button>
      </li>)}
    </ul>}
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </fieldset>;
}
