export const MAX_PREVIEW_BYTES = 50 * 1024 * 1024;
export const INVALID_FORMAT = '파일 내용이 확장자와 일치하지 않거나 손상되어 미리보기를 열 수 없습니다.';
export const PREVIEW_LIMIT = '이 문서는 미리보기로 처리하기에 너무 큽니다. 원본을 다운로드해 주세요.';
export const PROTECTED_FILE = '암호가 설정된 문서는 원본을 다운로드해 열어 주세요.';

export function getVerifiedDocumentMime(bytes: Uint8Array, extension: string): string | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (extension === 'pdf' && ascii(0, 5) === '%PDF-') return 'application/pdf';
  if (['jpg', 'jpeg'].includes(extension) && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (extension === 'png' && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => bytes[index] === byte)) return 'image/png';
  if (extension === 'gif' && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (extension === 'webp' && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (extension === 'bmp' && ascii(0, 2) === 'BM') return 'image/bmp';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (extension === 'avif' && ['avif', 'avis'].includes(brand)) return 'image/avif';
    if (['heic', 'heif'].includes(extension) && ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'image/heic';
    if (extension === 'mov' && brand === 'qt  ') return 'video/quicktime';
    if (extension === 'mp4' && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash)$/.test(brand)) return 'video/mp4';
    if (extension === 'm4a' && ['M4A ', 'mp42', 'isom'].includes(brand)) return 'audio/mp4';
  }
  if (extension === 'webm' && ascii(0, 4) === '\x1a\x45\xdf\xa3') return 'video/webm';
  if (extension === 'wav' && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (extension === 'ogg' && ascii(0, 4) === 'OggS') return 'audio/ogg';
  if (extension === 'mp3' && (ascii(0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2))) return 'audio/mpeg';
  return null;
}

export function decodeKoreanText(bytes: Uint8Array): string {
  let value: string;
  try {
    const utf16 = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
    value = new TextDecoder(utf16, { fatal: true }).decode(bytes);
  } catch {
    // CP949 is common in exports from Korean Windows applications.
    value = new TextDecoder('euc-kr').decode(bytes);
  }
  if (value.includes('\0')) throw new Error(INVALID_FORMAT);
  return value;
}

export interface ArchiveEntry { name: string; size: number }

// Read only the central directory. No ZIP member is inflated, written, or opened as a URL.
export function readArchiveDirectory(bytes: Uint8Array): ArchiveEntry[] {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => data.getUint16(offset, true);
  const u32 = (offset: number) => data.getUint32(offset, true);
  let end = bytes.length - 22;
  const lowerBound = Math.max(0, end - 65535);
  while (end >= lowerBound && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < lowerBound || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10)) throw new Error(INVALID_FORMAT);
  const count = u16(end + 10);
  if (count > 5000) throw new Error(PREVIEW_LIMIT);
  let offset = u32(end + 16);
  if (offset + u32(end + 12) !== end) throw new Error(INVALID_FORMAT);
  const entries: ArchiveEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || u32(offset) !== 0x02014b50) throw new Error(INVALID_FORMAT);
    const length = u16(offset + 28);
    const next = offset + 46 + length + u16(offset + 30) + u16(offset + 32);
    if (!length || length > 4096 || next > end) throw new Error(INVALID_FORMAT);
    const name = decodeKoreanText(bytes.subarray(offset + 46, offset + 46 + length));
    if (!name.endsWith('/')) entries.push({ name, size: u32(offset + 24) });
    offset = next;
  }
  if (offset !== end) throw new Error(INVALID_FORMAT);
  return entries;
}

export function checkHancomFile(bytes: Uint8Array, extension: string) {
  if (extension === 'hwp') {
    if (![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, i) => byte === bytes[i])) throw new Error(INVALID_FORMAT);
    return;
  }
  const members = readArchiveDirectory(bytes);
  if (!members.some(({ name }) => /^Contents\/section\d+\.xml$/i.test(name))) throw new Error(INVALID_FORMAT);
  if (members.reduce((sum, entry) => sum + entry.size, 0) > 180 * 1024 * 1024) throw new Error(PREVIEW_LIMIT);
}
