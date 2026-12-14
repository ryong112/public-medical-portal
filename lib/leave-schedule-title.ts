interface LeaveTitleMember {
  id: string;
  display_name: string;
}

/** Calendar presentation only. Older titles may already have one or more explicit labels. */
export function formatCalendarLeaveTitle(title: string, typeLabel: string) {
  const body = title.trim().replace(/^(?:(?:휴가|연차|(?:오전|오후)\s*반차|(?:(?:오전|오후)\s*)?조퇴|외출)\s*[)）:：·\-–—]\s*)+/u, '');
  return body && body !== typeLabel ? `${typeLabel} · ${body}` : typeLabel;
}

interface LeaveScheduleTitleInput {
  scheduleType: string;
  absenceType: string;
  manualTitle: string;
  ownerMemberId: string | null;
  ownerName: string;
  attendeeMemberIds: readonly string[];
  members: readonly LeaveTitleMember[];
  autoEnabled: boolean;
}

/** Selection IDs choose people. Existing free text never creates an identity. */
export function getLeaveScheduleTitle(input: LeaveScheduleTitleInput) {
  const manual = { title: input.manualTitle.trim(), displayTitle: input.manualTitle, automatic: false };
  if (input.scheduleType !== 'leave' || !input.autoEnabled) return manual;

  const membersById = new Map(input.members.map((member) => [member.id, member]));
  const names = input.ownerMemberId
    ? [membersById.get(input.ownerMemberId)?.display_name ?? input.ownerName]
    : input.attendeeMemberIds.map((id) => membersById.get(id)?.display_name ?? '');
  const personTitle = [...new Set(names.map((name) => name.trim()).filter(Boolean))].join(', ');
  if (!personTitle) return manual;

  const prefix = ['early', 'early_am', 'early_pm'].includes(input.absenceType) ? '조퇴' : input.absenceType === 'outing' ? '외출' : '휴가';
  return {
    // Calendar/detail formatters add their own prefix. Store just the names.
    title: personTitle,
    displayTitle: `${prefix}) ${personTitle}`,
    automatic: true,
  };
}
