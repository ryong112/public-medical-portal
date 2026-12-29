'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bell, CalendarDays, CalendarPlus, CalendarRange, Check, ChevronDown, Clock3, FileText, ListChecks, MapPin, Paperclip, Plus, RotateCcw, Search, Siren, Users, X } from 'lucide-react';
import { parseQuickSchedule } from './quick-schedule-input';
import { canChooseForSchedule, filterScheduleSuggestions, isDepartmentHead } from '@/lib/schedule-roster';
import { participantConflicts, type WorkFields } from '@/lib/schedule-assist';
import { offsetDate, workDraft, workError, workValues, type WorkDraft } from '@/lib/work-fields';
import { shiftDateKey } from '@/lib/dashboard-schedules';
import ScheduleWork from './schedule-work';
import DirectTimeInput from '@/app/components/direct-time-input';
import LeaveBatchDrafts from '@/app/components/leave-batch-drafts';
import TeamMemberPicker, { type TeamMember } from '@/app/components/team-member-picker';
import { scheduleCategoryStyles } from '@/lib/schedule-category';
import { getLegacyAttendeeText, getScheduleAttendeeNames, normalizeAttendeeMemberIds } from '@/lib/schedule-team-attendees';
import { changeScheduleOwner, getScheduleOwnerName, normalizeOwnerMemberId } from '@/lib/schedule-team-owner';
import { previewScheduleAttendeeNotifications } from '@/lib/schedule-form-notifications';
import { getLeaveScheduleTitle } from '@/lib/leave-schedule-title';
import { getLeaveBatchEntryError, MAX_LEAVE_BATCH_ENTRIES } from '@/lib/schedule-leave-batch';
import { ANNUAL_LEAVE_PRESETS, buildAnnualLeaveTitle, getHalfDayPart, stripHalfDayPrefix, type AnnualLeavePart } from '@/lib/annual-leave-part';

export type ScheduleType = 'meeting' | 'business_trip' | 'internal' | 'leave' | 'unclassified';
export type AbsenceType = 'annual' | 'early' | 'outing';

export interface NewScheduleInput extends WorkFields {
  title: string;
  date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  is_notice: boolean;
  is_urgent: boolean;
  is_completed: boolean;
  is_todo: boolean;
  schedule_type: ScheduleType;
  absence_type: AbsenceType;
  owner_name?: string | null;
  owner_member_id?: string | null;
  attendee_names?: string[];
  attendee_member_ids?: string[];
  location?: string | null;
  linked_file_ids?: number[];
}

export interface ScheduleRecurrenceSubmission {
  recurrence_type: Exclude<RecurrenceMode, 'none'>;
  weekday: number;
  monthly_week: MonthlyWeek | null;
  starts_on: string;
  ends_on: string;
}

interface ScheduleFormModalProps {
  date: string;
  initialSchedule?: NewScheduleInput & { id?: number | string; recurrence_group_id?: string | null; recurrence_index?: number | null };
  quick?: boolean;
  compact?: boolean;
  workAvailable?: boolean;
  existingSchedules?: Array<NewScheduleInput & { id?: number | string; recurrence_group_id?: string | null; recurrence_index?: number | null }>;
  copyMode?: boolean;
  availableFiles?: Array<{ id: number; name: string; category?: string | null; document_state?: string | null }>;
  people?: string[];
  metadataAvailable?: boolean;
  teamMembers?: TeamMember[];
  teamMembersAvailable?: boolean;
  teamMembersLoading?: boolean;
  teamMembersError?: string | null;
  ownerAssignmentAvailable?: boolean;
  currentMemberId?: string | null;
  recurrenceEditScope?: 'this' | 'future' | 'all';
  publishedSchedule?: boolean;
  onClose: () => void;
  onSubmit: (schedules: NewScheduleInput[], recurrence?: ScheduleRecurrenceSubmission) => Promise<void>;
}

interface ScheduleDraft extends NewScheduleInput {
  manual_title?: string;
  work?: WorkDraft;
  leave_people_changed?: boolean;
  annualLeavePart?: AnnualLeavePart;
  legacy_attendee_names?: string[];
  dateMode: DateMode;
  timeMode: TimeMode;
  recurrenceMode: RecurrenceMode;
  monthlyWeek: MonthlyWeek;
}

interface LeaveBatchState {
  activeIndex: number;
  drafts: ScheduleDraft[];
}

interface StoredScheduleDraft extends ScheduleDraft { leaveBatch?: LeaveBatchState }

const isStoredLeaveBatch = (batch: LeaveBatchState | undefined): batch is LeaveBatchState => Boolean(
  batch && Array.isArray(batch.drafts) && batch.drafts.length >= 2 && batch.drafts.length <= MAX_LEAVE_BATCH_ENTRIES
  && Number.isInteger(batch.activeIndex) && batch.activeIndex >= 0 && batch.activeIndex < batch.drafts.length
  && batch.drafts.every((entry) => entry?.schedule_type === 'leave' && typeof entry.title === 'string' && typeof entry.date === 'string')
  && batch.drafts.some((entry) => entry.title.trim()),
);

type TimeMode = 'both' | 'start' | 'end' | 'none';
type RecurrenceMode = 'none' | 'weekly' | 'biweekly' | 'monthly';
type MonthlyWeek = 'first' | 'second' | 'third' | 'fourth' | 'last';
type DateMode = 'single' | 'range';

const isAnnualLeave = (scheduleType: ScheduleType, absenceType: AbsenceType) => scheduleType === 'leave' && absenceType === 'annual';
const getDraftAnnualLeavePart = (draft: Pick<ScheduleDraft, 'schedule_type' | 'absence_type' | 'title' | 'annualLeavePart'>): AnnualLeavePart => {
  if (!isAnnualLeave(draft.schedule_type, draft.absence_type)) return 'full';
  if (draft.annualLeavePart === 'am' || draft.annualLeavePart === 'pm' || draft.annualLeavePart === 'full') return draft.annualLeavePart;
  return getHalfDayPart(draft.title) ?? 'full';
};
const effectiveScheduleTime = (draft: ScheduleDraft) => {
  if (!isAnnualLeave(draft.schedule_type, draft.absence_type)) {
    const start_time = draft.start_time || null, end_time = draft.end_time || null;
    const timeMode: TimeMode = start_time && end_time ? 'both' : start_time ? 'start' : end_time ? 'end' : 'none';
    return { timeMode, start_time, end_time };
  }
  const { start_time, end_time } = ANNUAL_LEAVE_PRESETS[getDraftAnnualLeavePart(draft)];
  return { timeMode: 'both' as const, start_time, end_time };
};
const getLeaveDraftError = (draft: ScheduleDraft) => getLeaveBatchEntryError({ ...draft, ...effectiveScheduleTime(draft) })
  || (draft.work && workError(draft.work, true, draft.date, draft.start_time, draft.owner_member_id, draft.attendee_member_ids));

const weekdayNames = ['일', '월', '화', '수', '목', '금', '토'];
const monthlyWeekLabels: Record<MonthlyWeek, string> = {
  first: '첫째',
  second: '둘째',
  third: '셋째',
  fourth: '넷째',
  last: '마지막 주',
};

const parseLocalDate = (date: string) => {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day);
};

const formatLocalDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const todayKey = () => formatLocalDate(new Date());

const getRangeDayCount = (startDate: string, endDate: string) => {
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const difference = Date.UTC(endYear, endMonth - 1, endDay) - Date.UTC(startYear, startMonth - 1, startDay);
  return Math.floor(difference / 86_400_000) + 1;
};

const createRecurringDates = (startDate: string, mode: RecurrenceMode, monthlyWeek: MonthlyWeek = 'first') => {
  if (mode === 'none') return [startDate];

  const start = parseLocalDate(startDate);
  const yearEnd = new Date(start.getFullYear(), 11, 31);
  const dates: string[] = [];

  if (mode === 'weekly' || mode === 'biweekly') {
    const cursor = new Date(start);
    const interval = mode === 'weekly' ? 7 : 14;
    while (cursor <= yearEnd) {
      dates.push(formatLocalDate(cursor));
      cursor.setDate(cursor.getDate() + interval);
    }
    return dates;
  }

  const weekday = start.getDay();
  for (let month = start.getMonth(); month <= 11; month += 1) {
    let occurrence: Date;
    if (monthlyWeek === 'last') {
      const lastDay = new Date(start.getFullYear(), month + 1, 0);
      occurrence = new Date(start.getFullYear(), month, lastDay.getDate() - ((lastDay.getDay() - weekday + 7) % 7));
    } else {
      const firstDay = new Date(start.getFullYear(), month, 1);
      const weekIndex = ['first', 'second', 'third', 'fourth'].indexOf(monthlyWeek);
      occurrence = new Date(start.getFullYear(), month, 1 + ((weekday - firstDay.getDay() + 7) % 7) + weekIndex * 7);
    }
    if (occurrence >= start && occurrence <= yearEnd) dates.push(formatLocalDate(occurrence));
  }
  return dates;
};

const addMinutes = (time: string, minutes: number) => {
  const [hour, minute] = time.split(':').map(Number);
  const total = Math.min(hour * 60 + minute + minutes, 23 * 60 + 59);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
};

const getDefaultTimes = (date: string) => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (date !== today) return { start: '10:00', end: '11:00' };

  const roundedTotal = Math.min(Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30, 23 * 60);
  const start = `${String(Math.floor(roundedTotal / 60)).padStart(2, '0')}:${String(roundedTotal % 60).padStart(2, '0')}`;
  return { start, end: addMinutes(start, 60) };
};

const normalizeAbsenceType = (value?: string): AbsenceType => {
  if (value === 'early' || value === 'early_am' || value === 'early_pm') return 'early';
  if (value === 'outing') return 'outing';
  return 'annual';
};

const normalizeAttendees = (value: string) => [...new Set(value.split(/[,，;\n]/u).map((name) => name.trim().replace(/\s+/gu, ' ')).filter(Boolean))];
const normalizeFileIds = (value?: number[]) => [...new Set((Array.isArray(value) ? value : []).filter((id) => Number.isSafeInteger(id) && id > 0))];
const removeStoredDraft = (key: string) => {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in private or restricted browsing sessions.
  }
};

const fieldClassName = 'w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-base font-medium text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100 disabled:text-slate-500 sm:text-sm';

export default function ScheduleFormModal({ date, quick = false, compact = false, workAvailable = false, initialSchedule: source, existingSchedules = [], copyMode = false, availableFiles = [], people = [], metadataAvailable = true, teamMembers = [], teamMembersAvailable = false, teamMembersLoading = false, teamMembersError = null, ownerAssignmentAvailable = false, currentMemberId, recurrenceEditScope = 'this', publishedSchedule = false, onClose, onSubmit }: ScheduleFormModalProps) {
  const initialSchedule = useMemo(() => {
    if (!source || !copyMode) return source;
    const ids = new Set(teamMembers.filter(canChooseForSchedule).map(person => person.id));
    const excluded = (source.attendee_member_ids ?? []).filter(id => !ids.has(id));
    const attendees = source.attendee_member_ids?.filter(id => ids.has(id));
    const ownerRemoved = !!source.owner_member_id && !ids.has(source.owner_member_id) || isDepartmentHead(source.owner_name ?? '');
    return { ...source, attendee_member_ids: attendees,
      attendee_names: filterScheduleSuggestions(source.attendee_names ?? [], teamMembers, existingSchedules)
        .filter(name => !teamMembers.some(m => excluded.includes(m.id) && m.display_name === name)),
      ...(ownerRemoved ? { owner_member_id: null, owner_name: null } : {}),
    };
  }, [source, copyMode, existingSchedules, teamMembers]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const defaults = getDefaultTimes(date);
  const initialTimeMode: TimeMode = initialSchedule
    ? initialSchedule.start_time && initialSchedule.end_time ? 'both' : initialSchedule.start_time ? 'start' : initialSchedule.end_time ? 'end' : 'none'
    : 'both';
  const initialDateMode: DateMode = initialSchedule?.end_date && initialSchedule.end_date > initialSchedule.date ? 'range' : 'single';
  const [dateMode, setDateMode] = useState<DateMode>(initialDateMode);
  const [dateValue, setDateValue] = useState(initialSchedule?.date ?? date);
  const [endDateValue, setEndDateValue] = useState(initialSchedule?.end_date ?? initialSchedule?.date ?? date);
  const initialAnnualLeave = initialSchedule?.schedule_type === 'leave' && normalizeAbsenceType(initialSchedule.absence_type) === 'annual';
  const [title, setTitle] = useState(() => initialAnnualLeave && initialSchedule ? stripHalfDayPrefix(initialSchedule.title) : initialSchedule?.title ?? '');
  const [leavePeopleChanged, setLeavePeopleChanged] = useState(false);
  const [timeMode, setTimeMode] = useState<TimeMode>(initialTimeMode);
  const [timeDraftVersion, setTimeDraftVersion] = useState(0);
  const [startTime, setStartTime] = useState(initialSchedule?.start_time?.slice(0, 5) ?? '');
  const [endTime, setEndTime] = useState(initialSchedule?.end_time?.slice(0, 5) ?? '');
  const [isNotice, setIsNotice] = useState(initialSchedule?.is_notice ?? false);
  const [isTodo, setIsTodo] = useState(initialSchedule?.is_todo ?? false);
  const [isUrgent, setIsUrgent] = useState(initialSchedule?.is_urgent ?? false);
  const [scheduleType, setScheduleType] = useState<ScheduleType>(initialSchedule?.schedule_type ?? 'unclassified');
  const [absenceType, setAbsenceType] = useState<AbsenceType>(normalizeAbsenceType(initialSchedule?.absence_type));
  const [annualLeavePart, setAnnualLeavePart] = useState<AnnualLeavePart>(() => initialAnnualLeave && initialSchedule ? getHalfDayPart(initialSchedule.title) ?? 'full' : 'full');
  const [ownerName, setOwnerName] = useState(initialSchedule?.owner_name ?? '');
  const [ownerMemberId, setOwnerMemberId] = useState(() => normalizeOwnerMemberId(initialSchedule?.owner_member_id));
  const [attendees, setAttendees] = useState(initialSchedule?.attendee_names?.join(', ') ?? '');
  const [attendeeMemberIds, setAttendeeMemberIds] = useState(() => normalizeAttendeeMemberIds(initialSchedule?.attendee_member_ids));
  const [attendeeBaselineIds, setAttendeeBaselineIds] = useState(() => normalizeAttendeeMemberIds(initialSchedule?.attendee_member_ids));
  const [location, setLocation] = useState(initialSchedule?.location ?? '');
  const [linkedFileIds, setLinkedFileIds] = useState(() => normalizeFileIds(initialSchedule?.linked_file_ids));
  const [fileSearch, setFileSearch] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(Boolean(initialSchedule?.owner_name && !initialSchedule.owner_member_id || initialSchedule?.attendee_names?.length && !initialSchedule?.attendee_member_ids?.length || initialSchedule?.location || initialSchedule?.linked_file_ids?.length));
  const [recurrenceMode, setRecurrenceMode] = useState<RecurrenceMode>('none');
  const [monthlyWeek, setMonthlyWeek] = useState<MonthlyWeek>('first');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [savedDraft, setSavedDraft] = useState<StoredScheduleDraft | null>(null);
  const [leaveBatch, setLeaveBatch] = useState<LeaveBatchState | null>(null);
  const [expanded, setExpanded] = useState(!compact && !quick);
  const [interpret, setInterpret] = useState(!initialSchedule);
  const [manualType, setManualType] = useState(Boolean(initialSchedule));
  const [work, setWork] = useState(() => workDraft(copyMode ? null : initialSchedule));
  const typed = useMemo(() => interpret ? parseQuickSchedule(title, date) : null, [title, date, interpret]);
  const parsedTitle = typed && (typed.hasDate || typed.hasTime || !manualType && typed.schedule.schedule_type !== 'unclassified')
    ? (manualType && typed.schedule.schedule_type !== scheduleType ? typed.rawBody : typed.schedule.title) : title;
  const rawTitle = typed?.hasTime || typed?.hasDate;
  const typedTitle = !interpret || !typed ? title : parsedTitle;
  const typedTime = useRef(false);
  const typedDate = useRef(false);
  const previousDate = useRef(date);
  const previousTime = useRef({ start: '', end: '', mode: initialTimeMode });
  const handleTitle = (value: string) => {
    setError('');
    setTitle(value);
    if (!interpret) return;
    const parsed = parseQuickSchedule(value, date);
    const fields = parsed.schedule;
    if (!manualType) {
      // Text suggesting an absence never selects or notifies another person.
      const leave = fields.schedule_type === 'leave';
      const clearLeave = /^(?:(?:오전|오후)\s*)?(연차|반차|휴가|외출|조퇴)(?:[)）:：\s]|$)/u.test(parsed.rawBody);
      setScheduleType(leave && !clearLeave ? 'unclassified' : fields.schedule_type);
      if (leave && clearLeave) {
        setAbsenceType(fields.absence_type);
        setAnnualLeavePart(parsed.part as AnnualLeavePart);
      }
    }
    if (parsed.hasDate && !parsed.warnings.length && dateMode === 'single') {
      if (!typedDate.current) previousDate.current = dateValue;
      typedDate.current = true;
      setDateValue(fields.date); setEndDateValue(fields.date);
    } else if (typedDate.current) {
      typedDate.current = false; setDateValue(previousDate.current); setEndDateValue(previousDate.current);
    }
    if (parsed.hasTime && !parsed.warnings.length) {
      if (!typedTime.current) previousTime.current = { start: startTime, end: endTime, mode: timeMode };
      typedTime.current = true;
      setTimeMode(fields.end_time ? 'both' : 'start');
      setStartTime(fields.start_time ?? ''); setEndTime(fields.end_time ?? '');
    } else if (typedTime.current) {
      typedTime.current = false;
      setTimeMode(previousTime.current.mode); setStartTime(previousTime.current.start); setEndTime(previousTime.current.end);
    }
  };
  const commitTitle = () => {
    if (!interpret || typed?.warnings.length || !title.trim()) return;
    typedTime.current = false;
    typedDate.current = false;
    setTitle(typedTitle); setInterpret(false);
  };
  const literalTitle = () => {
    if (typedTime.current) {
      setTimeMode(previousTime.current.mode); setStartTime(previousTime.current.start); setEndTime(previousTime.current.end);
    }
    if (typedDate.current) { setDateValue(previousDate.current); setEndDateValue(previousDate.current); }
    setInterpret(false); if (!manualType) setScheduleType('unclassified'); setError('');
    titleRef.current?.focus();
  };
  const draftStorageKey = `schedule-draft:${date}`;
  // Keep original linked-name snapshots out of the editable legacy input, even
  // after a selected ID is removed or the team list arrives asynchronously.
  const legacyAttendeeText = teamMembersAvailable ? getLegacyAttendeeText(attendees, attendeeBaselineIds, teamMembers) : attendees;
  const leaveTitle = getLeaveScheduleTitle({
    scheduleType,
    absenceType,
    manualTitle: typedTitle,
    ownerMemberId,
    ownerName,
    attendeeMemberIds,
    members: teamMembers,
    // Merely loading the roster must not replace an edited custom leave title.
    autoEnabled: !initialSchedule || copyMode || initialSchedule.schedule_type !== 'leave' || leavePeopleChanged,
  });
  const annualLeave = isAnnualLeave(scheduleType, absenceType);
  const annualPreset = ANNUAL_LEAVE_PRESETS[annualLeavePart];
  const effectiveTitle = annualLeave ? buildAnnualLeaveTitle(leaveTitle.title, annualLeavePart) : leaveTitle.title;
  const displayTitle = annualLeave && annualLeavePart !== 'full' && leaveTitle.automatic ? effectiveTitle : leaveTitle.automatic ? leaveTitle.displayTitle : title;
  const showManualHalfPrefix = !interpret && annualLeave && annualLeavePart !== 'full' && !leaveTitle.automatic;

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    titleRef.current?.focus({ preventScroll: true });
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      dialog?.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (initialSchedule) return;
    let restoreTimer: number | undefined;
    try {
      const stored = window.localStorage.getItem(draftStorageKey);
      if (!stored) return;
      const parsed = JSON.parse(stored) as StoredScheduleDraft | null;
      if (parsed && (isStoredLeaveBatch(parsed.leaveBatch) || parsed.title?.trim())) restoreTimer = window.setTimeout(() => setSavedDraft(parsed), 0);
    } catch {
      removeStoredDraft(draftStorageKey);
    }
    return () => {
      if (restoreTimer !== undefined) window.clearTimeout(restoreTimer);
    };
  }, [draftStorageKey, initialSchedule]);

  const currentDraft = useMemo<ScheduleDraft>(() => ({
      title: effectiveTitle,
      manual_title: typedTitle,
      work,
      leave_people_changed: leavePeopleChanged,
      ...(annualLeave ? { annualLeavePart } : {}),
      date: dateValue,
      end_date: dateMode === 'range' ? endDateValue : null,
      start_time: timeMode === 'both' || timeMode === 'start' ? startTime : null,
      end_time: timeMode === 'both' || timeMode === 'end' ? endTime : null,
      is_notice: isNotice,
      is_urgent: isUrgent,
      is_completed: false,
      is_todo: isTodo,
      schedule_type: scheduleType,
      absence_type: absenceType,
      owner_name: getScheduleOwnerName(ownerName, ownerMemberId, teamMembers),
      owner_member_id: ownerMemberId,
      attendee_names: teamMembersAvailable ? getScheduleAttendeeNames(legacyAttendeeText, attendeeMemberIds, teamMembers) : normalizeAttendees(legacyAttendeeText),
      attendee_member_ids: attendeeMemberIds,
      ...(teamMembersAvailable ? { legacy_attendee_names: normalizeAttendees(legacyAttendeeText) } : {}),
      location: location.trim() || null,
      linked_file_ids: linkedFileIds,
      dateMode,
      timeMode,
      recurrenceMode,
      monthlyWeek,
  }), [absenceType, annualLeave, annualLeavePart, attendeeMemberIds, dateMode, dateValue, effectiveTitle, endDateValue, endTime, isNotice, isTodo, isUrgent, leavePeopleChanged, legacyAttendeeText, linkedFileIds, location, monthlyWeek, ownerName, ownerMemberId, recurrenceMode, scheduleType, startTime, teamMembers, teamMembersAvailable, timeMode, typedTitle, work]);
  const batchDrafts = useMemo(() => leaveBatch?.drafts.map((draft, index) => index === leaveBatch.activeIndex ? currentDraft : draft), [leaveBatch, currentDraft]);
  // Keep manual draft times intact so switching away from 연차 restores them.
  // Apply the fixed hours at every save/preview, including restored batch drafts.
  const submittedTime = effectiveScheduleTime(currentDraft);

  useEffect(() => {
    if (initialSchedule || (!currentDraft.title && !batchDrafts)) return;
    const draft: StoredScheduleDraft = {
      ...currentDraft,
      ...(batchDrafts && leaveBatch ? { leaveBatch: { activeIndex: leaveBatch.activeIndex, drafts: batchDrafts } } : {}),
    };
    try {
      window.localStorage.setItem(draftStorageKey, JSON.stringify(draft));
    } catch {
      // Draft storage must never prevent the user from saving the schedule.
    }
  }, [batchDrafts, currentDraft, draftStorageKey, initialSchedule, leaveBatch]);

  const loadDraft = (draft: ScheduleDraft) => {
    // Restore or deletion may replace a draft at the same list index.
    setTimeDraftVersion((version) => version + 1);
    const annual = isAnnualLeave(draft.schedule_type, draft.absence_type);
    const rawTitle = draft.manual_title ?? draft.title;
    setTitle(annual ? stripHalfDayPrefix(rawTitle) : rawTitle);
    setInterpret(false);
    setManualType(true);
    setExpanded(true);
    setWork(draft.work ?? workDraft());
    setLeavePeopleChanged(draft.leave_people_changed ?? false);
    setDateValue(draft.date);
    setEndDateValue(draft.end_date ?? draft.date);
    setDateMode(draft.dateMode ?? (draft.end_date ? 'range' : 'single'));
    setStartTime(draft.start_time ?? '');
    setEndTime(draft.end_time ?? '');
    setTimeMode(draft.timeMode ?? (draft.start_time && draft.end_time ? 'both' : draft.start_time ? 'start' : draft.end_time ? 'end' : 'none'));
    setIsNotice(draft.is_notice);
    setIsTodo(draft.is_todo);
    setIsUrgent(draft.is_urgent);
    setScheduleType(draft.schedule_type);
    setAbsenceType(normalizeAbsenceType(draft.absence_type));
    setAnnualLeavePart(getDraftAnnualLeavePart(draft));
    setOwnerName(draft.owner_name ?? '');
    setOwnerMemberId(normalizeOwnerMemberId(draft.owner_member_id));
    setAttendees((draft.legacy_attendee_names ?? draft.attendee_names)?.join(', ') ?? '');
    setAttendeeMemberIds(normalizeAttendeeMemberIds(draft.attendee_member_ids));
    setAttendeeBaselineIds(draft.legacy_attendee_names ? [] : normalizeAttendeeMemberIds(draft.attendee_member_ids));
    setLocation(draft.location ?? '');
    setLinkedFileIds(normalizeFileIds(draft.linked_file_ids));
    setDetailsOpen(Boolean(draft.owner_name && !draft.owner_member_id || draft.legacy_attendee_names?.length || draft.attendee_names?.length && !draft.attendee_member_ids?.length || draft.location || draft.linked_file_ids?.length));
    setRecurrenceMode(draft.recurrenceMode ?? 'none');
    setMonthlyWeek(draft.monthlyWeek ?? 'first');
    setFileSearch('');
    setError('');
  };

  const restoreDraft = () => {
    if (!savedDraft) return;
    // Re-check saved selections after a rename, including every entry of a leave batch.
    const excluded = new Set(teamMembers.filter(member => isDepartmentHead(member.display_name)).map(member => member.id));
    const eligibleNames = (values?: string[]) => values && filterScheduleSuggestions(values, teamMembers, existingSchedules);
    const restore = (draft: ScheduleDraft): ScheduleDraft => ({
      ...draft,
      ...(excluded.has(draft.owner_member_id ?? '') || isDepartmentHead(draft.owner_name ?? '') ? { owner_member_id: null, owner_name: null } : {}),
      attendee_member_ids: draft.attendee_member_ids?.filter(id => !excluded.has(id)),
      attendee_names: eligibleNames(draft.attendee_names),
      legacy_attendee_names: eligibleNames(draft.legacy_attendee_names),
      work: draft.work && excluded.has(draft.work.delegate) ? { ...draft.work, delegate: '' } : draft.work,
    });
    const batch = isStoredLeaveBatch(savedDraft.leaveBatch)
      ? { ...savedDraft.leaveBatch, drafts: savedDraft.leaveBatch.drafts.map(restore) } : null;
    setLeaveBatch(batch);
    loadDraft(batch ? batch.drafts[batch.activeIndex] : restore(savedDraft));
    setSavedDraft(null);
  };

  // DirectTimeInput only publishes valid times. Don't carry a previous valid
  // value into a save or another leave draft while a rejected edit is visible.
  const focusInvalidTime = () => {
    const input = dialogRef.current?.querySelector<HTMLInputElement>('input[data-direct-time][aria-invalid="true"]:enabled');
    const section = input?.closest('details');
    if (section) section.open = true;
    input?.focus();
    return Boolean(input);
  };

  const addLeaveDraft = () => {
    if (initialSchedule || copyMode || isSaving || scheduleType !== 'leave' || (batchDrafts?.length ?? 1) >= MAX_LEAVE_BATCH_ENTRIES) return;
    if (focusInvalidTime()) return;
    const entryError = getLeaveDraftError(currentDraft);
    if (entryError) { setError(entryError); return; }
    const next: ScheduleDraft = {
      title: '', manual_title: '', date: dateValue, end_date: null, start_time: null, end_time: null,
      schedule_type: 'leave', absence_type: 'annual', is_notice: false, is_todo: false, is_urgent: false, is_completed: false,
      annualLeavePart: 'full',
      dateMode: 'single', timeMode: 'none', recurrenceMode: 'none', monthlyWeek: 'first',
    };
    const drafts = [...(batchDrafts ?? [currentDraft]), next];
    setLeaveBatch({ activeIndex: drafts.length - 1, drafts });
    loadDraft(next);
  };

  const selectLeaveDraft = (index: number) => {
    if (!leaveBatch || !batchDrafts?.[index] || index === leaveBatch.activeIndex || isSaving) return;
    if (focusInvalidTime()) return;
    setLeaveBatch({ activeIndex: index, drafts: batchDrafts });
    loadDraft(batchDrafts[index]);
  };

  const removeLeaveDraft = (index: number) => {
    if (!leaveBatch || !batchDrafts?.[index] || isSaving) return;
    if (index !== leaveBatch.activeIndex && focusInvalidTime()) return;
    const drafts = batchDrafts.filter((_, draftIndex) => draftIndex !== index);
    const activeIndex = Math.min(leaveBatch.activeIndex - Number(index < leaveBatch.activeIndex), drafts.length - 1);
    setLeaveBatch(drafts.length > 1 ? { activeIndex, drafts } : null);
    if (index === leaveBatch.activeIndex) loadDraft(drafts[activeIndex]);
    if (drafts.length === 1 && !drafts[0].title.trim()) removeStoredDraft(draftStorageKey);
    setError('');
  };

  const leaveBatchPayload = (draft: ScheduleDraft): NewScheduleInput => {
    const { start_time, end_time } = effectiveScheduleTime(draft);
    return {
      ...(workAvailable && draft.work ? workValues(draft.work, true) : {}),
      title: isAnnualLeave(draft.schedule_type, draft.absence_type)
        ? buildAnnualLeaveTitle(draft.title, getDraftAnnualLeavePart(draft)) : draft.title.trim(),
      date: draft.date, end_date: draft.end_date, start_time, end_time,
      schedule_type: 'leave', absence_type: draft.absence_type,
      is_notice: draft.is_notice, is_todo: draft.is_todo, is_urgent: draft.is_urgent, is_completed: false,
      ...(teamMembersAvailable ? { attendee_member_ids: draft.attendee_member_ids ?? [] } : {}),
      ...(metadataAvailable ? {
        owner_name: draft.owner_name ?? null,
        ...(ownerAssignmentAvailable ? { owner_member_id: draft.owner_member_id ?? null } : {}),
        attendee_names: draft.attendee_names ?? [], location: draft.location ?? null, linked_file_ids: draft.linked_file_ids ?? [],
      } : {}),
    };
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSaving || focusInvalidTime()) return;
    if (!dateValue) { setError('날짜를 입력해 주세요.'); return; }
    if (typed?.warnings.length) { setError(typed.warnings[0]); return; }
    if (typed?.hasTime && annualLeave && (typed.schedule.start_time !== annualPreset.start_time
      || typed.schedule.end_time && typed.schedule.end_time !== annualPreset.end_time)) {
      setExpanded(true);
      setError('연차와 반차는 시간이 고정됩니다. 제목의 시간을 지우거나 휴가 유형을 변경해 주세요.');
      return;
    }
    const excluded = new Set(teamMembers.filter(member => isDepartmentHead(member.display_name)).map(m => m.id));
    const original = !copyMode ? initialSchedule : undefined;
    for (const [index, draft] of (batchDrafts ?? [currentDraft]).entries()) {
      if (draft.owner_member_id && draft.owner_member_id !== original?.owner_member_id && excluded.has(draft.owner_member_id)
        || draft.attendee_member_ids?.some(id => excluded.has(id) && !original?.attendee_member_ids?.includes(id))
        || draft.work?.delegate && draft.work.delegate !== original?.handoff_member_id && excluded.has(draft.work.delegate)) {
        selectLeaveDraft(index); setError('선택할 수 없는 팀원이 있습니다. 해당 선택을 해제해 주세요.'); return;
      }
      if (draft.work && !editingMultipleOccurrences) {
        const leave = draft.schedule_type === 'leave';
        const invalid = workError(draft.work, leave, draft.date, draft.start_time, draft.owner_member_id, draft.attendee_member_ids);
        if (invalid) { selectLeaveDraft(index); setError(invalid); return; }
        if (!workAvailable && (leave ? draft.work.delegate || draft.work.notes : draft.work.due)) {
          setError('인수인계와 자료 마감 연결을 확인한 뒤 다시 시도해 주세요.'); return;
        }
      }
    }
    if (batchDrafts) {
      for (const [index, draft] of batchDrafts.entries()) {
        const entryError = getLeaveDraftError(draft);
        if (entryError) {
          selectLeaveDraft(index);
          setError(`휴가 ${index + 1}번: ${entryError}`);
          return;
        }
      }
      setIsSaving(true);
      setError('');
      try {
        await onSubmit(batchDrafts.map(leaveBatchPayload));
        removeStoredDraft(draftStorageKey);
      } catch (submitError) {
        setError(submitError instanceof Error ? submitError.message : '휴가 일정을 등록하지 못했습니다.');
        setIsSaving(false);
      }
      return;
    }
    if (!effectiveTitle) {
      setError(scheduleType === 'leave' ? '휴가자를 선택하거나 일정 제목을 입력해 주세요.' : '일정 제목을 입력해 주십시오.');
      return;
    }
    if (effectiveTitle.length > 500) {
      setError('일정 제목은 500자 이내로 입력해 주세요.');
      return;
    }
    if (dateMode === 'range' && endDateValue <= dateValue) {
      setError('기간 일정의 종료일은 시작일보다 늦어야 합니다.');
      return;
    }
    if (!annualLeave && dateMode === 'single' && timeMode === 'both' && endTime && startTime && endTime <= startTime) {
      setError('종료 시간은 시작 시간보다 늦어야 합니다.');
      return;
    }

    setIsSaving(true);
    setError('');
    try {
      const schedule: NewScheduleInput = {
        ...(workAvailable && !editingMultipleOccurrences ? workValues(work, scheduleType === 'leave', original) : {}),
        title: effectiveTitle,
        date: dateValue,
        end_date: dateMode === 'range' ? endDateValue : null,
        start_time: submittedTime.start_time,
        end_time: submittedTime.end_time,
        is_notice: isNotice,
        is_urgent: isUrgent,
        is_completed: copyMode ? false : initialSchedule?.is_completed ?? false,
        is_todo: isTodo,
        schedule_type: scheduleType,
        absence_type: absenceType,
        ...(teamMembersAvailable ? { attendee_member_ids: attendeeMemberIds } : {}),
        ...(metadataAvailable ? {
          owner_name: getScheduleOwnerName(ownerName, ownerMemberId, teamMembers),
          ...(ownerAssignmentAvailable ? { owner_member_id: ownerMemberId } : {}),
          attendee_names: teamMembersAvailable ? getScheduleAttendeeNames(legacyAttendeeText, attendeeMemberIds, teamMembers) : normalizeAttendees(attendees),
          location: location.trim() || null,
          linked_file_ids: linkedFileIds,
        } : {}),
      };
      const recurringDates = initialSchedule || dateMode === 'range' ? [dateValue] : createRecurringDates(dateValue, recurrenceMode, monthlyWeek);
      if (recurringDates.length === 0) throw new Error('선택한 연도 안에 해당 반복 일정이 없습니다. 시작일 또는 반복 방식을 바꿔 주세요.');
      const recurrence = !initialSchedule && dateMode === 'single' && recurrenceMode !== 'none'
        ? {
            recurrence_type: recurrenceMode,
            weekday: parseLocalDate(dateValue).getDay(),
            monthly_week: recurrenceMode === 'monthly' ? monthlyWeek : null,
            starts_on: dateValue,
            ends_on: `${parseLocalDate(dateValue).getFullYear()}-12-31`,
          } satisfies ScheduleRecurrenceSubmission
        : undefined;
      await onSubmit(
        recurringDates.map((recurringDate) => ({ ...schedule, ...(schedule.materials_due_date ? { materials_due_date: offsetDate(schedule.materials_due_date, dateValue, recurringDate) } : {}), date: recurringDate, end_date: dateMode === 'range' ? endDateValue : null })),
        recurrence,
      );
      if (!initialSchedule) removeStoredDraft(draftStorageKey);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '일정을 등록하지 못했습니다.');
      setIsSaving(false);
    }
  };

  const attendeeNames = normalizeAttendees(legacyAttendeeText);
  const selectedFiles = linkedFileIds.map((id) => availableFiles.find((file) => file.id === id) ?? { id, name: '문서 #' + id + ' (현재 목록에서 확인할 수 없음)' });
  const filteredFiles = availableFiles.filter((file) => [file.name, file.category].filter(Boolean).join(' ').toLocaleLowerCase().includes(fileSearch.trim().toLocaleLowerCase()));
  const personSuggestions = filterScheduleSuggestions([...new Set(people.map(person => person.trim()).filter(Boolean))], teamMembers, existingSchedules);
  const recurringDates = createRecurringDates(dateValue, recurrenceMode, monthlyWeek);
  const recurrenceCount = recurringDates.length;
  const editingMultipleOccurrences = !copyMode && Boolean(initialSchedule) && recurrenceEditScope !== 'this';
  const conflicts = useMemo(() => {
    const original = copyMode ? undefined : initialSchedule;
    const excluded = new Set<string>();
    if (original?.id != null) excluded.add(String(original.id));
    const entries = (batchDrafts ?? [currentDraft]).map(draft => ({ ...draft, ...effectiveScheduleTime(draft) }));
    if (recurrenceEditScope !== 'this' && original?.recurrence_group_id) {
      const group = existingSchedules.filter(item => item.recurrence_group_id === original.recurrence_group_id
        && (recurrenceEditScope === 'all' || item.recurrence_index != null && item.recurrence_index >= (original.recurrence_index ?? 0)));
      for (const item of group) excluded.add(String(item.id));
      const candidates = group.map(item => ({ ...entries[0], date: offsetDate(item.date, original.date, dateValue),
        end_date: item.end_date ? offsetDate(item.end_date, original.date, dateValue) : null }));
      return participantConflicts(candidates, existingSchedules, teamMembers, excluded);
    }
    if (!initialSchedule && dateMode === 'single' && recurrenceMode !== 'none') {
      const candidates = createRecurringDates(dateValue, recurrenceMode, monthlyWeek).map(day => ({ ...entries[0], date: day }));
      return participantConflicts(candidates, existingSchedules, teamMembers, excluded);
    }
    return participantConflicts(entries, existingSchedules, teamMembers, excluded);
  }, [batchDrafts, copyMode, currentDraft, dateMode, dateValue, existingSchedules, initialSchedule, monthlyWeek, recurrenceEditScope, recurrenceMode, teamMembers]);
  const notifications = editingMultipleOccurrences ? null : previewScheduleAttendeeNotifications({
    current: {
      title: effectiveTitle,
      date: dateValue,
      end_date: dateMode === 'range' ? endDateValue : null,
      start_time: submittedTime.start_time,
      end_time: submittedTime.end_time,
      location: metadataAvailable ? location.trim() || null : initialSchedule?.location,
      attendee_member_ids: attendeeMemberIds,
    },
    original: copyMode ? undefined : initialSchedule,
    members: teamMembers,
    actorMemberId: currentMemberId,
    supportsNotifications: teamMembersAvailable && !teamMembersError,
    published: publishedSchedule && !copyMode,
  });
  const notificationNames = notifications?.map((member) => teamMembers.some((other) => other.id !== member.id && other.display_name === member.display_name)
    ? `${member.display_name} @${member.handle.replace(/^@/u, '')}`
    : member.display_name);
  const parsedTimeLabel = (value: string | null) => {
    if (!value) return '';
    const hours = Number(value.slice(0, 2));
    return (hours >= 12 ? '오후 ' : '오전 ') + (hours % 12 || 12) + ':' + value.slice(3, 5);
  };
  const dateSummary = dateValue ? (dateValue === todayKey() ? '오늘 ' : dateValue === shiftDateKey(todayKey(), 1) ? '내일 ' : '') + Number(dateValue.slice(5, 7)) + '월 ' + Number(dateValue.slice(8)) + '일(' + weekdayNames[parseLocalDate(dateValue).getDay()] + ')' : '날짜 선택';
  const timeSummary = [parsedTimeLabel(submittedTime.start_time), parsedTimeLabel(submittedTime.end_time)].filter(Boolean).join(' – ') || '시간 미정';
  const scheduleTitle = quick ? '빠른 일정 입력' : copyMode ? '일정 복사' : initialSchedule ? '일정 수정' : '일정 추가';
  const me = teamMembers.find(member => member.id === currentMemberId && canChooseForSchedule(member));
  const changeDay = (day: string) => {
    if (typed?.hasDate) commitTitle();
    if (day && dateValue && work.due && work.due <= dateValue) setWork({ ...work, due: offsetDate(work.due, dateValue, day) });
    setDateValue(day);
    if (dateMode === 'single') setEndDateValue(day);
    else if (day && day >= endDateValue) setEndDateValue(shiftDateKey(day, 1));
    setError('');
  };
  const today = todayKey();
  const toggleFile = (id: number) => setLinkedFileIds((current) => current.includes(id) ? current.filter((fileId) => fileId !== id) : [...current, id]);
  const changeOwner = (memberIds: string[]) => {
    const next = changeScheduleOwner(ownerMemberId, memberIds, ownerName, teamMembers);
    setOwnerMemberId(next.ownerMemberId);
    setOwnerName(next.ownerName);
    setLeavePeopleChanged(true);
    setError('');
  };
  const changeAttendeeMembers = (memberIds: string[]) => {
    setAttendeeMemberIds(memberIds);
    setLeavePeopleChanged(true);
    setError('');
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={formId + '-heading'}
      aria-describedby={formId + '-description'}
      aria-modal="true"
      onCancel={(event) => { event.preventDefault(); if (!isSaving) onClose(); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || isSaving) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === 'Enter') event.preventDefault();
          return;
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          const form = event.currentTarget.querySelector('form');
          if (event.target instanceof HTMLInputElement && event.target.hasAttribute('data-direct-time')) event.target.blur();
          requestAnimationFrame(() => form?.requestSubmit());
          return;
        }
        if (event.key !== 'Tab') return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary, [href], [tabindex="0"]')).filter((item) => item.getClientRects().length > 0 && !item.closest('[inert]'));
        const first = items[0];
        const last = items.at(-1);
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }}
      data-compact={!expanded || undefined}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-4xl data-[compact]:max-w-[620px] overflow-hidden rounded-[22px] bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/55 backdrop:backdrop-blur-sm sm:rounded-3xl"
    >
      <form onSubmit={handleSubmit} noValidate={Boolean(leaveBatch)} aria-busy={isSaving} className="flex max-h-[calc(100dvh-1.5rem)] flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><CalendarPlus size={21} /></span>
            <div>
              <h2 id={formId + '-heading'} className="text-lg font-extrabold text-slate-900">{scheduleTitle}</h2>
              <p id={formId + '-description'} className="sr-only">제목과 날짜를 입력하세요. 나머지 정보는 선택할 수 있습니다.</p>
            </div>
          </div>
          <button type="button" disabled={isSaving} onClick={onClose} aria-label={quick ? '닫기' : '일정 창 닫기'} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 disabled:opacity-40"><X size={20} /></button>
        </header>

        <div inert={isSaving} className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-3.5 py-4 sm:px-5">
          {savedDraft && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 p-3">
              <RotateCcw size={17} className="shrink-0 text-blue-600" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-700">작성 중이던 일정이 있습니다.</p>
                <p className="mt-0.5 truncate text-xs text-slate-500">{isStoredLeaveBatch(savedDraft.leaveBatch) ? `휴가 ${savedDraft.leaveBatch.drafts.length}건` : savedDraft.title}</p>
              </div>
              <button type="button" onClick={restoreDraft} className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-bold text-white">복원</button>
              <button type="button" onClick={() => { removeStoredDraft(draftStorageKey); setSavedDraft(null); }} className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-slate-600">삭제</button>
            </div>
          )}

          <div className="flex min-w-0 items-end gap-2">
            <label className="block min-w-0 flex-1" data-schedule-form-title>
              <span className="mb-2 block text-sm font-bold text-slate-700">일정 제목 <span className="ml-1 text-xs font-medium text-slate-500">{leaveTitle.automatic ? '자동' : interpret ? '날짜와 시간도 같이 입력할 수 있어요' : '필수'}</span></span>
              <div className="relative">
                {showManualHalfPrefix && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center whitespace-nowrap text-sm font-bold text-orange-800">{annualPreset.prefix})</span>}
                <input ref={titleRef} required maxLength={500} name="title" value={displayTitle} readOnly={leaveTitle.automatic} data-leave-auto-title={leaveTitle.automatic ? 'true' : undefined} onChange={event => handleTitle(event.target.value)} autoComplete="off" enterKeyHint="done" placeholder={showManualHalfPrefix ? '이름 입력 또는 담당자 선택' : scheduleType === 'leave' ? '휴가자를 선택하면 이름이 자동 입력됩니다' : interpret ? '내일 1630 팀회의' : '일정 제목'} className={fieldClassName + (leaveTitle.automatic ? ' border-orange-200 bg-orange-50/50 text-orange-900' : showManualHalfPrefix ? ' pl-[5.4rem]' : '')} />
              </div>
            </label>
            {!initialSchedule && !copyMode && scheduleType === 'leave' && <button type="button" data-leave-batch-add onClick={addLeaveDraft} disabled={isSaving || (batchDrafts?.length ?? 1) >= MAX_LEAVE_BATCH_ENTRIES} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-orange-200 bg-orange-50 px-3 text-xs font-bold text-orange-800 transition-colors hover:bg-orange-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-600 disabled:opacity-50"><Plus size={15} aria-hidden="true" />추가 입력</button>}
          </div>
          {(!expanded || rawTitle || typed?.warnings.length || typedTitle !== title && !leaveTitle.automatic) && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-teal-100 bg-teal-50/70 px-3 py-2 text-sm font-semibold text-teal-950" data-entry-summary>
              <CalendarDays size={15} />
              {typed?.warnings.length ? <span className="text-amber-900">{typed.warnings[0]}</span> : <>
                <span>{dateSummary}</span><span>·</span><span>{timeSummary}</span>
                <span className="rounded-md bg-white px-1.5 py-0.5 text-xs text-slate-700">{scheduleType === 'leave' ? absenceType === 'annual' ? annualPreset.label : absenceType === 'early' ? '조퇴' : '외출' : scheduleCategoryStyles[scheduleType === 'unclassified' ? 'general' : scheduleType].label}</span>
                {typedTitle && typedTitle !== title && !leaveTitle.automatic && <span className="min-w-0 truncate">{typedTitle}</span>}
              </>}
              {interpret && title && (rawTitle || typed?.warnings.length || typedTitle !== title || scheduleType !== 'unclassified') && <button type="button" onClick={literalTitle} className="ml-auto min-h-7 text-xs font-medium text-teal-800 underline underline-offset-4">원문 그대로</button>}
            </div>
          )}
          {!expanded && <div className="flex flex-wrap items-center gap-2">
            {[{ label: '오늘', value: today }, { label: '내일', value: shiftDateKey(today, 1) }].map(({ label, value }) =>
              <button type="button" key={label} onClick={() => changeDay(value)} aria-pressed={dateValue === value} className="min-h-9 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 aria-pressed:border-teal-300 aria-pressed:bg-teal-50 aria-pressed:text-teal-900">{label}</button>)}
            <input type="date" aria-label="일정 날짜" required value={dateValue} onChange={event => changeDay(event.target.value)} className="min-h-9 min-w-0 max-w-36 rounded-lg border border-slate-200 bg-white px-2 text-sm font-medium text-slate-800" />
            {me && ownerAssignmentAvailable && <button type="button" aria-pressed={ownerMemberId === me.id} onClick={() => changeOwner(ownerMemberId === me.id ? [] : [me.id])} className="min-h-9 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 aria-pressed:border-teal-300 aria-pressed:bg-teal-50 aria-pressed:text-teal-900">{scheduleType === 'leave' ? '내 휴가' : '내가 담당'}</button>}
            <button type="button" onClick={() => { setExpanded(true); if (!typed?.warnings.length) commitTitle(); }} className="ml-auto flex min-h-9 items-center gap-1 rounded-lg px-2 text-sm font-bold text-teal-800 hover:bg-teal-50">상세 설정 <ChevronDown size={15} /></button>
            <p className="w-full text-xs text-slate-500">상세 설정에서 시간·유형·참석자·장소·자료·반복을 조정할 수 있습니다.</p>
          </div>}
          {leaveTitle.automatic && <span role="status" aria-live="polite" data-leave-title-preview className="sr-only">자동 제목: {displayTitle}</span>}
          {batchDrafts && leaveBatch && <LeaveBatchDrafts items={batchDrafts.map((draft) => ({ title: draft.title, date: draft.date, endDate: draft.end_date, absenceType: draft.absence_type }))} activeIndex={leaveBatch.activeIndex} onSelect={selectLeaveDraft} onRemove={removeLeaveDraft} disabled={isSaving} />}

          {expanded && <div key={leaveBatch?.activeIndex ?? 'single'} data-schedule-form-grid className="grid items-start gap-3 md:grid-cols-[minmax(0,1.06fr)_minmax(0,1fr)]">
          <section aria-labelledby={formId + '-timing'} className="min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4">
          <h3 id={formId + '-timing'} className="sr-only"><CalendarDays size={16} className="text-blue-600" aria-hidden="true" />일정 정보</h3>
          <fieldset className="min-w-0">
            <legend className="sr-only">날짜</legend>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-xl bg-slate-100 p-1">
                <button type="button" aria-pressed={dateMode === 'single'} onClick={() => { setDateMode('single'); setEndDateValue(dateValue); setRecurrenceMode('none'); setError(''); }} className={'rounded-lg px-4 py-2 text-xs font-bold transition-colors ' + (dateMode === 'single' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>하루 일정</button>
                <button type="button" aria-pressed={dateMode === 'range'} onClick={() => { commitTitle(); setDateMode('range'); if (endDateValue <= dateValue) { const nextDate = parseLocalDate(dateValue); nextDate.setDate(nextDate.getDate() + 1); setEndDateValue(formatLocalDate(nextDate)); } setRecurrenceMode('none'); setError(''); }} className={'inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold transition-colors ' + (dateMode === 'range' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-500 hover:text-slate-800')}><CalendarRange size={14} />기간 일정</button>
              </div>
              {dateMode === 'single' && <div className="flex gap-1">
                {[today, shiftDateKey(today, 1)].map((day, i) => <button key={day} type="button" aria-pressed={dateValue === day} onClick={() => changeDay(day)} className="min-h-8 rounded-lg px-2 text-xs font-semibold text-teal-800 aria-pressed:bg-teal-100 hover:bg-teal-50">{i ? '내일' : '오늘'}</button>)}
              </div>}
              {dateMode === 'range' && endDateValue > dateValue && <span className="text-xs font-semibold text-blue-700">{getRangeDayCount(dateValue, endDateValue) - 1}박 {getRangeDayCount(dateValue, endDateValue)}일</span>}
            </div>
            {dateMode === 'single' ? (
              <input type="date" aria-label="일정 날짜" required value={dateValue} onChange={(event) => changeDay(event.target.value)} className={fieldClassName} />
            ) : (
              <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
                <label className="min-w-0"><span className="mb-1.5 block text-xs font-semibold text-slate-600">시작일</span><input type="date" required value={dateValue} max={endDateValue} onChange={(event) => changeDay(event.target.value)} className={fieldClassName} /></label>
                <label className="min-w-0"><span className="mb-1.5 block text-xs font-semibold text-slate-600">종료일</span><input type="date" required value={endDateValue} min={dateValue} onChange={(event) => { setEndDateValue(event.target.value); setError(''); }} className={fieldClassName} /></label>
              </div>
            )}
          </fieldset>

          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-bold text-slate-700">일정 유형</legend>
            <div className="grid grid-cols-3 gap-1.5 min-[380px]:grid-cols-5">
              {[
                { value: 'meeting' as const, label: '회의' },
                { value: 'business_trip' as const, label: '출장' },
                { value: 'internal' as const, label: '내부일정' },
                { value: 'leave' as const, label: '휴가' },
                { value: 'unclassified' as const, label: '미분류' },
              ].map((type) => (
                <button key={type.value} type="button" aria-label={type.value === 'leave' ? '휴가 (연차·조퇴·외출)' : undefined} aria-pressed={scheduleType === type.value} disabled={Boolean(leaveBatch) && type.value !== 'leave'} onClick={() => { if (rawTitle) commitTitle(); setManualType(true); setScheduleType(type.value); setError(''); }} className={'inline-flex min-h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-1 py-2 text-xs font-bold transition-colors disabled:opacity-45 ' + (scheduleType === type.value ? scheduleCategoryStyles[type.value === 'unclassified' ? 'general' : type.value].filterActive : scheduleCategoryStyles[type.value === 'unclassified' ? 'general' : type.value].filter)}><span aria-hidden="true" className={'hidden h-1.5 w-1.5 shrink-0 rounded-full lg:inline-block ' + (scheduleType === type.value ? 'bg-white' : scheduleCategoryStyles[type.value === 'unclassified' ? 'general' : type.value].dot)} />{type.label}</button>
              ))}
            </div>
            {scheduleType === 'leave' && (
              <fieldset className="mt-3 rounded-xl bg-orange-50 p-3">
                <legend className="sr-only">휴가 구분</legend>
                <div className="grid grid-cols-3 gap-2">
                  {[{ value: 'annual' as const, label: '연차' }, { value: 'early' as const, label: '조퇴' }, { value: 'outing' as const, label: '외출' }].map((type) => <button key={type.value} type="button" aria-pressed={absenceType === type.value} onClick={() => { commitTitle(); setManualType(true); setAbsenceType(type.value); setAnnualLeavePart('full'); setError(''); }} className={'rounded-lg border px-2 py-2 text-xs font-bold ' + (absenceType === type.value ? scheduleCategoryStyles.leave.filterActive : scheduleCategoryStyles.leave.filter)}>{type.label}</button>)}
                  {annualLeave && <div role="group" aria-label="반차 시간대" className="col-start-1 grid grid-cols-2 gap-1">
                    {([{ value: 'am', label: '오전' }, { value: 'pm', label: '오후' }] as const).map(({ value, label }) => <button key={value} type="button" aria-pressed={annualLeavePart === value} onClick={() => { commitTitle(); setManualType(true); setAnnualLeavePart((part) => part === value ? 'full' : value); setError(''); }} className={'min-h-8 rounded-md border px-0.5 text-xs font-bold transition-colors ' + (annualLeavePart === value ? scheduleCategoryStyles.leave.filterActive : 'border-orange-200 bg-white text-orange-800 hover:bg-orange-100')}>{label}</button>)}
                  </div>}
                </div>
              </fieldset>
            )}
          </fieldset>

          <fieldset key={timeDraftVersion} className="min-w-0 rounded-xl bg-slate-50 p-2.5 sm:p-3">
            <legend className="sr-only">일정 시간</legend>
            <p className="mb-2 flex items-center gap-2 text-sm font-bold text-slate-700"><Clock3 size={16} />일정 시간</p>
            {annualLeave ? (
              <div data-annual-leave-fixed-time className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orange-100 bg-white px-3 py-2.5">
                <span className="font-bold tabular-nums text-slate-900">{annualPreset.start_time} ~ {annualPreset.end_time}</span>
                <span className="rounded-md bg-orange-50 px-2 py-1 text-xs font-bold text-orange-800">{annualPreset.label} 고정</span>
              </div>
            ) : <>
            <div className="mb-2 grid grid-cols-4 gap-1">
              {[
                { value: 'both' as const, label: '시작·종료' },
                { value: 'start' as const, label: '시작만' },
                { value: 'end' as const, label: '종료만' },
                { value: 'none' as const, label: '시간 미정' },
              ].map((mode) => <button key={mode.value} type="button" aria-pressed={timeMode === mode.value} onClick={() => { commitTitle(); setTimeMode(mode.value); if ((mode.value === 'both' || mode.value === 'start') && !startTime) setStartTime(defaults.start); if ((mode.value === 'both' || mode.value === 'end') && !endTime) setEndTime(startTime ? addMinutes(startTime, 60) : defaults.end); setError(''); }} className={'rounded-lg px-2 py-2 text-xs font-bold transition-colors ' + (timeMode === mode.value ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-200')}>{mode.label}</button>)}
            </div>
            {timeMode !== 'none' ? (
              <>
                <div className={timeMode === 'both' ? 'grid grid-cols-1 items-start gap-2 min-[380px]:grid-cols-2' : 'grid max-w-xs'}>
                  {timeMode !== 'end' && <DirectTimeInput label="시작" allowEmpty helpId={formId + '-time-hint'} value={startTime} onChange={(nextTime) => { commitTitle(); setStartTime(nextTime); if (nextTime && timeMode === 'both' && dateMode === 'single' && (!endTime || startTime && endTime === addMinutes(startTime, 60))) setEndTime(addMinutes(nextTime, 60)); setError(''); }} />}
                  {timeMode !== 'start' && <DirectTimeInput label="종료" allowEmpty helpId={formId + '-time-hint'} value={endTime} minimumTime={timeMode === 'both' && dateMode === 'single' ? startTime : undefined} durationFrom={timeMode === 'both' && dateMode === 'single' ? startTime : undefined} onChange={(nextTime) => { commitTitle(); setEndTime(nextTime); setError(''); }} />}
                </div>
                <p id={formId + '-time-hint'} className="mt-1.5 text-xs text-slate-500">930 → 오전 9:30　1630 → 오후 4:30</p>
              </>
            ) : null}
            </>}
          </fieldset>

          {!initialSchedule && !leaveBatch && dateMode === 'single' && (
            <details className="group rounded-2xl border border-slate-200">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-bold text-slate-700 [&::-webkit-details-marker]:hidden">
                <span>반복 일정 <span className="ml-1 text-xs font-normal text-slate-500">{recurrenceMode === 'none' ? '반복 안 함' : recurrenceCount ? String(recurrenceCount) + '건' : '해당 날짜 없음'}</span></span>
                <ChevronDown size={16} className="shrink-0 transition-transform group-open:rotate-180" />
              </summary>
              <div className="border-t border-slate-100 p-3 sm:p-4">
                <p className="mb-3 text-xs leading-relaxed text-slate-500">{dateValue ? parseLocalDate(dateValue).getFullYear() + '년 12월 31일' : '선택한 연도 말'}까지 등록합니다.</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { value: 'none' as const, label: '반복 안 함' },
                    { value: 'weekly' as const, label: '매주 ' + (weekdayNames[parseLocalDate(dateValue).getDay()] ?? '') + '요일' },
                    { value: 'biweekly' as const, label: '2주마다' },
                    { value: 'monthly' as const, label: '매월' },
                  ].map((option) => <button key={option.value} type="button" aria-pressed={recurrenceMode === option.value} onClick={() => setRecurrenceMode(option.value)} className={'rounded-lg px-2 py-2.5 text-xs font-bold ' + (recurrenceMode === option.value ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-blue-50')}>{option.label}</button>)}
                </div>
                {recurrenceMode === 'monthly' && <label className="mt-3 block"><span className="mb-1.5 block text-xs font-semibold text-slate-600">매월 반복할 주</span><select value={monthlyWeek} onChange={(event) => setMonthlyWeek(event.target.value as MonthlyWeek)} className={fieldClassName}>{(Object.keys(monthlyWeekLabels) as MonthlyWeek[]).map((week) => <option key={week} value={week}>{monthlyWeekLabels[week]} {weekdayNames[parseLocalDate(dateValue).getDay()]}요일</option>)}</select></label>}
                {recurrenceMode !== 'none' && <p className="mt-3 text-xs font-semibold text-blue-700">{recurrenceCount ? `${recurringDates[0]}${recurrenceCount > 1 ? ' ~ ' + recurringDates.at(-1) : ''} · 총 ${recurrenceCount}건` : '선택한 연도 안에 해당하는 날짜가 없습니다.'}</p>}
              </div>
            </details>
          )}
          </section>

          <section aria-labelledby={formId + '-members'} className="min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-slate-50/75 p-3 sm:p-4">
          <h3 id={formId + '-members'} className="flex items-center gap-2 text-sm font-bold text-slate-900"><Users size={16} className="text-blue-600" aria-hidden="true" />참석과 준비{me && ownerAssignmentAvailable && <button type="button" aria-pressed={ownerMemberId === me.id} onClick={() => changeOwner(ownerMemberId === me.id ? [] : [me.id])} className="ml-auto min-h-8 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-teal-800 aria-pressed:border-teal-500 aria-pressed:bg-teal-50">{scheduleType === 'leave' ? '내 휴가' : '내가 담당'}</button>}</h3>
          <div data-schedule-form-team className="space-y-3">
            {ownerAssignmentAvailable && <TeamMemberPicker canChoose={canChooseForSchedule} members={teamMembers} selectedIds={ownerMemberId ? [ownerMemberId] : []} onChange={changeOwner} multiple={false} label="담당 팀원" loading={teamMembersLoading} error={teamMembersError} unavailable={!teamMembersAvailable && !teamMembersLoading && !teamMembersError} disabled={isSaving || !metadataAvailable} />}
            {(teamMembersAvailable || teamMembersLoading || teamMembersError) ? (
              <TeamMemberPicker canChoose={canChooseForSchedule} members={teamMembers} selectedIds={attendeeMemberIds} onChange={changeAttendeeMembers} label="참석 팀원" loading={teamMembersLoading} error={teamMembersError} unavailable={!teamMembersAvailable && !teamMembersLoading && !teamMembersError} disabled={isSaving} />
            ) : <p className="text-xs text-slate-600">{metadataAvailable ? '참석자는 추가 정보에서 입력할 수 있습니다.' : '기본 일정만 저장할 수 있습니다.'}</p>}
          </div>

          {workAvailable && <ScheduleWork key={timeDraftVersion} value={work} onChange={next => { setWork(next); setError(''); }} leave={scheduleType === 'leave'} date={dateValue} members={teamMembers} owner={ownerMemberId} attendees={attendeeMemberIds} editingGroup={editingMultipleOccurrences} busy={isSaving || teamMembersLoading} />}
          <details open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)} className="group rounded-xl border border-slate-200 bg-white">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-bold text-slate-700 [&::-webkit-details-marker]:hidden">
              <span>추가 정보 <span className="ml-1 text-xs font-normal text-slate-500">{[location || '장소', linkedFileIds.length ? '문서 ' + linkedFileIds.length + '개' : '문서', '직접 입력'].join(' · ')}</span></span>
              <ChevronDown size={16} className="shrink-0 transition-transform group-open:rotate-180" />
            </summary>
            <div className="space-y-4 border-t border-slate-100 p-3 sm:p-4">
              {!metadataAvailable && <p role="status" className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">추가 정보 저장 기능을 준비 중입니다. 지금은 제목·날짜·시간 등 기본 일정만 저장할 수 있습니다.</p>}
              <fieldset disabled={!metadataAvailable} className="min-w-0 space-y-4 disabled:opacity-60">
                <legend className="sr-only">선택 일정 정보</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    {(!ownerMemberId || !ownerAssignmentAvailable) && <label className="block min-w-0"><span className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-slate-700"><Users size={14} />{ownerAssignmentAvailable ? '담당자 직접 입력' : '담당자'}</span><input value={ownerName} maxLength={120} disabled={Boolean(ownerMemberId)} onChange={(event) => setOwnerName(event.target.value)} list={formId + '-people'} placeholder="담당자 이름" autoComplete="off" className={fieldClassName} /></label>}
                    {ownerMemberId && !teamMembers.some((member) => member.id === ownerMemberId) && ownerName.trim() && <p className="mt-1.5 break-words text-xs text-slate-500">기존 담당자: {ownerName.trim()}</p>}
                  </div>
                  <label className="min-w-0"><span className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-slate-700"><MapPin size={14} />장소</span><input value={location} maxLength={300} onChange={(event) => setLocation(event.target.value)} placeholder="예: 본관 2층 회의실" className={fieldClassName} /></label>
                </div>
                <datalist id={formId + '-people'}>{personSuggestions.map((name) => <option key={name} value={name} />)}</datalist>
                <div>
                  <label className="block"><span className="mb-1.5 block text-xs font-bold text-slate-700">참석자</span><input value={legacyAttendeeText} maxLength={2000} onChange={(event) => setAttendees(event.target.value)} onBlur={() => setAttendees(normalizeAttendees(legacyAttendeeText).join(', '))} aria-describedby={formId + '-attendees-help'} placeholder="예: 김민수, 이지영" className={fieldClassName} /></label>
                  <p id={formId + '-attendees-help'} className="mt-1.5 text-xs leading-relaxed text-slate-500">{teamMembersAvailable ? '직접 입력 이름은 기존 기록으로만 저장되며 개인 알림을 보내지 않습니다. 여러 명은 쉼표로 구분하세요.' : '여러 명은 쉼표로 구분하세요. 중복된 이름은 한 번만 저장합니다.'}</p>
                  {personSuggestions.some((name) => !attendeeNames.includes(name)) && <div className="mt-2 flex flex-wrap gap-1.5" aria-label="참석자 빠른 추가">{personSuggestions.filter((name) => !attendeeNames.includes(name)).slice(0, 8).map((name) => <button key={name} type="button" onClick={() => setAttendees([...attendeeNames, name].join(', '))} className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 hover:border-blue-300 hover:text-blue-700">+ {name}</button>)}</div>}
                </div>
                <div>
                  <p className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-slate-700"><Paperclip size={14} />연결 문서 <span className="font-normal text-slate-500">{linkedFileIds.length > 0 ? String(linkedFileIds.length) + '개 선택' : '선택'}</span></p>
                  <p className="mb-2 text-xs leading-relaxed text-slate-500">자료실에 이미 등록된 문서를 연결합니다. 원본 파일은 변경되지 않습니다.</p>
                  {selectedFiles.length > 0 && <ul className="mb-2 space-y-1.5">{selectedFiles.map((file) => <li key={file.id} className="flex min-w-0 items-center gap-2 rounded-lg bg-blue-50 px-3 py-2"><FileText size={14} className="shrink-0 text-blue-600" /><span className="min-w-0 flex-1 break-words text-xs font-medium text-blue-800">{'document_state' in file && file.document_state === 'final' ? '최종본 · ' : ''}{file.name}</span><button type="button" onClick={() => toggleFile(file.id)} aria-label={file.name + ' 연결 해제'} className="shrink-0 rounded-md p-1 text-blue-600 hover:bg-blue-100"><X size={14} /></button></li>)}</ul>}
                  <label className="relative block">
                    <span className="sr-only">연결할 문서 검색</span><Search size={15} className="pointer-events-none absolute left-3 top-3.5 text-slate-400" />
                    <input type="search" value={fileSearch} onChange={(event) => setFileSearch(event.target.value)} placeholder="문서명 또는 분류 검색" className={fieldClassName + ' pl-9'} />
                  </label>
                  <div className="mt-2 max-h-40 overflow-y-auto rounded-xl border border-slate-200" aria-label="연결 가능한 문서">
                    {filteredFiles.length ? filteredFiles.map((file) => <label key={file.id} className="flex cursor-pointer items-start gap-2.5 border-b border-slate-100 px-3 py-2.5 last:border-b-0 hover:bg-slate-50"><input type="checkbox" checked={linkedFileIds.includes(file.id)} onChange={() => toggleFile(file.id)} className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600" /><span className="min-w-0 text-xs leading-relaxed text-slate-700"><span className="block break-words font-medium">{file.document_state === 'final' ? '최종본 · ' : ''}{file.name}</span>{file.category && <span className="text-slate-500">{file.category}</span>}</span></label>) : <p className="px-3 py-4 text-xs text-slate-500">{availableFiles.length ? '검색 결과가 없습니다.' : '연결할 문서가 없습니다. 자료실에 문서를 먼저 등록하세요.'}</p>}
                  </div>
                </div>
              </fieldset>
            </div>
          </details>

          <fieldset className="min-w-0">
            <legend className="mb-2 text-xs font-bold text-slate-700">표시 설정</legend>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: '공지사항', active: isNotice, onToggle: () => setIsNotice((current) => !current), Icon: Bell, activeClass: 'border-violet-300 bg-violet-50 text-violet-800', title: '이 일정을 공지사항에 추가합니다.' },
                { label: 'TO DO', active: isTodo, onToggle: () => setIsTodo((current) => !current), Icon: ListChecks, activeClass: 'border-blue-300 bg-blue-50 text-blue-800', title: '이 일정을 TO DO LIST에 추가합니다.' },
                { label: '긴급', active: isUrgent, onToggle: () => setIsUrgent((current) => !current), Icon: Siren, activeClass: 'border-rose-300 bg-rose-50 text-rose-800', title: '브리핑과 공지사항에 긴급 표시를 추가합니다.' },
              ].map(({ label, active, onToggle, Icon, activeClass, title: description }) => (
                <button key={label} type="button" aria-pressed={active} title={description} onClick={onToggle} className={'relative flex min-h-10 min-w-0 items-center justify-center gap-1 rounded-xl border px-1 py-2 text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ' + (active ? activeClass : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50')}><Icon size={15} className="shrink-0" /><span>{label}</span>{active && <Check aria-hidden="true" size={12} className="absolute right-1 top-1" />}</button>
              ))}
            </div>
          </fieldset>
          </section>
          </div>}

        </div>

        <footer className="shrink-0 border-t border-slate-200 bg-white px-3.5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          {conflicts.length > 0 && <details open className="mb-2 max-h-[16dvh] overflow-auto rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950" data-conflicts>
            <summary className="cursor-pointer font-bold"><AlertTriangle size={14} className="mr-1 inline" aria-hidden="true" />팀원 일정 겹침 {conflicts.length}건 <span className="font-normal">· 그대로 저장 가능</span></summary>
            {conflicts.map((conflict, i) => <p key={i} className="mt-1 leading-5"><b>{conflict.names}</b>　{conflict.date.slice(5).replace('-', '/')} {conflict.time} · {conflict.title}{conflict.possible ? ' (시간 확인 필요)' : ''}</p>)}
          </details>}
          {error && <p role="alert" className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold leading-relaxed text-red-700">{error}</p>}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
            {!expanded ? <span className="hidden text-xs font-medium text-slate-500 sm:inline">Enter로 저장</span> : <div data-schedule-notification-preview aria-live="polite" className="flex min-w-0 items-start gap-2 text-xs leading-5 text-slate-600">
              <Bell size={14} className="mt-0.5 shrink-0 text-blue-600" aria-hidden="true" />
              <div className="min-w-0">
                <span className="font-bold text-slate-700">{leaveBatch ? '참석 알림은 일정별로 적용됩니다' : editingMultipleOccurrences ? '참석 알림은 회차별로 달라집니다' : notifications === null ? teamMembersLoading ? '알림 대상 확인 중' : teamMembersError ? '알림 대상 확인 불가' : '개인 알림을 사용할 수 없습니다' : notifications.length > 0 ? `참석 알림 ${notifications.length}명` : '보낼 참석 알림 없음'}</span>
                {!leaveBatch && notificationNames && notificationNames.length > 0 && <span className="ml-1.5 break-words" title={notificationNames.join(', ')}>{notificationNames.slice(0, 2).join(', ')}{notificationNames.length > 2 ? ` 외 ${notificationNames.length - 2}명` : ''}{recurrenceCount > 1 ? ' · 회차마다' : ''}</span>}
              </div>
            </div>}
            <div className="flex shrink-0 gap-2.5">
              <button type="button" disabled={isSaving} onClick={onClose} className="min-h-11 flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 sm:flex-none">취소</button>
              <button type="submit" disabled={isSaving} className="min-h-11 flex-[2] rounded-xl bg-teal-700 px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-teal-800 disabled:cursor-wait disabled:opacity-60 sm:flex-none sm:px-6">{isSaving ? '저장 중...' : batchDrafts ? `휴가 ${batchDrafts.length}건 등록` : copyMode ? '복사한 일정 추가' : initialSchedule ? '변경사항 저장' : recurrenceMode !== 'none' && dateMode === 'single' && recurrenceCount > 0 ? String(recurrenceCount) + '개 일정 추가' : '일정 추가'}</button>
            </div>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
