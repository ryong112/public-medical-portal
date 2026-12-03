export type AnnualLeavePart = 'full' | 'am' | 'pm';

export const ANNUAL_LEAVE_PRESETS = {
  full: { label: '연차', prefix: '휴가', start_time: '09:00', end_time: '18:00' },
  am: { label: '오전반차', prefix: '오전반차', start_time: '09:00', end_time: '12:00' },
  pm: { label: '오후반차', prefix: '오후반차', start_time: '13:00', end_time: '18:00' },
} as const satisfies Record<AnnualLeavePart, { label: string; prefix: string; start_time: string; end_time: string }>;

// Require a complete leading label and an explicit separator. A person's name,
// an ordinary sentence, or an occurrence later in the title is not a part flag.
const halfDayPrefix = /^\s*(오전|오후)\s*반차\s*[)）:：·\-‐‑‒–—−]\s*/u;
const annualCaptionPrefix = /^\s*(?:휴가|연차)\s*[)）]\s*/u;

export function getHalfDayPart(title: string): 'am' | 'pm' | null {
  const match = typeof title === 'string' ? halfDayPrefix.exec(title) : null;
  return match ? match[1] === '오전' ? 'am' : 'pm' : null;
}

/** Remove only explicit half-day labels; leave the remaining text unchanged. */
export function stripHalfDayPrefix(title: string): string {
  let body = typeof title === 'string' ? title.trim() : '';
  let match: RegExpExecArray | null;
  while ((match = halfDayPrefix.exec(body))) body = body.slice(match[0].length).trim();
  return body;
}

/** Half days persist one label; full annual leave persists only the title body. */
export function buildAnnualLeaveTitle(title: string, part: AnnualLeavePart): string {
  const body = stripHalfDayPrefix(stripHalfDayPrefix(title).replace(annualCaptionPrefix, ''));
  if (!body) return '';
  return part === 'full' ? body : `${ANNUAL_LEAVE_PRESETS[part].prefix}) ${body}`;
}
