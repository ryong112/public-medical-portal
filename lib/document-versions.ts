import type { DocumentFile } from '@/app/components/document-library';
import { supabase } from './supabase';
import { downloadDocumentBlob, getNewDocumentReference } from './document-access';
import { readPortalPages } from './portal-pages';
import { createDocumentUploads } from './document-upload';

export const documentStates = { draft: '초안', review: '검토 중', final: '최종본' } as const;
export type DocumentVersion = Pick<DocumentFile, 'url' | 'size' | 'name' | 'document_state'> & {
  file_id: number;
  version_no: number;
  replaced_at: string;
};

export async function readVersions(fileId?: number, signal?: AbortSignal) {
  return readPortalPages(async (from, to) => {
    let query = supabase.from('document_versions').select('*', { count: 'exact' })
      .order('file_id').order('version_no', { ascending: false }).range(from, to);
    if (fileId != null) query = query.eq('file_id', fileId);
    const { data, count, error } = await (signal ? query.abortSignal(signal) : query);
    return { count, error, data: data?.map((row: DocumentVersion) => ({
      ...row, id: row.file_id + ':' + row.version_no,
    })) ?? null };
  });
}

export async function archiveVersions(files: { id: string | number; version_no?: number }[], signal?: AbortSignal) {
  const targets = files.filter(file => (file.version_no ?? 1) > 1);
  if (!targets.length) return [];
  const ids = new Set(targets.map(file => Number(file.id)));
  const versions = (await readVersions(undefined, signal)).filter(version => ids.has(version.file_id));
  if (versions.length !== targets.reduce((n, file) => n + (file.version_no ?? 1) - 1, 0)) {
    throw new Error('문서 버전이 변경되었습니다. 목록을 새로고침해 주세요.');
  }
  return versions.map(item => ({ ...item, name: '이전본_' + item.file_id + '_v' + item.version_no + '_' + item.name }));
}

export async function uploadReplacement(file: DocumentFile, replacement: File | DocumentVersion) {
  const next = replacement instanceof File ? replacement :
    new File([await downloadDocumentBlob(replacement.url)], file.name);
  if (!next.size) throw new Error('빈 파일은 새 버전으로 등록할 수 없습니다.');
  const ext = (name: string) => name.match(/\.[^.]+$/u)?.[0].toLowerCase() ?? '';
  if (ext(next.name) !== ext(file.name)) throw new Error('기존 문서와 같은 확장자의 파일을 선택하세요.');
  const [upload] = createDocumentUploads([next], file.category ?? '');
  const { error } = await supabase.storage.from('files').upload(upload.storagePath, next, { upsert: false });
  if (error) throw new Error('새 파일 전송 실패 · ' + error.message);
  return { url: getNewDocumentReference(upload.storagePath), size: next.size };
}
