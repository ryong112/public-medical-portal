'use client';

import { canChooseForSchedule } from '@/lib/schedule-roster';

import { photoScheduleNeedsReview } from '@/lib/whiteboard-review';

import { useEffect, useRef, useState } from 'react';
import NextImage from 'next/image';
import DirectTimeInput from './direct-time-input';
import { AlertTriangle, Camera, Check, ImagePlus, LoaderCircle, Plus, ScanText, Trash2, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { checkWhiteboardLeavePeriod, compareWhiteboardSchedule, getPhotoExistingSchedules, getWhiteboardImportIssue, isWhiteboardDate, isWhiteboardTime } from '@/lib/whiteboard-import';
import { groupConsecutiveWhiteboardLeaves } from '@/lib/whiteboard-leave-period';
import { scheduleCategoryStyles } from '@/lib/schedule-category';
import type { AbsenceType, NewScheduleInput } from '@/app/components/schedule-form-modal';
import type { TeamMember } from '@/app/components/team-member-picker';
import { getLegacyAttendeeText, getScheduleAttendeeNames, normalizeAttendeeMemberIds } from '@/lib/schedule-team-attendees';
import { cleanWhiteboardTitle } from '@/lib/whiteboard-title';
import { getWhiteboardReviewCrop, getWhiteboardReviewDetailBudget } from '@/lib/whiteboard-photo-detail';
import { ANNUAL_LEAVE_PRESETS, buildAnnualLeaveTitle, getHalfDayPart, stripHalfDayPrefix } from '@/lib/annual-leave-part';

type ScheduleType = 'meeting' | 'business_trip' | 'internal' | 'leave' | 'unclassified';

interface WhiteboardWrapChoice {
  title: string;
  source_text: string;
  part: 'first' | 'second';
  group_key?: string;
}

interface AnalyzedSchedule {
  id: string;
  selected: boolean;
  title: string;
  date: string;
  end_date: string | null;
  start_time: string;
  end_time: string;
  schedule_type: ScheduleType;
  /** Undefined means the reviewer hasn't set urgency, so matched records keep their setting. */
  is_urgent: boolean | undefined;
  is_todo: boolean;
  absence_type: AbsenceType;
  annual_leave_part?: 'am' | 'pm';
  confidence: number;
  source_text: string;
  warnings: string[];
  requires_confirmation?: boolean;
  grouped_leave_days?: string[];
  original_title: string;
  original_schedule_type: ScheduleType;
  is_manual: boolean;
  ink_color: string;
  color_confidence: number;
  outside_photo_month: boolean;
  person_labels: string[];
  attendee_member_ids: string[];
  /** Only the trusted analysis response may suggest IDs; the live roster validates them. */
  suggested_attendee_member_ids?: string[];
  /** Observed alias/body retained when a reviewer removes a suggested binding. */
  leave_title_baseline?: string;
  leave_title_from_members?: boolean;
  attendee_baseline_ids: string[];
  existing_attendee_names: string[];
  spelling_suggestion?: string;
  wrap_choice?: WhiteboardWrapChoice;
  /** Initial cleaned fragment; edits must survive a later explicit merge. */
  wrap_title_baseline?: string;
  /** A structural merge is not evidence for a reusable spelling correction. */
  skip_correction_memory?: boolean;
}

const selectedLeaveNames = (draft: AnalyzedSchedule, members: TeamMember[]) => [...new Set(draft.attendee_member_ids
  .map((id) => members.find((member) => member.id === id)?.display_name.trim() ?? '').filter(Boolean))].join(', ');
const semanticLeaveTitle = (title: string) => /^(?:휴|휴가|연|연차|반차|오전\s*반차|오후\s*반차)$/u.test(stripHalfDayPrefix(title).trim());

/** The title is editable; only an explicit/validated selection supplies real names. */
const applyLeaveTitle = (draft: AnalyzedSchedule, members: TeamMember[]): AnalyzedSchedule => {
  if (draft.schedule_type !== 'leave') return draft;
  const part = draft.absence_type === 'annual' ? draft.annual_leave_part : undefined;
  const title = draft.leave_title_from_members
    ? selectedLeaveNames(draft, members) || draft.leave_title_baseline || draft.title
    : draft.title;
  return {
    ...draft,
    annual_leave_part: part,
    title: part ? semanticLeaveTitle(title) ? ANNUAL_LEAVE_PRESETS[part].prefix : buildAnnualLeaveTitle(title, part) : title,
    ...(part ? { start_time: ANNUAL_LEAVE_PRESETS[part].start_time, end_time: ANNUAL_LEAVE_PRESETS[part].end_time } : {}),
  };
};

interface WhiteboardWrapReview {
  id: string;
  rows: AnalyzedSchedule[];
  first?: AnalyzedSchedule;
  second?: AnalyzedSchedule;
  mergeError: string;
}

const readWrapChoice = (value: unknown): WhiteboardWrapChoice | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<WhiteboardWrapChoice>;
  if (typeof candidate.title !== 'string' || !candidate.title.trim() || candidate.title.length > 240
    || typeof candidate.source_text !== 'string' || !candidate.source_text.trim()
    || (candidate.part !== 'first' && candidate.part !== 'second')) return undefined;
  return {
    title: candidate.title.trim(), source_text: candidate.source_text,
    part: candidate.part,
    ...(typeof candidate.group_key === 'string' && candidate.group_key.trim() ? { group_key: candidate.group_key.trim().slice(0, 160) } : {}),
  };
};

/** Explicit keys may group rows; without one require an adjacent first/second pair. */
const getWrapReviews = (drafts: AnalyzedSchedule[]): WhiteboardWrapReview[] => {
  const groups = new Map<string, AnalyzedSchedule[]>();
  const assigned = new Set<string>();
  for (const [index, draft] of drafts.entries()) {
    const choice = draft.wrap_choice;
    if (!choice || assigned.has(draft.id)) continue;
    let id = `orphan:${draft.id}`;
    let rows = [draft];
    if (choice.group_key) {
      id = `group:${choice.group_key}`;
      rows = drafts.filter((row) => row.wrap_choice?.group_key === choice.group_key);
    } else {
      const next = drafts[index + 1];
      if (choice.part === 'first' && next?.wrap_choice?.part === 'second' && !next.wrap_choice.group_key
        && draft.date === next.date && choice.title === next.wrap_choice.title) {
        id = `pair:${draft.id}`;
        rows.push(next);
      }
    }
    rows.forEach((row) => assigned.add(row.id));
    groups.set(id, rows);
  }
  return [...groups].map(([id, rows]) => {
    const first = rows.find((row) => row.wrap_choice?.part === 'first');
    const second = rows.find((row) => row.wrap_choice?.part === 'second');
    let mergeError = '';
    if (rows.length !== 2 || !first || !second) mergeError = '짝이 되는 두 줄을 확인할 수 없습니다. 남은 항목을 각각 유지하거나 제외해 주세요.';
    else if (!isWhiteboardDate(first.date) || first.date !== second.date) mergeError = '날짜가 달라 합칠 수 없습니다. 같은 날짜인지 먼저 확인해 주세요.';
    else if (first.wrap_choice?.title !== second.wrap_choice?.title) mergeError = '두 줄의 합본 제안이 다릅니다. 각각 유지해 내용을 확인해 주세요.';
    else if ((first.start_time && second.start_time && first.start_time !== second.start_time)
      || (first.end_time && second.end_time && first.end_time !== second.end_time)
      || (first.end_date && second.end_date && first.end_date !== second.end_date)
      || (first.schedule_type !== 'unclassified' && second.schedule_type !== 'unclassified' && first.schedule_type !== second.schedule_type)
      || (first.schedule_type === 'leave' && second.schedule_type === 'leave' && first.absence_type !== second.absence_type)
      || (first.annual_leave_part !== second.annual_leave_part)
      || (first.is_urgent !== undefined && second.is_urgent !== undefined && first.is_urgent !== second.is_urgent)) {
      mergeError = '시간·유형 등 입력 내용이 서로 다릅니다. 내용을 맞추거나 각각 유지해 주세요.';
    }
    return { id, rows, first, second, mergeError };
  });
};

export interface ExistingWhiteboardSchedule extends NewScheduleInput {
  id: number;
}

interface WhiteboardDraftComparison {
  status: 'new' | 'duplicate' | 'changed';
  matched: ExistingWhiteboardSchedule | null;
  changedFields: string[];
  ambiguous: boolean;
  periodConflict?: 'review' | 'same-person-overlap';
}

export interface WhiteboardScheduleUpdate {
  id: number;
  values: Pick<NewScheduleInput, 'title' | 'date' | 'end_date' | 'start_time' | 'end_time' | 'schedule_type' | 'absence_type' | 'attendee_member_ids' | 'attendee_names'> & Partial<Pick<NewScheduleInput, 'is_urgent'>>;
}

export interface WhiteboardCorrectionInput {
  source_text: string;
  ai_title: string;
  corrected_title: string;
  ai_schedule_type: ScheduleType;
  corrected_schedule_type: ScheduleType;
}

interface WhiteboardImportModalProps {
  onClose: () => void;
  initialMonth?: string;
  existingSchedules: ExistingWhiteboardSchedule[];
  teamMembers?: TeamMember[];
  teamMembersAvailable?: boolean;
  teamMembersLoading?: boolean;
  teamMembersError?: string | null;
  onImport: (
    schedules: NewScheduleInput[], updates: WhiteboardScheduleUpdate[], corrections: WhiteboardCorrectionInput[],
    onPartialSave: (inserted: boolean, updatedIds: number[]) => void,
  ) => Promise<void>;
}

const scheduleTypes: Array<{ value: ScheduleType; label: string }> = [
  { value: 'meeting', label: '회의' },
  { value: 'business_trip', label: '출장' },
  { value: 'internal', label: '내부일정' },
  { value: 'leave', label: '휴가·조퇴·외출' },
  { value: 'unclassified', label: '미분류' },
];

// These are photographed pen colors, separate from the calendar display palette.
const inkColors: Record<string, { label: string; style: string }> = {
  red: { label: '빨강 필기', style: 'bg-red-50 text-red-700 ring-red-200' },
  purple: { label: '보라 필기', style: 'bg-violet-50 text-violet-700 ring-violet-200' },
  green: { label: '초록 · 출장', style: 'bg-green-50 text-green-700 ring-green-200' },
  blue: { label: '파랑 · 내부일정', style: 'bg-blue-50 text-blue-700 ring-blue-200' },
  cyan: { label: '하늘·파랑 · 내부일정', style: 'bg-blue-50 text-blue-700 ring-blue-200' },
  teal: { label: '청록 · 색상 확인 필요', style: 'bg-slate-100 text-slate-700 ring-slate-200' },
  orange: { label: '주황 · 휴가', style: 'bg-orange-50 text-orange-700 ring-orange-200' },
  unknown: { label: '필기 색상 확인 필요', style: 'bg-slate-100 text-slate-600 ring-slate-200' },
};

const currentMonthKey = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' }).format(new Date());

const formatBytes = (bytes: number) => {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
};

const loadImage = (file: File) => new Promise<HTMLImageElement>((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
  image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('브라우저에서 이미지를 변환할 수 없습니다.')); };
  image.src = url;
});

const compressImage = async (file: File) => {
  if (file.size > 25 * 1024 * 1024) throw new Error('25MB 이하의 사진을 선택해 주십시오.');
  if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && file.size <= 12 * 1024 * 1024) return file;

  try {
    const image = await loadImage(file);
    const maxDimension = 3600;
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('사진을 변환하지 못했습니다.');
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('사진을 압축하지 못했습니다.')), 'image/jpeg', 0.95);
    });
    if (blob.size > 12 * 1024 * 1024) throw new Error('분석용 사진이 너무 큽니다. 화이트보드 영역만 촬영해 주십시오.');
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'whiteboard'}-compressed.jpg`, { type: 'image/jpeg' });
  } catch (error) {
    const supportedOriginal = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'].includes(file.type);
    if (supportedOriginal && file.size <= 12 * 1024 * 1024) return file;
    throw error;
  }
};

const fileToBase64 = (file: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const result = typeof reader.result === 'string' ? reader.result : '';
    resolve(result.includes(',') ? result.split(',')[1] : result);
  };
  reader.onerror = () => reject(new Error('사진을 읽지 못했습니다.'));
  reader.readAsDataURL(file);
});

const readReviewDetail = async (photo: File) => {
  const budget = getWhiteboardReviewDetailBudget(photo.size);
  if (budget < 96 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) return undefined;
  try {
    const image = await loadImage(photo);
    const crop = getWhiteboardReviewCrop(image.naturalWidth, image.naturalHeight);
    if (!crop) return undefined;
    const canvas = document.createElement('canvas');
    canvas.width = crop.width;
    canvas.height = crop.height;
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.imageSmoothingQuality = 'high';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, crop.width, crop.height);
    context.drawImage(image, 0, crop.top, image.naturalWidth, crop.sourceHeight, 0, 0, crop.width, crop.height);
    for (const quality of [0.92, 0.8]) {
      const detail = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (detail?.type === 'image/jpeg' && detail.size > 0 && detail.size <= budget) return await fileToBase64(detail);
    }
  } catch {
    // The original remains usable even if the browser cannot generate the optional detail.
  }
  return undefined;
};

export default function WhiteboardImportModal({ onClose, initialMonth, existingSchedules, onImport, teamMembers = [], teamMembersAvailable = false, teamMembersLoading = false, teamMembersError }: WhiteboardImportModalProps) {
  const analysisController = useRef<AbortController | null>(null);
  const [invalidId, setInvalidId] = useState('');
  const invalidRow = useRef<HTMLDivElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addedTitleRef = useRef<HTMLInputElement>(null);
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [analysisFile, setAnalysisFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [drafts, setDrafts] = useState<AnalyzedSchedule[]>([]);
  const [hasAnalyzed, setHasAnalyzed] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [reviewFilter, setReviewFilter] = useState<'all' | 'needs-review' | WhiteboardDraftComparison['status']>('all');
  const [targetMonth, setTargetMonth] = useState(initialMonth || currentMonthKey());
  const [photoMonths, setPhotoMonths] = useState<string[]>([]);
  const [analysisWarnings, setAnalysisWarnings] = useState<string[]>([]);
  const [addedDraftId, setAddedDraftId] = useState('');
  const [isPreparing, setIsPreparing] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  useEffect(() => {
    if (!addedDraftId) return;
    addedTitleRef.current?.focus({ preventScroll: true });
    addedTitleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [addedDraftId]);

  useEffect(() => () => analysisController.current?.abort(), []);
  useEffect(() => {
    if (invalidId) invalidRow.current?.focus();
  }, [invalidId]);

  const photoExistingSchedules = getPhotoExistingSchedules(existingSchedules, drafts.map((draft) => draft.date));
  const selectable = teamMembers.filter(canChooseForSchedule);
  const knownNames = selectable.map((member) => member.display_name);
  const normalizeComparableTitle = (value: string) => value.normalize('NFKC').replace(/^(?:회의|출장|내부일정|휴가|연차|조퇴|외출)\s*[)）]\s*/u, '').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('ko-KR');
  const inheritedInactiveLeave = (draft: AnalyzedSchedule, schedules = photoExistingSchedules) => {
    if (draft.schedule_type !== 'leave' || draft.annual_leave_part || getHalfDayPart(draft.title) || draft.suggested_attendee_member_ids?.length) return null;
    const retained = draft.attendee_baseline_ids.filter((id) => draft.attendee_member_ids.includes(id)
      && !teamMembers.some((member) => member.id === id && member.active !== false));
    if (!retained.length) return null;
    const namedObservation = cleanWhiteboardTitle(draft.original_title, { personLabels: draft.person_labels, knownNames }).removedNames.length > 0
      || draft.person_labels.some((name) => Boolean(name) && draft.source_text.includes(name));
    if (!namedObservation) return null;
    const matches = schedules.filter((row) => row.schedule_type === 'leave' && row.date === draft.date
      && (row.absence_type ?? 'annual') === draft.absence_type && !getHalfDayPart(row.title)
      && retained.every((id) => row.attendee_member_ids?.includes(id))
      && (normalizeComparableTitle(row.title) === normalizeComparableTitle(draft.source_text)
        || normalizeComparableTitle(row.title) === normalizeComparableTitle(draft.original_title)));
    return matches.length === 1 ? matches[0] : null;
  };
  const compareSchedule = (draft: AnalyzedSchedule, schedules = photoExistingSchedules, preserveAttendees = false): WhiteboardDraftComparison => {
    const comparable = { ...draft, attendee_member_ids: teamMembersAvailable && (!preserveAttendees || Boolean(draft.suggested_attendee_member_ids?.length)) ? draft.attendee_member_ids : undefined };
    if (draft.grouped_leave_days?.length && draft.schedule_type === 'leave') {
      const overlap = checkWhiteboardLeavePeriod(comparable, existingSchedules);
      if (overlap?.kind === 'duplicate') return { status: 'duplicate', matched: overlap.matched, changedFields: [], ambiguous: false };
      return { status: 'new', matched: null, changedFields: [], ambiguous: false, periodConflict: overlap?.kind };
    }
    if (draft.schedule_type === 'leave') {
      const historical = inheritedInactiveLeave(draft, schedules);
      if (historical) {
        // A retained historical ID cannot be inserted anew. One exact named
        // source may still edit its original full-day record explicitly.
        const comparison = compareWhiteboardSchedule(comparable, [{ ...historical, title: draft.title, attendee_member_ids: draft.attendee_member_ids }]);
        const participantChanged = JSON.stringify([...new Set(historical.attendee_member_ids ?? [])].sort()) !== JSON.stringify([...new Set(draft.attendee_member_ids)].sort());
        const titleChanged = normalizeComparableTitle(historical.title) !== normalizeComparableTitle(draft.title);
        const changedFields = [...(titleChanged ? ['일정 제목'] : []), ...comparison.changedFields, ...(participantChanged ? ['참석 팀원'] : [])];
        return { status: changedFields.length ? 'changed' : 'duplicate', matched: historical, changedFields, ambiguous: false };
      }
      // Verified IDs use the shared person/part matcher directly. Legacy full
      // memos may retain an old binding only through one exact named source,
      // never through a generic cleaned word such as "휴가".
      if (draft.attendee_member_ids.length) return { ...compareWhiteboardSchedule(comparable, schedules), ambiguous: false };
      const namedObservation = cleanWhiteboardTitle(draft.original_title, { personLabels: draft.person_labels, knownNames }).removedNames.length > 0
        || draft.person_labels.some((name) => Boolean(name) && draft.source_text.includes(name));
      const exactSource = schedules.filter((row) => row.schedule_type === 'leave' && row.date === draft.date && (
        normalizeComparableTitle(row.title) === normalizeComparableTitle(draft.source_text)
        || normalizeComparableTitle(row.title) === normalizeComparableTitle(draft.original_title)
      ));
      if (namedObservation && exactSource.length === 1 && !draft.annual_leave_part && !getHalfDayPart(exactSource[0].title)) {
        const original = exactSource[0];
        const comparison = compareWhiteboardSchedule(comparable, [{ ...original, title: draft.title }]);
        const titleChanged = normalizeComparableTitle(original.title) !== normalizeComparableTitle(draft.title);
        return { ...comparison, matched: comparison.matched ? original : null,
          status: comparison.matched && titleChanged ? 'changed' : comparison.status,
          changedFields: titleChanged ? ['일정 제목', ...comparison.changedFields] : comparison.changedFields, ambiguous: false };
      }
      const candidates = schedules.filter((row) => !row.attendee_member_ids?.length && !row.owner_member_id);
      const comparison = compareWhiteboardSchedule(comparable, candidates);
      const ambiguous = !comparison.matched && schedules.some((row) => row.date === draft.date
        && (row.attendee_member_ids?.length || row.owner_member_id)
        && normalizeComparableTitle(row.title) === normalizeComparableTitle(draft.title));
      return { ...comparison, ambiguous };
    }
    const originalTitleNames = cleanWhiteboardTitle(draft.original_title, { personLabels: draft.person_labels, knownNames }).removedNames;
    const photographedPeople = draft.person_labels.length > 0 || originalTitleNames.length > 0 || cleanWhiteboardTitle(draft.source_text, { knownNames }).removedNames.length > 0;
    const direct = schedules.filter((schedule) => schedule.date === draft.date && (
      normalizeComparableTitle(schedule.title) === normalizeComparableTitle(draft.source_text)
      || ((!photographedPeople || originalTitleNames.length > 0) && normalizeComparableTitle(schedule.title) === normalizeComparableTitle(draft.original_title))
    ));
    const projected = (direct.length ? direct : schedules).map((schedule) => ({ ...schedule, title: cleanWhiteboardTitle(schedule.title, { knownNames, personLabels: draft.person_labels }).title }));
    const matches = projected.filter((schedule) => schedule.date === draft.date && normalizeComparableTitle(schedule.title) === normalizeComparableTitle(draft.title));
    // Removing names must not accidentally pick one of several legacy rows.
    if (direct.length !== 1 && (matches.length > 1 || (photographedPeople && matches.some((schedule) => schedule.attendee_member_ids?.length)))) return { status: 'new' as const, matched: null, changedFields: [], ambiguous: true };
    const comparison = compareWhiteboardSchedule(comparable, projected);
    const original = schedules.find((schedule) => schedule.id === comparison.matched?.id) ?? null;
    const titleChanged = original && normalizeComparableTitle(original.title) !== normalizeComparableTitle(draft.title);
    return { ...comparison, matched: original, status: comparison.matched && titleChanged ? 'changed' as const : comparison.status, changedFields: titleChanged ? ['일정 제목', ...comparison.changedFields] : comparison.changedFields, ambiguous: false };
  };
  const busy = isPreparing || isAnalyzing || isSaving;
  const wrapReviews = getWrapReviews(drafts);
  // A comparison normalizes existing titles and attendees. Reuse it across
  // the filters, cards and save action for this exact set of drafts.
  const comparisons = new Map(drafts.map((draft) => [draft, compareSchedule(draft)]));
  const comparisonOf = (draft: AnalyzedSchedule) => comparisons.get(draft)!;
  const actionableCount = drafts.filter((draft) => draft.selected && !draft.wrap_choice && comparisonOf(draft).status !== 'duplicate').length;
  const needsReview = (draft: AnalyzedSchedule) => {
    if (!isWhiteboardTime(draft.start_time) || !isWhiteboardTime(draft.end_time)) return true;
    const comparison = comparisonOf(draft);
    return Boolean(draft.wrap_choice || draft.spelling_suggestion || comparison.periodConflict || comparison.ambiguous)
      || photoScheduleNeedsReview(draft, comparison.status);
  };
  const reviewCount = drafts.filter(needsReview).length;
  const visibleDrafts = reviewFilter === 'all' ? drafts : drafts.filter((draft) =>
    draft.id === editingId || (reviewFilter === 'needs-review' ? needsReview(draft) : comparisonOf(draft).status === reviewFilter));

  const chooseFilter = (filter: typeof reviewFilter) => {
    setEditingId('');
    setReviewFilter(filter);
  };
  const clearError = () => {
    setInvalidId('');
    setError('');
  };
  const showIssue = (draft: AnalyzedSchedule, message: string) => {
    chooseFilter('all');
    setError(message);
    setInvalidId(draft.id);
    if (invalidId === draft.id) invalidRow.current?.focus();
  };

  const selectFile = async (file?: File) => {
    if (!file || busy) return;
    if (!file.type && /\.hei[cf]$/i.test(file.name)) {
      file = new File([file], file.name, { type: `image/${file.name.slice(-4).toLowerCase()}` });
    }
    if (!file.size || !file.type.startsWith('image/')) {
      setError('이미지 파일만 선택할 수 있습니다.');
      return;
    }

    setIsPreparing(true);
    setError('');
    setDrafts([]);
    setHasAnalyzed(false);
    chooseFilter('all');
    setPhotoMonths([]);
    setAnalysisWarnings([]);
    setAddedDraftId('');
    try {
      const compressed = await compressImage(file);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setOriginalFile(file);
      setAnalysisFile(compressed);
      setPreviewUrl(URL.createObjectURL(compressed));
    } catch (prepareError) {
      setError(prepareError instanceof Error ? prepareError.message : '사진을 준비하지 못했습니다.');
    } finally {
      setIsPreparing(false);
    }
  };

  const analyze = async () => {
    if (!analysisFile || busy) return;
    if (!isWhiteboardDate(`${targetMonth}-01`)) {
      setError('사진 기준 월을 선택해 주세요.');
      return;
    }
    const controller = new AbortController();
    analysisController.current = controller;
    setIsAnalyzing(true);
    setError('');
    try {
      const [imageBase64, reviewDetailBase64] = await Promise.all([fileToBase64(analysisFile), readReviewDetail(analysisFile)]);
      if (controller.signal.aborted) return;
      const currentDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
      const { data, error: functionError } = await supabase.functions.invoke('analyze-whiteboard', {
        signal: controller.signal,
        body: { imageBase64, mimeType: analysisFile.type, currentDate, targetMonth, ...(reviewDetailBase64 ? { reviewDetailBase64 } : {}) },
      });
      if (controller.signal.aborted) return;
      if (functionError) {
        let serverMessage = '';
        const context = (functionError as { context?: Response }).context;

        if (context instanceof Response && !context.bodyUsed) {
          const responseBody = await context.clone().json().catch(() => null) as { error?: string } | null;
          serverMessage = responseBody?.error ?? '';
        }

        throw new Error(serverMessage || '분석 서버에 연결하지 못했습니다. 연결을 확인한 뒤 같은 사진으로 다시 시도해 주세요.');
      }
      if (data?.error) throw new Error(data.error);

      if (!Array.isArray(data?.schedules) || data.schedules.some((row: unknown) => !row || typeof row !== 'object' || Array.isArray(row))) {
        throw new Error('분석 결과를 읽지 못했습니다. 같은 사진으로 다시 시도해 주세요.');
      }
      const schedules = data.schedules;
      const visibleMonths: string[] = Array.isArray(data?.visible_months)
        ? data.visible_months.filter((month: unknown) => typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) : [];
      const scopeMonths = visibleMonths.length > 0 ? visibleMonths : [targetMonth];
      setPhotoMonths(scopeMonths);
      setAnalysisWarnings(Array.isArray(data?.analysis_warnings) ? data.analysis_warnings.filter((warning: unknown) => typeof warning === 'string') : []);
      const recognizedDrafts = schedules.map((schedule: Partial<AnalyzedSchedule>, index: number): AnalyzedSchedule => {
        const date = typeof schedule.date === 'string' && isWhiteboardDate(schedule.date) ? schedule.date : '';
        const outsideMonth = Boolean(date && !scopeMonths.includes(date.slice(0, 7)));
        const titleResult = cleanWhiteboardTitle(schedule.title ?? '', { personLabels: schedule.person_labels, knownNames });
        const isAnnualLeave = schedule.schedule_type === 'leave' && schedule.absence_type !== 'early' && schedule.absence_type !== 'outing';
        const annualPart = isAnnualLeave && (schedule.annual_leave_part === 'am' || schedule.annual_leave_part === 'pm') ? schedule.annual_leave_part : undefined;
        const requestedIds = schedule.schedule_type === 'leave' ? normalizeAttendeeMemberIds(schedule.suggested_attendee_member_ids) : [];
        const suggestedIds = teamMembersAvailable
          ? requestedIds.filter((id) => selectable.some((member) => member.id === id && member.active !== false)) : [];
        const unavailableBinding = requestedIds.length > suggestedIds.length;
        const observedLabels = Array.isArray(schedule.person_labels) ? schedule.person_labels.filter((name): name is string => typeof name === 'string' && Boolean(name.trim())).map((name) => name.trim()) : [];
        const observedLeaveBody = annualPart || requestedIds.length
          ? titleResult.removedNames.join(', ') || observedLabels.join(', ') || stripHalfDayPrefix(schedule.title ?? '')
          : titleResult.title;
        const unnamedHalfDay = Boolean(annualPart && !suggestedIds.length && semanticLeaveTitle(observedLeaveBody));
        const wrapChoice = readWrapChoice(schedule.wrap_choice);
        const spellingSuggestion = typeof schedule.spelling_suggestion === 'string' && schedule.spelling_suggestion.trim().length <= 240
          ? cleanWhiteboardTitle(schedule.spelling_suggestion, { personLabels: schedule.person_labels, knownNames }).title : '';
        return {
          id: `${Date.now()}-${index}`,
          selected: Boolean(titleResult.title && date && !outsideMonth && schedule.requires_confirmation !== true && !wrapChoice && !unavailableBinding && !unnamedHalfDay),
          title: titleResult.title,
          date,
          end_date: typeof schedule.end_date === 'string' && isWhiteboardDate(schedule.end_date) ? schedule.end_date : null,
          start_time: typeof schedule.start_time === 'string' && isWhiteboardTime(schedule.start_time.slice(0, 5)) ? schedule.start_time.slice(0, 5) : '',
          end_time: typeof schedule.end_time === 'string' && isWhiteboardTime(schedule.end_time.slice(0, 5)) ? schedule.end_time.slice(0, 5) : '',
          schedule_type: scheduleTypes.some((type) => type.value === schedule.schedule_type) ? schedule.schedule_type as ScheduleType : 'unclassified',
          is_urgent: undefined,
          is_todo: false,
          absence_type: schedule.absence_type === 'early' || schedule.absence_type === 'outing' ? schedule.absence_type : 'annual',
          ...(annualPart ? { annual_leave_part: annualPart } : {}),
          confidence: typeof schedule.confidence === 'number' ? schedule.confidence : 0,
          source_text: typeof schedule.source_text === 'string' ? schedule.source_text : '',
          warnings: [...(Array.isArray(schedule.warnings) ? schedule.warnings.filter((warning) => typeof warning === 'string') : []), ...titleResult.warnings,
            ...(unavailableBinding ? ['연결 제안된 팀원을 현재 명부에서 확인할 수 없습니다. 참석 팀원을 직접 확인한 뒤 선택해 주세요.'] : []),
            ...(unnamedHalfDay ? ['반차 대상 이름을 확인한 뒤 제목이나 참석 팀원을 수정해 주세요.'] : []),
          ],
          requires_confirmation: schedule.requires_confirmation === true || unavailableBinding || unnamedHalfDay,
          original_title: schedule.title ?? '',
          original_schedule_type: scheduleTypes.some((type) => type.value === schedule.schedule_type) ? schedule.schedule_type as ScheduleType : 'unclassified',
          is_manual: false,
          ink_color: typeof schedule.ink_color === 'string' ? schedule.ink_color : 'unknown',
          color_confidence: typeof schedule.color_confidence === 'number' ? schedule.color_confidence : 0,
          outside_photo_month: outsideMonth,
          person_labels: observedLabels,
          attendee_member_ids: suggestedIds,
          ...(suggestedIds.length ? { suggested_attendee_member_ids: suggestedIds, leave_title_from_members: true } : {}),
          ...(annualPart || requestedIds.length ? { leave_title_baseline: observedLeaveBody, skip_correction_memory: true } : {}),
          attendee_baseline_ids: [],
          existing_attendee_names: [],
          ...(spellingSuggestion && spellingSuggestion !== titleResult.title ? { spelling_suggestion: spellingSuggestion } : {}),
          ...(wrapChoice ? { wrap_choice: wrapChoice, wrap_title_baseline: titleResult.title } : {}),
        };
      });
      setDrafts(groupConsecutiveWhiteboardLeaves<AnalyzedSchedule>(recognizedDrafts).map((observedDraft) => {
        const draft = applyLeaveTitle({ ...observedDraft, ...(observedDraft.leave_title_baseline && !observedDraft.leave_title_from_members ? { title: observedDraft.leave_title_baseline } : {}) }, teamMembers);
        const comparison = compareSchedule(draft, getPhotoExistingSchedules(existingSchedules, [draft.date]), true);
        const matchedIds = normalizeAttendeeMemberIds(comparison.matched?.attendee_member_ids);
        // A verified photographed alias wins over metadata inheritance. Never
        // replace it with a different person from an existing title match.
        const attendeeIds = draft.suggested_attendee_member_ids?.length ? draft.attendee_member_ids : matchedIds;
        return {
          ...draft,
          attendee_member_ids: attendeeIds,
          attendee_baseline_ids: matchedIds,
          existing_attendee_names: comparison.matched?.attendee_names ?? [],
          warnings: comparison.ambiguous ? [...draft.warnings, '이름을 제외한 제목이 기존 일정과 겹칩니다. 다른 사람의 일정을 덮어쓰지 않도록 새 일정으로 반영할지 확인한 뒤 선택해 주세요.'] : draft.warnings,
          selected: draft.selected && !comparison.ambiguous && !comparison.periodConflict && comparison.status !== 'duplicate',
        };
      }));
      setHasAnalyzed(true);
    } catch (analysisError) {
      if (controller.signal.aborted) return;
      setError(analysisError instanceof Error ? analysisError.message : '사진을 분석하지 못했습니다.');
    } finally {
      if (analysisController.current === controller) {
        analysisController.current = null;
        setIsAnalyzing(false);
      }
    }
  };

  const updateDraft = <K extends keyof AnalyzedSchedule>(id: string, key: K, value: AnalyzedSchedule[K]) => {
    clearError();
    setDrafts((current) => current.map((draft) => {
      if (draft.id !== id) return draft;
      let updated: AnalyzedSchedule = { ...draft, [key]: value };
      if (key === 'title') {
        updated.spelling_suggestion = undefined;
        updated.leave_title_from_members = false;
        if (updated.schedule_type === 'leave' && updated.absence_type === 'annual') {
          const typedPart = getHalfDayPart(updated.title);
          if (typedPart) { updated.annual_leave_part = typedPart; updated.skip_correction_memory = true; }
          else if (/^\s*(?:휴가|연차)\s*[)）]/u.test(updated.title)) updated.annual_leave_part = undefined;
        }
      }
      if (key === 'schedule_type' || key === 'absence_type') {
        if (updated.schedule_type !== 'leave' || updated.absence_type !== 'annual') {
          updated.annual_leave_part = undefined;
          if (draft.annual_leave_part) updated.title = semanticLeaveTitle(updated.title)
            ? updated.schedule_type === 'leave' ? updated.absence_type === 'early' ? '조퇴' : updated.absence_type === 'outing' ? '외출' : '휴가' : ''
            : stripHalfDayPrefix(updated.title);
        }
      }
      if (key === 'annual_leave_part') {
        updated.annual_leave_part = updated.schedule_type === 'leave' && updated.absence_type === 'annual' ? updated.annual_leave_part : undefined;
        updated.title = semanticLeaveTitle(updated.title)
          ? ANNUAL_LEAVE_PRESETS[updated.annual_leave_part ?? 'full'].prefix
          : buildAnnualLeaveTitle(updated.title, updated.annual_leave_part ?? 'full');
        updated.skip_correction_memory = true;
        if (!updated.annual_leave_part && draft.annual_leave_part) {
          updated.start_time = ANNUAL_LEAVE_PRESETS.full.start_time;
          updated.end_time = ANNUAL_LEAVE_PRESETS.full.end_time;
        }
      }
      if (key === 'attendee_member_ids' && updated.schedule_type === 'leave') {
        updated.leave_title_baseline = draft.leave_title_baseline ?? stripHalfDayPrefix(draft.title);
        updated.leave_title_from_members = !inheritedInactiveLeave(updated);
        updated.skip_correction_memory = true;
      }
      updated = applyLeaveTitle(updated, teamMembers);
      if (key === 'date') updated.outside_photo_month = !updated.is_manual && Boolean(updated.date && !photoMonths.includes(updated.date.slice(0, 7)));
      const comparison = compareSchedule(updated);
      if (updated.wrap_choice || comparison.status === 'duplicate' || comparison.periodConflict === 'same-person-overlap') updated.selected = false;
      else if (!updated.requires_confirmation && !comparison.periodConflict && (key === 'attendee_member_ids' || key === 'is_urgent' || key === 'annual_leave_part')) updated.selected = true;
      return updated;
    }));
  };

  const resolveWrap = (reviewId: string, merge: boolean) => {
    setDrafts((current) => {
      const review = getWrapReviews(current).find((item) => item.id === reviewId);
      if (!review || (merge && review.mergeError)) return current;
      const canSelect = (draft: AnalyzedSchedule) => {
        const comparison = compareSchedule(draft);
        return Boolean(draft.title.trim() && isWhiteboardDate(draft.date) && !draft.outside_photo_month
          && !comparison.ambiguous && !comparison.periodConflict && comparison.status !== 'duplicate');
      };
      if (!merge) {
        const ids = new Set(review.rows.map((row) => row.id));
        return current.map((draft) => {
          if (!ids.has(draft.id)) return draft;
          const resolved = { ...draft, wrap_choice: undefined, wrap_title_baseline: undefined, requires_confirmation: false };
          return { ...resolved, selected: canSelect(resolved) };
        });
      }
      const { first, second } = review;
      if (!first || !second) return current;
      const edited = first.title !== first.wrap_title_baseline || second.title !== second.wrap_title_baseline;
      const personLabels = [...new Set([...first.person_labels, ...second.person_labels])];
      const title = cleanWhiteboardTitle(edited ? `${first.title} ${second.title}` : first.wrap_choice!.title, { personLabels, knownNames }).title;
      const merged: AnalyzedSchedule = {
        ...first,
        title,
        source_text: [first.source_text || first.title, second.source_text || second.title].join('\n'),
        end_date: first.end_date || second.end_date,
        start_time: first.start_time || second.start_time,
        end_time: first.end_time || second.end_time,
        schedule_type: first.schedule_type === 'unclassified' ? second.schedule_type : first.schedule_type,
        absence_type: first.schedule_type === 'leave' ? first.absence_type : second.absence_type,
        annual_leave_part: first.annual_leave_part ?? second.annual_leave_part,
        is_urgent: first.is_urgent ?? second.is_urgent,
        is_todo: first.is_todo || second.is_todo,
        person_labels: personLabels,
        attendee_member_ids: [...new Set([...first.attendee_member_ids, ...second.attendee_member_ids])],
        attendee_baseline_ids: [...new Set([...first.attendee_baseline_ids, ...second.attendee_baseline_ids])],
        existing_attendee_names: [...new Set([...first.existing_attendee_names, ...second.existing_attendee_names])],
        warnings: [...new Set([...first.warnings, ...second.warnings])],
        confidence: Math.min(first.confidence, second.confidence),
        color_confidence: Math.min(first.color_confidence, second.color_confidence),
        ink_color: first.ink_color === second.ink_color ? first.ink_color : 'unknown',
        outside_photo_month: first.outside_photo_month || second.outside_photo_month,
        original_title: title,
        original_schedule_type: first.schedule_type === 'unclassified' ? second.schedule_type : first.schedule_type,
        spelling_suggestion: undefined,
        wrap_choice: undefined,
        wrap_title_baseline: undefined,
        requires_confirmation: false,
        skip_correction_memory: true,
      };
      const resolved = applyLeaveTitle(merged, teamMembers);
      resolved.selected = canSelect(resolved);
      return current.flatMap((draft) => draft.id === first.id ? [resolved] : draft.id === second.id ? [] : [draft]);
    });
    setError('');
  };

  const addManualDraft = () => {
    chooseFilter('all');
    const id = `manual-${crypto.randomUUID()}`;
    const lastDate = [...drafts].reverse().find((draft) => isWhiteboardDate(draft.date) && !draft.outside_photo_month)?.date;
    setDrafts((current) => [...current, {
      id,
      selected: true,
      title: '',
      date: lastDate || `${photoMonths[0] || targetMonth}-01`,
      end_date: null,
      start_time: '',
      end_time: '',
      schedule_type: 'unclassified',
      is_urgent: undefined,
      is_todo: false,
      absence_type: 'annual',
      confidence: 1,
      source_text: '',
      warnings: [],
      original_title: '',
      original_schedule_type: 'unclassified',
      is_manual: true,
      ink_color: 'unknown',
      color_confidence: 0,
      outside_photo_month: false,
      person_labels: [],
      attendee_member_ids: [],
      attendee_baseline_ids: [],
      existing_attendee_names: [],
    }]);
    setAddedDraftId(id);
    setHasAnalyzed(true);
    clearError();
  };

  const importSelected = async () => {
    const selected = drafts.filter((draft) => draft.selected && !draft.wrap_choice);
    const unnamed = selected.find((draft) => draft.annual_leave_part && semanticLeaveTitle(draft.title));
    if (unnamed) return showIssue(unnamed, '반차 대상 이름을 확인한 뒤 제목이나 참석 팀원을 수정해 주세요.');
    const overlap = selected.find((draft) => comparisonOf(draft).periodConflict === 'same-person-overlap');
    if (overlap) return showIssue(overlap, '같은 팀원의 기존 휴가와 기간이 겹칩니다. 시작 날짜와 종료 날짜를 확인해 주세요.');
    const actionable = selected.filter((draft) => comparisonOf(draft).status !== 'duplicate');
    const inactive = teamMembersAvailable && actionable.find((draft) => comparisonOf(draft).status === 'new'
      && draft.attendee_member_ids.some((id) => !selectable.some((member) => member.id === id && member.active !== false)));
    if (inactive) return showIssue(inactive, '새 일정에는 현재 명부의 팀원만 선택할 수 있습니다. ‘기존 참석자 · 목록에 없음’ 선택을 해제한 뒤 다시 반영해 주세요.');
    const issue = getWhiteboardImportIssue(actionable.map((draft) => {
      const { matched, status } = comparisonOf(draft);
      return {
        ...draft,
        end_date: draft.end_date ?? matched?.end_date ?? null,
        is_urgent: draft.is_urgent ?? matched?.is_urgent ?? false,
        updateId: status === 'changed' ? matched?.id : undefined,
      };
    }));
    if (issue) {
      if (issue.index < 0) return setError(issue.message);
      return showIssue(actionable[issue.index], `선택한 일정 중 ${issue.message}`);
    }

    setIsSaving(true);
    let savedCount = 0;
    clearError();
    try {
      const corrections = selected
        .filter((draft) => !draft.is_manual && !draft.skip_correction_memory && (
          draft.title.trim() !== draft.original_title.trim()
          || draft.schedule_type !== draft.original_schedule_type
        ))
        .map((draft) => ({
          source_text: draft.source_text,
          ai_title: draft.original_title.trim(),
          corrected_title: draft.title.trim(),
          ai_schedule_type: draft.original_schedule_type,
          corrected_schedule_type: draft.schedule_type,
        }));

      const toScheduleInput = (draft: AnalyzedSchedule): NewScheduleInput => ({
        title: draft.title.trim(),
        date: draft.date,
        end_date: draft.end_date,
        start_time: draft.start_time || null,
        end_time: draft.end_time || null,
        schedule_type: draft.schedule_type,
        is_notice: false,
        is_urgent: draft.is_urgent ?? false,
        is_completed: false,
        is_todo: draft.is_todo,
        absence_type: draft.absence_type,
        ...(teamMembersAvailable ? {
          attendee_member_ids: draft.attendee_member_ids,
          attendee_names: getScheduleAttendeeNames(getLegacyAttendeeText(draft.existing_attendee_names.join(', '), draft.attendee_baseline_ids, teamMembers), draft.attendee_member_ids, teamMembers),
        } : {}),
      });
      const inserts = selected
        .filter((draft) => comparisonOf(draft).status === 'new')
        .map(toScheduleInput);
      const updates = selected.flatMap((draft) => {
        const comparison = comparisonOf(draft);
        if (comparison.status !== 'changed' || !comparison.matched) return [];
        const values = toScheduleInput(draft);
        return [{
          id: comparison.matched.id,
          values: {
            title: values.title,
            date: values.date,
            end_date: values.end_date ?? comparison.matched.end_date,
            start_time: values.start_time,
            end_time: values.end_time,
            schedule_type: values.schedule_type,
            absence_type: values.absence_type,
            ...(draft.is_urgent !== undefined ? { is_urgent: draft.is_urgent } : {}),
            ...(values.attendee_member_ids !== undefined ? { attendee_member_ids: values.attendee_member_ids, attendee_names: values.attendee_names } : {}),
          },
        }];
      });

      await onImport(inserts, updates, corrections, (inserted, updatedIds) => {
        const saved = new Set(actionable.filter((draft) => {
          const comparison = comparisonOf(draft);
          return comparison.status === 'new' ? inserted : comparison.matched && updatedIds.includes(comparison.matched.id);
        }).map((draft) => draft.id));
        savedCount = saved.size;
        setDrafts((current) => current.filter((draft) => !saved.has(draft.id)));
        chooseFilter('all');
      });
      onClose();
    } catch (saveError) {
      const reason = saveError instanceof Error ? saveError.message : '일정을 등록하지 못했습니다.';
      setError(savedCount ? `${savedCount}건을 반영했습니다. 남은 일정만 확인하고 다시 시도해 주세요. ${reason}` : reason);
      setIsSaving(false);
    }
  };

  const removePhoto = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setOriginalFile(null);
    setAnalysisFile(null);
    setPreviewUrl('');
    setDrafts([]);
    setHasAnalyzed(false);
    setPhotoMonths([]);
    setAnalysisWarnings([]);
    setAddedDraftId('');
    clearError();
  };

  return (
    <div className="fixed inset-0 z-[250] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm md:p-6">
      <div
        tabIndex={-1}
        onPaste={(event) => {
          if (busy || analysisFile) return;
          const photo = Array.from(event.clipboardData.files).find((file) => file.type.startsWith('image/'));
          if (!photo) return;
          event.preventDefault();
          void selectFile(photo);
        }}
        role="dialog" aria-modal="true" aria-labelledby="whiteboard-import-heading" className={`flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-2xl bg-slate-100 shadow-2xl [&_input]:min-w-0 [&_select]:min-w-0 [&_input:not([type=checkbox])]:w-full [&_select]:w-full [&_input]:text-base [&_select]:text-base sm:[&_input]:text-sm sm:[&_select]:text-sm ${hasAnalyzed ? 'max-w-6xl' : 'max-w-4xl'}`}>
        <div className="flex shrink-0 items-center justify-between bg-[#1c3449] px-5 py-4 text-white md:px-7">
          <div>
            <h2 id="whiteboard-import-heading" className="text-lg font-black md:text-xl">화이트보드 일정 가져오기</h2>
            <p className="mt-1 text-sm font-medium text-slate-200">{hasAnalyzed ? '사진과 대조한 뒤 반영할 일정만 선택해 주세요.' : '사진 한 장으로 여러 일정을 한 번에 등록할 수 있습니다.'}</p>
          </div>
          <button onClick={onClose} disabled={busy} aria-label="닫기" className="rounded-lg bg-white/10 p-2 text-white hover:bg-white/20 disabled:opacity-40"><X size={18} /></button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 custom-scrollbar sm:p-5 md:p-7">
          {!hasAnalyzed ? (
            <>
              {!analysisFile ? (
                <div
                  onDragOver={(event) => { event.preventDefault(); setIsDragging(true); }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(event) => { event.preventDefault(); setIsDragging(false); void selectFile(event.dataTransfer.files[0]); }}
                  className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors md:p-12 ${isDragging ? 'border-teal-600 bg-teal-50' : 'border-slate-300 bg-white'}`}
                >
                  <ImagePlus size={38} className="mx-auto mb-4 text-teal-700" />
                  <p className="text-lg font-black text-slate-900">화이트보드 사진을 올려 주세요</p>
                  <p className="mt-2 text-sm font-medium text-slate-600">사진을 끌어 놓거나 <kbd className="rounded border border-slate-300 bg-slate-100 px-1.5 font-sans font-bold">Ctrl + V</kbd>로 붙여넣으세요.</p>
                  <p className="mt-2 text-xs font-medium text-slate-600">최대 25MB · 날짜와 글씨가 선명하게 보이는 사진 한 장</p>
                  <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
                    <button disabled={busy} onClick={() => cameraInputRef.current?.click()} className="flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-5 py-3 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-40"><Camera size={16} /> 카메라로 촬영</button>
                    <button autoFocus disabled={busy} onClick={() => fileInputRef.current?.click()} className="flex items-center justify-center gap-2 rounded-lg bg-[#1c3449] px-5 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:opacity-40"><ImagePlus size={16} /> 사진 또는 파일 선택</button>
                  </div>
                  <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(event) => { void selectFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
                  <input ref={fileInputRef} type="file" accept="image/*,.heic,.heif" className="hidden" onChange={(event) => { void selectFile(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
                </div>
              ) : (
                <div className="grid gap-5 md:grid-cols-[0.9fr_1.1fr]">
                  <div className="overflow-hidden rounded-2xl bg-slate-100"><NextImage unoptimized src={previewUrl} alt="분석할 화이트보드" width={1200} height={900} className="h-full max-h-96 w-full object-contain" /></div>
                  <div className="flex flex-col justify-center min-w-0 rounded-xl border border-slate-300 bg-white p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-black text-slate-800">{originalFile?.name}</p>
                        <p className="mt-2 text-xs font-bold text-slate-600">원본 {originalFile ? formatBytes(originalFile.size) : '-'} → 분석용 {formatBytes(analysisFile.size)}</p>
                      </div>
                      <button disabled={busy} onClick={removePhoto} aria-label="사진 삭제" className="rounded-xl bg-red-50 p-2 text-red-500 hover:bg-red-100 disabled:opacity-40"><Trash2 size={16} /></button>
                    </div>
                    <div className="mt-5 rounded-xl bg-teal-50 p-3 text-xs font-medium leading-relaxed text-teal-900">사진은 일정 추출에만 사용되며 Supabase Storage에는 저장하지 않습니다.</div>
                    <label className="mt-4 text-xs font-black text-slate-700">사진 기준 월
                      <input type="month" value={targetMonth} disabled={busy} onChange={(event) => setTargetMonth(event.target.value)} className="mt-1.5 block w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-bold text-slate-900" />
                      <span className="mt-1.5 block text-xs font-medium text-slate-600">사진에 월이 적혀 있으면 사진을 우선합니다. 월이 없을 때만 이 값을 사용합니다.</span>
                    </label>
                    <div className="mt-3 flex flex-wrap gap-1.5" aria-label="화이트보드 필기 색상 기준">
                      <span className="rounded-lg bg-violet-50 px-2 py-1 text-xs font-bold text-violet-700 ring-1 ring-inset ring-violet-200">빨강·보라 · 회의</span>
                      {['green', 'blue', 'orange'].map((key) => <span key={key} className={`rounded-lg px-2 py-1 text-xs font-bold ring-1 ring-inset ${inkColors[key].style}`}>{inkColors[key].label}</span>)}
                    </div>
                    <button disabled={busy} onClick={analyze} className="mt-5 flex items-center justify-center gap-2 rounded-lg bg-teal-700 py-3.5 text-sm font-bold text-white hover:bg-teal-800 disabled:cursor-wait disabled:opacity-60">
                      {isAnalyzing ? <LoaderCircle size={18} className="animate-spin" /> : <ScanText size={18} />}{isAnalyzing ? '글씨·색상·누락 일정 확인 중...' : '일정 분석 시작'}
                    </button>
                    {isAnalyzing && <button type="button" onClick={() => {
                      analysisController.current?.abort();
                      analysisController.current = null;
                      setIsAnalyzing(false);
                    }} className="mt-2 rounded-xl border border-slate-300 bg-white py-2 text-sm font-bold text-slate-700 hover:bg-slate-100">분석 취소</button>}
                  </div>
                </div>
              )}
              {isPreparing && <div className="mt-4 flex items-center justify-center gap-2 text-xs font-black text-blue-600"><LoaderCircle size={16} className="animate-spin" /> 사진을 준비하고 있습니다.</div>}
            </>
          ) : (
            <div className="grid items-start gap-5 lg:grid-cols-[minmax(220px,0.7fr)_minmax(0,1.5fr)]">
              <aside className="min-w-0 space-y-3 lg:sticky lg:top-0 lg:max-h-[calc(94dvh-14rem)] lg:overflow-y-auto">
                {previewUrl && <details open className="overflow-hidden rounded-xl border border-slate-300 bg-white">
                  <summary className="cursor-pointer px-4 py-3 text-xs font-black text-slate-700">사진 원본 확인 <span className="font-medium text-slate-600">· 누르면 펼치기/접기</span></summary>
                  <a href={previewUrl} target="_blank" rel="noopener noreferrer" aria-label="사진 크게 보기 (새 창)"><NextImage unoptimized src={previewUrl} alt="일정 대조용 화이트보드 사진" width={1200} height={900} className="max-h-44 w-full object-contain lg:max-h-[48vh]" /></a>
                  <p className="px-4 py-2 text-xs font-medium text-slate-600">사진을 누르면 크게 볼 수 있습니다.</p>
                </details>}
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-sm leading-relaxed text-teal-950">
                  <p className="font-black">사진 일정 {drafts.filter((draft) => !draft.is_manual).length}건 · 직접 추가 {drafts.filter((draft) => draft.is_manual).length}건</p>
                  <p className="mt-1 font-medium">대상 월 {photoMonths.join(', ') || targetMonth}</p>
                  <p id="whiteboard-time-hint" className="mt-2 text-xs font-medium">시간은 숫자로 입력하세요. 1630 → 오후 4:30 · 빈칸은 미정</p>
                  <p className="mt-1 text-xs font-medium text-teal-800">사진에서 읽은 항목과 직접 추가한 항목만 반영합니다.</p>
                </div>
                {analysisWarnings.length > 0 && <div role="status" className="space-y-1 rounded-xl bg-amber-50 p-3 text-xs font-bold leading-relaxed text-amber-800">{analysisWarnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>}
              </aside>
              <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <div>
                  <h3 className="text-lg font-black text-slate-900">추출된 일정 확인</h3>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button disabled={busy} onClick={removePhoto} className="px-2 py-2 text-left text-sm font-bold text-teal-800 sm:text-right disabled:opacity-40">다른 사진 분석</button>
                </div>
              </div>
              <div className="space-y-3">
                <div className="sticky top-0 z-10 grid grid-cols-6 gap-1.5 bg-slate-100 py-2 sm:flex sm:flex-wrap" role="group" aria-label="사진 일정 검토 필터">
                  {([
                    { label: '전체', status: 'all', count: drafts.length, style: 'border-slate-300 bg-white text-slate-800' },
                    { label: '확인 필요한 일정', status: 'needs-review', count: reviewCount, style: 'border-amber-300 bg-amber-50 text-amber-900' },
                    { label: '신규', status: 'new', style: 'border-teal-300 bg-teal-50 text-teal-900' },
                    { label: '변경', status: 'changed', style: 'border-blue-300 bg-blue-50 text-blue-900' },
                    { label: '중복', status: 'duplicate', style: 'border-slate-300 bg-slate-200 text-slate-800' },
                  ] as const).map((filter) => {
                    const count = 'count' in filter ? filter.count : drafts.filter((draft) => comparisonOf(draft).status === filter.status).length;
                    return <button type="button" key={filter.status} aria-pressed={reviewFilter === filter.status} onClick={() => chooseFilter(filter.status)}
                      className={`min-h-9 rounded-lg border px-2 text-xs font-bold sm:px-3 sm:text-sm ${filter.status === 'needs-review' ? 'col-span-4' : 'col-span-2'} ${reviewFilter === filter.status ? 'border-[#1c3449] bg-[#1c3449] text-white' : filter.style} hover:border-slate-600`}>
                      {filter.label} {count}건
                    </button>;
                  })}
                </div>
                {reviewFilter !== 'all' && <p className="text-sm leading-relaxed text-slate-700">현재 보이지 않는 일정도 선택되어 있으면 함께 반영됩니다.</p>}
                {visibleDrafts.length === 0 && drafts.length > 0 && <p role="status" className="rounded-xl border border-slate-300 bg-white p-4 text-sm text-slate-700">이 조건에 맞는 일정이 없습니다. <button type="button" className="font-bold text-teal-800 underline" onClick={() => chooseFilter('all')}>전체 보기</button></p>}
                {drafts.length === 0 && <div className="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-600"><p className="font-black">확인할 일정이 없습니다.</p><p className="mt-2 text-xs">하단의 ‘일정 추가’로 사진에서 빠진 일정을 직접 입력할 수 있습니다.</p></div>}
                <fieldset disabled={isSaving} className="min-w-0 space-y-3 disabled:opacity-60">
                {visibleDrafts.map((draft) => {
                  const comparison = comparisonOf(draft);
                  const urgent = draft.is_urgent ?? comparison.matched?.is_urgent ?? false;
                  const wrapReview = wrapReviews.find((review) => review.rows.some((row) => row.id === draft.id));
                  return (
                  <div key={draft.id} data-whiteboard-draft={draft.id} ref={invalidId === draft.id ? invalidRow : undefined} tabIndex={-1}
                    onFocus={() => { if (reviewFilter !== 'all') setEditingId(draft.id); }}
                    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setEditingId(''); }}
                    aria-describedby={invalidId === draft.id ? 'whiteboard-error' : undefined} className={`scroll-mt-24 rounded-xl border border-l-4 p-3 shadow-sm transition-colors sm:p-4 ${invalidId === draft.id ? 'border-red-500 bg-red-50' : draft.wrap_choice || (draft.requires_confirmation && !draft.selected) ? 'border-amber-300 border-l-amber-600 bg-amber-50' : draft.selected ? 'border-slate-300 border-l-teal-700 bg-white' : 'border-slate-300 bg-slate-50'}`}>
                    {wrapReview && wrapReview.rows.find((row) => visibleDrafts.includes(row))?.id === draft.id && <section data-whiteboard-wrap-decision={wrapReview.id} aria-label="두 줄 일정 확인" className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-slate-900">
                      <h4 className="text-xs font-black text-amber-950">사진의 두 줄이 하나의 일정인가요?</h4>
                      <div className="mt-2 space-y-1.5">{wrapReview.rows.map((row) => <p key={row.id} className="whitespace-pre-wrap break-words rounded-lg bg-white/80 px-2.5 py-2 text-xs leading-relaxed"><span className="mr-2 font-bold text-amber-800">{row.wrap_choice?.part === 'first' ? '첫째 줄' : '둘째 줄'}</span>{row.source_text || row.title}</p>)}</div>
                      {wrapReview.first?.wrap_choice && <p className="mt-2 break-words text-xs leading-relaxed"><span className="mr-1.5 font-bold text-amber-900">합본 제안</span>{wrapReview.first.wrap_choice.title}</p>}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button type="button" disabled={Boolean(wrapReview.mergeError)} onClick={() => resolveWrap(wrapReview.id, true)} className="min-h-10 rounded-lg bg-amber-800 px-3 py-2 text-xs font-bold text-white hover:bg-amber-900 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600">한 건으로 합치기</button>
                        <button type="button" onClick={() => resolveWrap(wrapReview.id, false)} className="min-h-10 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100">{wrapReview.rows.length === 2 ? '두 건으로 유지' : wrapReview.rows.length === 1 ? '이 일정만 유지' : '각각 유지'}</button>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-amber-900">{wrapReview.mergeError || '선택하기 전에는 이 두 항목을 등록하지 않습니다. 원문·시간·참석 팀원은 유지됩니다.'}</p>
                    </section>}
                    <div className="flex items-start gap-3">
                      <button
                        disabled={Boolean(draft.wrap_choice) || comparison.status === 'duplicate' || comparison.periodConflict === 'same-person-overlap'}
                        onClick={() => updateDraft(draft.id, 'selected', !draft.selected)}
                        aria-label={draft.selected ? '일정 선택 해제' : '일정 선택'}
                        className={`mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border-2 ${draft.selected ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-400 bg-white text-transparent'} disabled:cursor-not-allowed disabled:bg-slate-100`}
                      ><Check size={14} strokeWidth={3} /></button>
                      <div className="grid min-w-0 flex-1 gap-3 md:grid-cols-[164px_minmax(0,1fr)]">
                        <select aria-label="일정 유형" value={draft.schedule_type} onChange={(event) => updateDraft(draft.id, 'schedule_type', event.target.value as ScheduleType)} className={`rounded-xl border px-3 py-2.5 text-xs font-black outline-none focus:ring-2 focus:ring-blue-200 ${scheduleCategoryStyles[draft.schedule_type === 'unclassified' ? 'general' : draft.schedule_type].filter}`}>
                          {scheduleTypes.map((type) => <option key={type.value} value={type.value} className="bg-white text-slate-900">{type.label}</option>)}
                        </select>
                        <input ref={draft.id === addedDraftId ? addedTitleRef : undefined} aria-label="일정 제목" value={draft.title} onChange={(event) => updateDraft(draft.id, 'title', event.target.value)} placeholder="일정 제목" className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-black text-slate-800 outline-none focus:border-blue-500" />
                        {draft.spelling_suggestion && <div data-whiteboard-spelling-suggestion className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-100 bg-blue-50 px-2.5 py-2 md:col-span-2">
                          <p className="min-w-0 flex-1 break-words text-xs text-blue-900"><span className="mr-1.5 font-bold">맞춤법 제안</span>{draft.spelling_suggestion}</p>
                          <button type="button" aria-label="맞춤법 제안 적용" onClick={() => updateDraft(draft.id, 'title', draft.spelling_suggestion!)} className="min-h-9 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700">적용</button>
                          <button type="button" aria-label="맞춤법 제안 닫기" onClick={() => updateDraft(draft.id, 'spelling_suggestion', undefined)} className="min-h-9 rounded-lg px-2 py-1.5 text-blue-700 hover:bg-blue-100"><X size={14} /></button>
                        </div>}
                        {draft.schedule_type === 'leave' && (
                          <select aria-label="휴가 구분" value={draft.absence_type} onChange={(event) => updateDraft(draft.id, 'absence_type', event.target.value as AbsenceType)} className={`${draft.absence_type !== 'annual' ? 'md:col-span-2' : ''} rounded-xl border px-3 py-2.5 text-xs font-black outline-none focus:ring-2 focus:ring-orange-200 ${scheduleCategoryStyles.leave.filter}`}>
                            <option value="annual">연차</option>
                            <option value="early">조퇴</option>
                            <option value="outing">외출</option>
                          </select>
                        )}
                        {draft.schedule_type === 'leave' && draft.absence_type === 'annual' && <select aria-label="연차 구분" value={draft.annual_leave_part ?? 'full'} onChange={(event) => updateDraft(draft.id, 'annual_leave_part', event.target.value === 'full' ? undefined : event.target.value as 'am' | 'pm')} className={`rounded-xl border px-3 py-2.5 text-xs font-black outline-none focus:ring-2 focus:ring-orange-200 ${scheduleCategoryStyles.leave.filter}`}>
                          <option value="full">연차</option><option value="am">오전반차</option><option value="pm">오후반차</option>
                        </select>}
                        <label className="text-xs font-bold text-slate-600">{draft.end_date ? '시작 날짜' : '일정 날짜'}<input aria-label={draft.end_date ? '시작 날짜' : '일정 날짜'} type="date" value={draft.date} onChange={(event) => updateDraft(draft.id, 'date', event.target.value)} className="mt-1 block w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-700 outline-none focus:border-blue-500" /></label>
                        {draft.end_date && <label className="text-xs font-bold text-slate-600">종료 날짜<input aria-label="종료 날짜" type="date" value={draft.end_date} min={draft.date} onChange={(event) => updateDraft(draft.id, 'end_date', event.target.value || null)} className="mt-1 block w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-700" /></label>}
                        <div className={`grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,146px),1fr))] gap-2 text-xs font-bold text-slate-600 ${draft.end_date ? 'md:col-span-2' : ''}`}>
                          {(['start_time', 'end_time'] as const).map((field) => {
                            const label = field === 'start_time' ? '시작 시간' : '종료 시간';
                            const changeTime = (next: string) => updateDraft(draft.id, field, next);
                            return draft.annual_leave_part ? (
                              <label key={field} className="min-w-0">{label}
                                <input type="time" value={draft[field]} readOnly aria-label={label}
                                  title="연차 구분을 바꾸면 시간을 수정할 수 있습니다."
                                  className="mt-1 block w-full min-w-0 rounded-xl border border-slate-200 bg-slate-100 px-3 py-2.5 text-xs font-bold text-slate-600" />
                              </label>
                            ) : (
                              <DirectTimeInput key={field} label={label} ariaLabel={label} allowEmpty helpId="whiteboard-time-hint"
                                value={draft[field]} onChange={changeTime} onInvalidValue={changeTime} />
                            );
                          })}
                        </div>
                      </div>
                      <button aria-label="이 일정 제외" onClick={() => { clearError(); setDrafts((current) => current.filter((item) => item.id !== draft.id)); }} className="mt-1 shrink-0 rounded-lg p-1 text-slate-600 hover:bg-red-50 hover:text-red-500"><X size={16} /></button>
                    </div>
                    <fieldset className="mt-3 min-w-0 border-t border-slate-200/70 pt-3 sm:ml-9" disabled={isSaving || !teamMembersAvailable || teamMembersLoading} aria-label="참석 팀원 선택">
                      <legend className="sr-only">참석 팀원 선택</legend>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="mr-1 text-xs font-bold text-slate-600">참석 팀원</span>
                        {selectable.map((member) => <label key={member.id} title={`@${member.handle}`} className={`inline-flex min-h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${draft.attendee_member_ids.includes(member.id) ? 'border-blue-400 bg-blue-100 text-blue-900' : 'border-slate-200 bg-white text-slate-700'} ${!teamMembersAvailable || teamMembersLoading ? 'cursor-not-allowed opacity-60' : 'hover:border-blue-300'}`}>
                          <input type="checkbox" checked={draft.attendee_member_ids.includes(member.id)} disabled={member.active === false && !draft.attendee_member_ids.includes(member.id)} onChange={(event) => updateDraft(draft.id, 'attendee_member_ids', event.target.checked ? [...draft.attendee_member_ids, member.id] : draft.attendee_member_ids.filter((id) => id !== member.id))} className="h-3.5 w-3.5 shrink-0 accent-blue-600" />
                          <span className="min-w-0 break-words font-semibold">{member.display_name}{teamMembers.some((other) => other.id !== member.id && other.display_name === member.display_name) && <span className="ml-1 text-xs font-normal text-slate-600"> @{member.handle}</span>}</span>
                        </label>)}
                        {draft.attendee_member_ids.filter((id) => !selectable.some((member) => member.id === id)).map((id) => <label key={id} className="inline-flex min-h-9 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900"><input type="checkbox" checked onChange={() => updateDraft(draft.id, 'attendee_member_ids', draft.attendee_member_ids.filter((value) => value !== id))} className="h-3.5 w-3.5 accent-amber-700" /><span>기존 참석자 <span className="text-xs font-normal">목록에 없음</span></span></label>)}
                        {!selectable.length && !teamMembersLoading && !teamMembersError && <span className="text-xs text-slate-600">{teamMembersAvailable ? '등록된 팀원이 없습니다.' : '팀원 선택 기능 준비 중'}</span>}
                      </div>
                      {(teamMembersLoading || teamMembersError) && <p role={teamMembersError ? 'alert' : 'status'} className={`mt-2 text-xs ${teamMembersError ? 'text-amber-800' : 'text-slate-600'}`}>{teamMembersError || '팀원 목록을 불러오는 중입니다.'}</p>}
                    </fieldset>
                    {draft.schedule_type === 'leave' && draft.suggested_attendee_member_ids?.some((id) => draft.attendee_member_ids.includes(id)) && <p data-whiteboard-leave-alias className="mt-2 break-words pl-9 text-xs font-medium text-orange-800"><span className="font-bold">사진 표기</span> {draft.person_labels.length ? draft.person_labels.join(', ') : draft.original_title} <span aria-hidden="true">→</span> {teamMembers.filter((member) => draft.suggested_attendee_member_ids?.includes(member.id) && draft.attendee_member_ids.includes(member.id)).map((member) => member.display_name).join(', ')}<span className="ml-1 text-orange-700">· 선택한 팀원 확인</span></p>}
                    <div className="mt-3 flex flex-wrap items-center gap-2 pl-9 text-xs font-bold">
                      {(() => {
                        if (comparison.status === 'duplicate') return <span className="rounded-lg bg-slate-200 px-2 py-1 text-slate-600">기존 일정과 동일 · 등록 제외</span>;
                        if (comparison.status === 'changed') return <span className="rounded-lg bg-amber-100 px-2 py-1 text-amber-700">기존 일정 변경 · {comparison.changedFields.join(', ')}</span>;
                        if (comparison.periodConflict) return <span className="rounded-lg bg-amber-100 px-2 py-1 text-amber-800">기존 휴가와 기간이 겹침</span>;
                        return <span className="rounded-lg bg-blue-100 px-2 py-1 text-blue-700">새 일정</span>;
                      })()}
                      {draft.grouped_leave_days?.length && draft.schedule_type === 'leave' && draft.end_date && <span data-whiteboard-leave-period className="rounded-lg bg-orange-100 px-2 py-1 text-orange-800">{draft.date.slice(5).replace('-', '.')}~{draft.end_date.slice(5).replace('-', '.')} · 기간 휴가</span>}
                      {draft.grouped_leave_days?.length && draft.person_labels.length > 0 && <span className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700">사진 표기: {draft.person_labels.join(', ')}</span>}
                      {draft.is_manual
                        ? <span className="rounded-lg bg-blue-50 px-2 py-1 text-blue-600">직접 추가</span>
                        : <span className={`rounded-lg px-2 py-1 ${draft.confidence >= 0.8 ? 'bg-emerald-50 text-emerald-600' : draft.confidence >= 0.55 ? 'bg-amber-50 text-amber-600' : 'bg-red-50 text-red-600'}`}>인식 신뢰도 {Math.round(draft.confidence * 100)}%</span>}
                      {!draft.is_manual && <span className={`rounded-lg px-2 py-1 ring-1 ring-inset ${(inkColors[draft.ink_color] || inkColors.unknown).style}`}>{(inkColors[draft.ink_color] || inkColors.unknown).label}{draft.color_confidence < 0.8 ? ' · 확인 필요' : ''}</span>}
                      <button type="button" aria-pressed={urgent} onClick={() => updateDraft(draft.id, 'is_urgent', !urgent)} className={`rounded-lg px-2 py-1 ${urgent ? 'bg-red-500 text-white' : 'bg-slate-100 text-slate-600'}`}>긴급 {urgent ? '예' : '아니오'}</button>
                      <button onClick={() => updateDraft(draft.id, 'is_todo', !draft.is_todo)} className={`rounded-lg px-2 py-1 ${draft.is_todo ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}>TO DO {draft.is_todo ? '예' : '아니오'}</button>
                    </div>
                    {draft.outside_photo_month && <p className="mt-2 pl-9 text-xs font-bold text-amber-800"><AlertTriangle size={12} className="mr-1 inline" />사진 기준 월과 다릅니다. 사진의 날짜를 확인한 뒤 선택해 주세요.</p>}
                    {comparison.periodConflict && <p className="mt-2 pl-9 text-xs font-bold text-amber-800">{comparison.periodConflict === 'same-person-overlap' ? '같은 팀원의 기존 휴가와 기간이 겹칩니다. 날짜를 조정해 주세요.' : '이 기간에 기존 휴가가 있습니다. 다른 사람의 휴가인지 확인한 뒤 선택해 주세요.'}</p>}
                    {draft.requires_confirmation && !draft.selected && !draft.wrap_choice && <p className="mt-2 pl-9 text-xs font-bold text-amber-800">사진과 내용을 확인한 뒤 왼쪽 선택 칸을 눌러야 반영됩니다.</p>}
                    {(draft.warnings.length > 0 || !draft.date) && <div className="mt-2 space-y-1 pl-9 text-xs font-medium text-amber-800">{(draft.warnings.length > 0 ? draft.warnings : ['날짜를 확인해 주십시오.']).map((warning, index) => <p key={index}><AlertTriangle size={11} className="mr-1 inline" />{warning}</p>)}</div>}
                    {!draft.is_manual && draft.source_text && <details className="mt-2 pl-9 text-xs text-slate-600"><summary className="cursor-pointer font-bold">사진에서 읽은 원문</summary><p className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-2 leading-relaxed">{draft.source_text}</p></details>}
                  </div>
                  );
                })}
                </fieldset>
              </div>
              </div>
            </div>
          )}
        </div>
        {error && <p id="whiteboard-error" role="alert" className="max-h-[20dvh] shrink-0 overflow-y-auto border-t border-red-200 bg-red-50 px-5 py-3 text-sm font-bold text-red-800">{error}</p>}

        {hasAnalyzed && (
          <div className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] gap-2 border-t border-slate-200 bg-white p-3 shadow-[0_-4px_16px_rgba(15,23,42,0.04)] sm:grid-cols-[auto_auto_minmax(0,1fr)] sm:gap-3 md:px-7">
            <button disabled={isSaving} onClick={onClose} className="hidden rounded-xl bg-slate-100 px-5 py-3.5 text-xs font-black text-slate-600 hover:bg-slate-200 disabled:opacity-40 sm:block">취소</button>
            <button disabled={isSaving} onClick={addManualDraft} className="flex items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3.5 text-sm font-bold text-blue-800 hover:bg-blue-100 disabled:opacity-40"><Plus size={16} /> 일정 추가</button>
            <button disabled={isSaving || actionableCount === 0} onClick={importSelected} className="flex min-w-0 items-center justify-center gap-2 rounded-xl bg-teal-700 px-3 py-3.5 text-xs font-bold text-white shadow-md hover:bg-teal-800 disabled:opacity-50 sm:text-sm">{isSaving && <LoaderCircle size={16} className="animate-spin" />}{isSaving ? '반영 중...' : `선택 일정 ${actionableCount}건 반영`}</button>
          </div>
        )}
      </div>
    </div>
  );
}
