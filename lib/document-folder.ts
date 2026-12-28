export type DocumentCategory = { id: number; name: string; order_index: number };

export function validateCategoryName(value: string, categories: readonly DocumentCategory[], exceptId?: number) {
  const name = value.trim();
  if (!name || name.length > 200 || /\p{Cc}/u.test(name)) throw new Error('분류 이름은 1~200자로 입력해 주세요.');
  if (name === '전체') throw new Error('‘전체’는 전체 문서 보기에서 사용하는 이름입니다. 다른 이름을 입력해 주세요.');
  const key = (text: string) => text.trim().normalize('NFC').toLocaleLowerCase('ko-KR');
  if (categories.some((category) => category.id !== exceptId && key(category.name) === key(name))) {
    throw new Error('같은 이름의 분류가 이미 있습니다.');
  }
  return name;
}

export function folderDocuments<T extends { category?: string | null }>(files: T[], name: string) {
  // The rename RPC also links files by the exact stored name, including year and suffix.
  return name === '전체' ? files : files.filter((file) => file.category === name);
}

export const documentTypes = ['전체', '한글', 'PDF', '엑셀', 'PPT', '이미지', '기타'] as const;
export type DocumentType = typeof documentTypes[number];
export type DocumentOrder = 'recent' | 'old' | 'name' | 'size';

export function documentType(name: string): Exclude<DocumentType, '전체'> {
  const extension = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  switch (extension) {
    case 'hwp': case 'hwpx': return '한글';
    case 'pdf': return 'PDF';
    case 'xls': case 'xlsx': case 'xlsm': case 'csv': case 'tsv': return '엑셀';
    case 'ppt': case 'pptx': case 'pptm':
    case 'pps': case 'ppsx': case 'ppsm': return 'PPT';
    case 'png': case 'jpg': case 'jpeg': case 'webp': case 'gif': case 'heic': case 'heif':
    case 'tif': case 'tiff': case 'avif': case 'bmp': return '이미지';
    default: return '기타';
  }
}

export function documentMatches(query: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/[\s._-]+/gu, '');
  const parts = query.trim().split(/\s+/u).map(normalize).filter(Boolean);
  return (...values: string[]) => {
    if (parts.length === 0) return true;
    const text = values.map(normalize).join(' ');
    return parts.every((part) => text.includes(part));
  };
}

const compareNames = new Intl.Collator('ko-KR', { numeric: true, sensitivity: 'base' });
type Sortable = { name: string; size?: number | null; created_at?: string | null };
export function sortDocuments<T extends Sortable>(files: T[], order: DocumentOrder) {
  const time = (file: T) => Date.parse(file.created_at || '');
  return [...files].sort((a, b) => {
    if (order === 'name') return compareNames.compare(a.name, b.name);
    if (order === 'size') return (b.size ?? -1) - (a.size ?? -1);
    const left = time(a), right = time(b);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return Number(Number.isFinite(right)) - Number(Number.isFinite(left));
    return order === 'recent' ? right - left : left - right;
  });
}

export function saveDocumentBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
