const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const MAX_DETAIL_BYTES = 1024 * 1024;

/** Keep the main photo intact. This extra view makes short notes near cell borders larger in review. */
export function getWhiteboardReviewCrop(width: number, height: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2200 || height < 1000) return null;
  const top = Math.floor(height * 0.38);
  const sourceHeight = height - top;
  const scale = Math.min(1, 2800 / Math.max(width, sourceHeight));
  return { top, sourceHeight, width: Math.round(width * scale), height: Math.round(sourceHeight * scale) };
}

export function getWhiteboardReviewDetailBudget(photoBytes: number) {
  return Math.max(0, Math.min(MAX_DETAIL_BYTES, MAX_PHOTO_BYTES - photoBytes));
}
