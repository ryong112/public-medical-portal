const retryableStatuses = new Set([408, 500, 502, 503, 504]);
const retryDelays = [500, 1000];
const wait = (milliseconds: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  signal?.throwIfAborted();
  const onAbort = () => {
    clearTimeout(timer);
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, milliseconds);
  signal?.addEventListener('abort', onAbort, { once: true });
});

export const PHOTO_MODEL_BUDGET_MS = 78_000;
const PHOTO_INITIAL_BUDGET_MS = 55_000;
const PHOTO_REVIEW_BUDGET_MS = 27_000;
const PHOTO_MINIMUM_REVIEW_MS = 9_000;

/** Both model stages share an absolute deadline; a late review is best-effort. */
export function photoPhaseDeadline(overallDeadline: number, phase: 'initial' | 'review', now: number): number | null {
  const minimum = phase === 'review' ? PHOTO_MINIMUM_REVIEW_MS : 1;
  if (overallDeadline - now < minimum) return null;
  return Math.min(overallDeadline, now + (phase === 'review' ? PHOTO_REVIEW_BUDGET_MS : PHOTO_INITIAL_BUDGET_MS));
}

export const isPhotoBase64 = (value: string): boolean =>
  value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(value);

const MAX_REVIEW_DETAIL_BYTES = 1024 * 1024;
/** The optional detail is a bounded JPEG crop of the original, never a separate analysis. */
export function getPhotoReviewDetail(value: unknown, primaryLength: number, maxCombinedLength: number): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/9j/')
    || value.length + primaryLength > maxCombinedLength
    || value.length > Math.ceil(MAX_REVIEW_DETAIL_BYTES / 3) * 4
    || !isPhotoBase64(value)) return undefined;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return value.length * 3 / 4 - padding <= MAX_REVIEW_DETAIL_BYTES ? value : undefined;
}

interface PhotoRetryPolicy {
  maxRetries?: number;
  canStartRetry?: (delayMs: number) => boolean;
}

// Retry only transient HTTP failures within the caller's original deadline.
// Rate limits and configuration errors must remain visible to the caller.
export const fetchWithPhotoRetry = async (
  input: RequestInfo | URL,
  init: RequestInit,
  fetcher: typeof fetch = fetch,
  pause: (milliseconds: number, signal?: AbortSignal | null) => Promise<void> = wait,
  policy: PhotoRetryPolicy = {},
): Promise<Response> => {
  for (let attempt = 0; ; attempt += 1) {
    init.signal?.throwIfAborted();
    const response = await fetcher(input, init);
    const delay = retryDelays[attempt];
    if (!retryableStatuses.has(response.status) || delay === undefined
      || attempt >= (policy.maxRetries ?? retryDelays.length)
      || policy.canStartRetry?.(delay) === false) return response;

    // This response will not be returned or read; release its connection first.
    if (response.body) void response.body.cancel().catch(() => undefined);
    init.signal?.throwIfAborted();
    await pause(delay, init.signal);
    init.signal?.throwIfAborted();
  }
};
