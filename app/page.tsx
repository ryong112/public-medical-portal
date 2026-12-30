'use client';

import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import shell from './portal-shell.module.css';
import { supabase } from '@/lib/supabase';
import SharedDashboard from '@/app/components/shared-dashboard';
import { usePortalInstall } from '@/app/components/use-portal-install';
import DeviceAccessGate from '@/app/components/device-access-gate';
import DeviceManagerModal from '@/app/components/device-manager-modal';
import UndoToast, { type UndoNotice } from '@/app/components/undo-toast';
import ScheduleFormModal, { type NewScheduleInput, type ScheduleRecurrenceSubmission } from '@/app/components/schedule-form-modal';
import WhiteboardImportModal, { type WhiteboardCorrectionInput, type WhiteboardScheduleUpdate } from '@/app/components/whiteboard-import-modal';
import CommandPalette from '@/app/components/command-palette';
import ActivityHistoryModal, { type ActivityLogRow } from '@/app/components/activity-history-modal';
import WindowsDocuments from '@/app/components/windows-documents';
import MonthlyCalendar from '@/app/components/monthly-calendar';
import MonthlyAbsenceBoard from '@/app/components/monthly-absence-board';
import ScheduleBrief from '@/app/components/schedule-brief';
import { linkedDocuments } from '@/lib/schedule-assist';
import type { DashboardSchedule } from '@/lib/dashboard-schedules';
import YearlyDocumentCleanupModal from '@/app/components/yearly-document-cleanup-modal';
import { categoryDocumentsForYear, yearlyCleanupTargets, type YearlyCleanupCategory, type YearlyCleanupFile, type YearlyDocumentCleanupTarget } from '@/lib/yearly-document-cleanup';
import { attachRecurrenceMetadata, createRecurrenceGroupId, isRecurringSchedule, type RecurrenceOccurrenceFields, type RecurrenceScope } from '@/lib/schedule-recurrence';
import { getScheduleCategory, scheduleCategoryStyles } from '@/lib/schedule-category';
import { findDuplicateSchedules, getSchedulePeople, scheduleMatchesPerson, type WorkflowSchedule } from '@/lib/schedule-workflow';
import { useUnreadSchedules } from '@/lib/use-unread-schedules';
import NewScheduleList from '@/app/components/new-schedule-list';
import PortalMobileActions from '@/app/components/portal-mobile-actions';
import PortalNotice from '@/app/components/portal-notice';
import PortalDesktopActions from '@/app/components/portal-desktop-actions';
import WeeklySchedulePrint from '@/app/components/weekly-schedule-print';
import { useDocumentDialog, type DocumentFile, type DocumentUpdateValues } from '@/app/components/document-library';
import DocumentWorkspace from '@/app/components/document-workspace';
import DocumentPreviewModal from '@/app/components/document-preview-modal';
import { createFolderMeetingLookup } from '@/lib/folder-meetings';
import DocumentSidebar from '@/app/components/document-sidebar';
import { archiveVersions, readVersions, uploadReplacement } from '@/lib/document-versions';
import { createDocumentArchive, documentSnapshot } from '@/lib/document-archive';
import { folderDocuments, saveDocumentBlob, validateCategoryName, type DocumentCategory } from '@/lib/document-folder';
import { readPortalPages } from '@/lib/portal-pages';
import { usePortalList } from '@/lib/use-portal-list';
import PortalNotifications, { type PortalNotification } from '@/app/components/portal-notifications';
import TeamChatPanel, { type TeamChatMessage } from '@/app/components/team-chat-panel';
import { createTeamChatReconciler, upsertTeamChatMessages } from '@/lib/team-chat-feed';
import useTeamIdentity from '@/lib/use-team-identity';
import useTeamChatNotice from '@/lib/use-team-chat-notice';
import { createDocumentUploads, createDocumentUploadRunner, getSettledDocumentUploadIds, type UploadItem } from '@/lib/document-upload';
import { downloadDocumentBlob, getDocumentStoragePath, getNewDocumentReference } from '@/lib/document-access';
import { useImportantSchedules } from '@/lib/use-important-schedules';
import { getAbsenceTypeLabel, formatScheduleTime, formatScheduleDateRange, getScheduleEndDate } from '@/lib/dashboard-schedules';
import { formatCalendarLeaveTitle } from '@/lib/leave-schedule-title';
import { getRequiredHolidayYears, mergeHolidayYear, type KoreanHoliday } from '@/lib/korean-holidays';
import { 
  Trash2,
  CalendarDays, Menu, Siren, Pencil, Copy, ExternalLink, Pin, X
} from 'lucide-react';

type PortalSchedule = NewScheduleInput & Partial<RecurrenceOccurrenceFields> & { id: number; [key: string]: unknown };
type PortalMessage = TeamChatMessage & { [key: string]: unknown };

const EXTERNAL_CALENDAR_URL = 'https://my-calendar-eta.vercel.app';

function ScheduleDetailDialog({ children, onClose, busy }: {
  children: React.ReactNode;
  onClose: () => void;
  busy: boolean;
}) {
  const dialog = useDocumentDialog(onClose, busy);
  return (
    <section ref={dialog} role="dialog" aria-modal="true" aria-label="일정 상세" tabIndex={-1} className={shell.detail}>
      <button type="button" onClick={onClose} aria-label="닫기" disabled={busy} className={shell.close}>
        <X size={20} aria-hidden="true" />
      </button>
      {children}
    </section>
  );
}
const EXTERNAL_CALENDAR_EMBED_URL = `${EXTERNAL_CALENDAR_URL}/?embed=1`;

const getLocalDateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const readSeenId = (key: string) => {
  try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; }
};

const readFiles = (signal?: AbortSignal) => readPortalPages<DocumentFile>((from, to) => {
  const page = supabase.from('files').select('*', { count: 'exact' }).order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to);
  return signal ? page.abortSignal(signal) : page;
});

const readCategories = (signal?: AbortSignal) => readPortalPages<DocumentCategory>((from, to) => {
  const page = supabase.from('categories').select('*', { count: 'exact' }).order('order_index').order('id').range(from, to);
  return signal ? page.abortSignal(signal) : page;
});

function verifyFolder(
  files: DocumentFile[], categories: DocumentCategory[], category: YearlyCleanupCategory, expected: YearlyCleanupFile[],
  cleanup?: YearlyDocumentCleanupTarget,
) {
  const matching = categories.filter((item) => item.name === category.name);
  // A restored label must never silently turn a prior backup into a live folder deletion.
  const validCategory = cleanup?.detachedYear !== undefined
    ? matching.length === 0 && cleanup.nextCategoryName === null && expected.length > 0
      && yearlyCleanupTargets(categories, files, cleanup.detachedYear).some(target =>
        target.detachedYear === cleanup.detachedYear && target.category.id === category.id
        && target.category.name === category.name && target.registrationYear === cleanup.registrationYear)
    : matching.length === 1 && matching[0].id === category.id;
  if (category.name === '전체' || !validCategory
    || documentSnapshot(categoryDocumentsForYear(files, category.name, cleanup?.registrationYear)) !== documentSnapshot(expected)) {
    throw new Error(`‘${category.name}’의 내용이 바뀌었습니다. 새 목록을 확인한 뒤 다시 시도해 주세요.`);
  }
  if (expected.some((file) => !getDocumentStoragePath(file.url))) throw new Error('저장 위치를 확인할 수 없는 문서가 있습니다. 목록을 확인해 주세요.');
}

async function removeUnreferencedStorage(paths: string[], files: DocumentFile[], verifyRemoval = false) {
  const remaining = new Set(files.map((file) => getDocumentStoragePath(file.url)));
  if (files.some(file => (file.version_no ?? 1) > 1)) {
    for (const version of await readVersions()) remaining.add(getDocumentStoragePath(version.url));
  }
  const removable = [...new Set(paths)].filter((path) => !remaining.has(path));
  const bucket = supabase.storage.from('files');
  for (let offset = 0; offset < removable.length; offset += 100) {
    const batch = removable.slice(offset, offset + 100);
    const { data, error } = await bucket.remove(batch);
    if (error) throw new Error('목록에서 삭제했지만 일부 파일의 저장 공간을 정리하지 못했습니다.');
    if (verifyRemoval) {
      // A successful response may omit keys (e.g. a retry after a lost response).
      const removed = new Set(data.map(object => object.name));
      for (const path of batch) {
        if (removed.has(path)) continue;
        const check = await bucket.exists(path);
        if (check.data || (check.error && ![400, 404].includes(check.error.status ?? 0))) {
          throw new Error('저장 파일 삭제를 확인하지 못했습니다.');
        }
      }
    }
  }
}

async function removeFolderDocuments(
  files: DocumentFile[], categories: DocumentCategory[], category: YearlyCleanupCategory, expected: YearlyCleanupFile[],
  cleanup?: { target: YearlyDocumentCleanupTarget; onStorageFailure: (paths: string[]) => void },
) {
  const registrationYear = cleanup?.target.registrationYear;
  verifyFolder(files, categories, category, expected, cleanup?.target);
  const previous = await archiveVersions(expected);
  const objects = [...expected.map(file => ({ owner: file.id, url: file.url })),
    ...previous.map(file => ({ owner: file.file_id, url: file.url }))].map(({ owner, url }) => {
    const key = getDocumentStoragePath(url);
    if (!key) throw new Error('문서 저장 위치를 확인할 수 없어 정리를 중단했습니다.');
    return { owner: String(owner), key };
  });
  const groups = new Map<number | undefined, (number|string)[]>();
  for (const file of expected) {
    const group = groups.get(file.version_no) ?? [];
    group.push(file.id);
    groups.set(file.version_no, group);
  }
  // An earlier batch may already have committed when a later version check fails.
  // Reconcile those files with Storage before reporting the interrupted cleanup.
  const deleted = new Set<string>();
  batches: for (const [version, group] of groups) {
    for (let offset = 0; offset < group.length; offset += 100) {
      const ids = group.slice(offset, offset + 100);
      let query = supabase.from('files').delete().in('id', ids).eq('category', category.name);
      if (version !== undefined) query = query.eq('version_no', version);
      if (registrationYear !== undefined) {
        query = query.gte('created_at', `${registrationYear}-01-01T00:00:00+09:00`)
          .lt('created_at', `${registrationYear + 1}-01-01T00:00:00+09:00`);
      }
      const { data, error } = await query.select('id');
      if (error || !data) break batches;
      for (const row of data) deleted.add(String(row.id));
      if (data.length !== ids.length) break batches;
    }
  }
  const incomplete = deleted.size !== expected.length;
  const keys = objects.filter(object => deleted.has(object.owner)).map(object => object.key);
  let remaining: DocumentFile[];
  try {
    remaining = await readFiles();
    if (keys.length) await removeUnreferencedStorage(keys, remaining, !!cleanup);
  } catch (error) {
    if (!cleanup || !keys.length) throw error;
    cleanup.onStorageFailure(keys);
    throw new Error('저장 파일 정리를 완료하지 못했습니다. 연결을 확인해 주세요.');
  }
  const targetIds = new Set(expected.map((file) => file.id));
  if (incomplete || remaining.some(file => targetIds.has(file.id)) || categoryDocumentsForYear(remaining, category.name, registrationYear).length) {
    throw new Error('분류에 남은 문서 또는 변경된 문서가 있어 정리를 중단했습니다.');
  }
}

function createPortalUploadRunner() {
  let metadataReady = false;
  const runner = createDocumentUploadRunner({
    upload: async (item) => {
      const { error } = await supabase.storage.from('files').upload(item.storagePath, item.file, { upsert: true });
      if (error) throw new Error(`파일 전송 실패: ${error.message}`);
      return { url: getNewDocumentReference(item.storagePath) };
    },
    ensureMetadata: async (item) => {
      if (metadataReady) {
        const { error } = await supabase.rpc('register_uploaded_document', { p_name: item.file.name, p_url: item.url, p_size: item.file.size, p_category: item.targetCategory });
        if (error) throw new Error(`목록 등록 실패: ${error.message}`);
        return;
      }
      // The URL belongs to this upload's stable UUID path. Recheck before retrying
      // a metadata request whose response may have been lost after committing.
      const { data, error: lookupError } = await supabase.from('files').select('id').eq('url', item.url).limit(1);
      if (lookupError) throw new Error(`등록 결과 확인 실패: ${lookupError.message}`);
      if (data?.length) return;
      const { error } = await supabase.from('files').insert({ name: item.file.name, url: item.url, size: item.file.size, category: item.targetCategory });
      if (error) throw new Error(`목록 등록 실패: ${error.message}`);
    },
  });
  return { ...runner, setMetadataReady(ready: boolean) { metadataReady = ready; } };
}

export default function IntegratedPortal() {
  const installPortal = usePortalInstall();
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const team = useTeamIdentity(isAuthenticated);
  const [isDeviceAdmin, setIsDeviceAdmin] = useState(false);
  const [isDeviceManagerOpen, setIsDeviceManagerOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [todayStr, setTodayStr] = useState(() => getLocalDateKey());

  const [viewMode, setViewMode] = useState<'files' | 'calendar' | 'external_calendar' | 'dashboard'>('dashboard');
  
  const [messages, setMessages] = useState<PortalMessage[]>([]);
  const [chatReconciler] = useState(() => createTeamChatReconciler<PortalMessage>());
  const remoteDeletedMessageIdsRef = useRef(new Set<string>());
  const [myId, setMyId] = useState<string | null>(null);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [shareRoomTab, setShareRoomTab] = useState<'chat' | 'important'>('chat');
  const [chatTabRequest, setChatTabRequest] = useState<{ tab: 'chat' | 'important'; requestId: number }>();
  const [focusedMessageId, setFocusedMessageId] = useState<number | null>(null);
  const [focusedMessageRequestId, setFocusedMessageRequestId] = useState(0);
  const chatNotice = useTeamChatNotice(isAuthenticated && isChatOpen, team.member ? `member:${team.member.id}` : myId ? `user:${myId}` : '');
  
  const [lastReadChat, setLastReadChat] = useState(() => readSeenId('last_seen_chat_id'));

  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const uploadBusyRef = useRef(false);
  const [preview, setPreview] = useState<{ file: DocumentFile; group?: readonly DocumentFile[] } | null>(null);
  const previewFile = preview?.file ?? null;
  const [workAvailable, setWorkAvailable] = useState(false);
  const [metadataAvailable, setMetadataAvailable] = useState(false);
  const [responsibilityAvailable, setResponsibilityAvailable] = useState(false);
  const [myScheduleName, setMyScheduleName] = useState('');
  const [showMySchedules, setShowMySchedules] = useState(false);
  const [isWeeklyPrintOpen, setIsWeeklyPrintOpen] = useState(false);
  const [uploadRunner] = useState(createPortalUploadRunner);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [selectedCalendarDate, setSelectedCalendarDate] = useState(() => getLocalDateKey());
  const [koreanHolidays, setKoreanHolidays] = useState<Record<string, string[]>>({});
  const [selectedSchedule, setSelectedSchedule] = useState<PortalSchedule | null>(null);
  const [scheduleShare, setScheduleShare] = useState<{ id: number; busy: boolean; error: string } | null>(null);
  const [draggedScheduleId, setDraggedScheduleId] = useState<number | null>(null);
  const [scheduleFormDate, setScheduleFormDate] = useState<string | null>(null);
  const [editingSchedule, setEditingSchedule] = useState<PortalSchedule | null>(null);
  const [isCopyingSchedule, setIsCopyingSchedule] = useState(false);
  const [isWhiteboardImportOpen, setIsWhiteboardImportOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isActivityHistoryOpen, setIsActivityHistoryOpen] = useState(false);
  const [windowsOpen, setWindowsOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const importantSchedules = useImportantSchedules(isAuthenticated ? myId : null, true, team.member?.id);
  const [isAbsenceBoardOpen, setIsAbsenceBoardOpen] = useState(false);
  const [isQuickScheduleOpen, setIsQuickScheduleOpen] = useState(false);
  const [isYearlyCleanupOpen, setIsYearlyCleanupOpen] = useState(false);
  const [pendingStorage, setPendingStorage] = useState<{ userId: string; paths: string[] } | null>(null);
  const [isActivityHistoryLoading, setIsActivityHistoryLoading] = useState(false);
  const [activityLogs, setActivityLogs] = useState<ActivityLogRow[]>([]);
  const [recurrenceScope, setRecurrenceScope] = useState<RecurrenceScope>('this');
  const [pendingRecurrenceMove, setPendingRecurrenceMove] = useState<{ schedule: PortalSchedule; targetDate: string } | null>(null);
  const [undoNotices, setUndoNotices] = useState<UndoNotice[]>([]);
  const pendingDeleteKeysRef = useRef(new Set<string>());
  const undoTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const undoActionsRef = useRef(new Map<string, { keys: string[]; restore: () => void }>());

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const initialView = new URLSearchParams(window.location.search).get('view');
      if (initialView === 'files' || initialView === 'calendar') setViewMode(initialView);
      setIsMounted(true);
      try { setMyScheduleName(localStorage.getItem('portal-schedule-person') ?? ''); } catch { /* Optional preference. */ }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const refreshToday = () => setTodayStr(getLocalDateKey());
    const interval = window.setInterval(refreshToday, 60_000);
    document.addEventListener('visibilitychange', refreshToday);
    window.addEventListener('focus', refreshToday);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshToday);
      window.removeEventListener('focus', refreshToday);
    };
  }, []);

  const handleDeviceApproved = useCallback((access: { userId: string; isAdmin: boolean }) => {
    setMyId(access.userId);
    setIsAuthenticated(true);
    setIsDeviceAdmin(access.isAdmin);
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    const verifyAccess = async () => {
      const { data, error } = await supabase.rpc('get_device_access_status');
      if (error) {
        console.error('기기 승인 상태를 확인하지 못했습니다.', error);
        return;
      }
      if (data?.status !== 'approved') {
        setIsAuthenticated(false);
        setIsDeviceAdmin(false);
        setIsDeviceManagerOpen(false);
        setIsActivityHistoryOpen(false);
        setWindowsOpen(false);
        setNotesOpen(false);
        setPreview(null);
        setIsYearlyCleanupOpen(false);
        return;
      }
      const nextIsAdmin = Boolean(data.is_admin);
      setIsDeviceAdmin(nextIsAdmin);
      if (!nextIsAdmin) {
        setIsDeviceManagerOpen(false);
        setIsActivityHistoryOpen(false);
        setIsYearlyCleanupOpen(false);
      }
    };
    const interval = window.setInterval(() => void verifyAccess(), 30000);
    return () => window.clearInterval(interval);
  }, [isAuthenticated]);

  const holidayYearsKey = getRequiredHolidayYears(currentMonth.getFullYear(), todayStr).join(',');
  useEffect(() => {
    const controller = new AbortController();
    for (const year of holidayYearsKey.split(',').filter(Boolean).map(Number)) {
      fetch(`/api/korean-holidays?year=${year}`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error('대한민국 공휴일을 불러오지 못했습니다.');
          const payload = await response.json() as { holidays: KoreanHoliday[] };
          if (!Array.isArray(payload.holidays)) throw new Error('대한민국 공휴일 응답을 확인하지 못했습니다.');
          return payload.holidays;
        })
        .then((holidays) => {
          if (!controller.signal.aborted) setKoreanHolidays((previous) => mergeHolidayYear(previous, year, holidays));
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          console.error(error);
        });
    }
    return () => controller.abort();
  }, [holidayYearsKey]);

  const loadDocuments = useCallback(async (signal: AbortSignal) =>
    (await readFiles(signal)).filter((file) => !pendingDeleteKeysRef.current.has(`file:${file.id}`)), []);
  const loadCategories = useCallback(async (signal: AbortSignal) =>
    (await readCategories(signal)).filter((category) => !pendingDeleteKeysRef.current.has(`category:${category.id}`)), []);
  const loadSchedules = useCallback(async (signal: AbortSignal) => {
    const data = await readPortalPages<PortalSchedule>((from, to) => supabase.from('schedules')
      .select('*', { count: 'exact' }).order('start_time').order('id').range(from, to).abortSignal(signal));
    return data.filter((entry) => entry.recurrence_status !== 'cancelled' && !pendingDeleteKeysRef.current.has(`schedule:${entry.id}`));
  }, []);
  const { rows: files, setRows: setFiles, refresh: fetchFiles, cancel: cancelFiles, error: fileError, loading: filesLoading } =
    usePortalList(loadDocuments, '문서 목록을 갱신하지 못했습니다.');
  const { rows: categories, setRows: setCategories, refresh: fetchCategories, cancel: cancelCategories, error: folderError, loading: categoriesLoading } =
    usePortalList(loadCategories, '분류 목록을 갱신하지 못했습니다.');
  const { rows: schedules, setRows: setSchedules, refresh: fetchSchedules, cancel: cancelSchedules, loading: schedulesLoading, error: scheduleLoadError } =
    usePortalList(loadSchedules, '일정을 새로 불러오지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.');
  const selectedCategory = categories.find((category) => category.id === selectedCategoryId)?.name ?? '전체';
  const documentError = [fileError, folderError].filter(Boolean).join(' ');
  const documentsLoading = filesLoading || categoriesLoading;
  const refreshDocuments = useCallback(async () => { await Promise.all([fetchCategories(), fetchFiles()]); }, [fetchCategories, fetchFiles]);
  // A notification contains an ID only. Resolve it after approval against the current list.
  useEffect(() => {
    if (!isAuthenticated || documentsLoading || documentError) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get('document');
    if (!id || !/^[1-9]\d{0,18}$/.test(id)) return;
    const frame = window.requestAnimationFrame(() => {
      url.searchParams.delete('document');
      window.history.replaceState(window.history.state, '', url);
      const file = files.find(row => String(row.id) === id);
      setViewMode('files');
      if (!file) { alert('문서가 삭제되었거나 더 이상 열 수 없습니다.'); return; }
      setSelectedCategoryId(categories.find(category => category.name === file.category)?.id ?? null);
      setPreview({ file, group: files.filter(row => row.category === file.category) });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isAuthenticated, documentsLoading, documentError, files, categories]);

  const [messageError, setMessageError] = useState(false);
  const messageRequest = useRef<AbortController | null>(null);
  const fetchMessages = useCallback(async () => {
    messageRequest.current?.abort();
    const request = new AbortController();
    messageRequest.current = request;
    const token = chatReconciler.beginSnapshot();
    try {
      const data = await readPortalPages<PortalMessage>((from, to) => supabase.from('messages')
        .select('*', { count: 'exact' }).order('created_at').order('id').range(from, to).abortSignal(request.signal));
      if (request.signal.aborted) return;
      const snapshot = chatReconciler.finishSnapshot(token, data);
      if (!snapshot) return;
      setMessages(snapshot.filter((message) => !pendingDeleteKeysRef.current.has(`message:${message.id}`)));
      setMessageError(false);
    } catch {
      if (!request.signal.aborted) setMessageError(true);
    }
  }, [chatReconciler]);

  const latestChat = useMemo(() => messages.reduce((max, item) => Math.max(max, item.id), 0), [messages]);
  const { unread, unreadIds, markRead } = useUnreadSchedules(schedules, isAuthenticated && !schedulesLoading && !scheduleLoadError);
  const showScheduleDetail = (schedule: PortalSchedule) => {
    setSelectedSchedule(schedule);
    markRead([schedule.id]);
  };
  const viewingChat = isChatOpen && shareRoomTab === 'chat';
  const hasUnread = !viewingChat && latestChat > lastReadChat;
  useEffect(() => {
    if (!viewingChat || latestChat <= lastReadChat) return;
    const frame = window.requestAnimationFrame(() => {
      setLastReadChat(latestChat);
      try { localStorage.setItem('last_seen_chat_id', String(latestChat)); } catch { /* Session only. */ }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [latestChat, lastReadChat, viewingChat]);
  const folderMeeting = useMemo(() => createFolderMeetingLookup(schedules, todayStr), [schedules, todayStr]);
  const activeNotices = useMemo(() => schedules
    .filter(s => s.is_notice && getScheduleEndDate(s) >= todayStr)
    .sort((a, b) => a.date.localeCompare(b.date)), [schedules, todayStr]);
  useEffect(() => {
    if (isAuthenticated) {
      chatReconciler.reset();
      remoteDeletedMessageIdsRef.current.clear();
      let chatActive = true;
      const reload = () => { void fetchMessages(); void refreshDocuments(); void fetchSchedules(); };
      const initial = window.setTimeout(reload, 0);
      window.addEventListener('online', reload);
      const timers = new Map<string, number>();
      const onChange = (table: string, refresh: () => Promise<void>) => () => {
        if (!chatActive) return;
        window.clearTimeout(timers.get(table));
        timers.set(table, window.setTimeout(() => void refresh(), 150));
      };
      void supabase.from('schedules').select('owner_name,attendee_names,location,linked_file_ids').limit(1)
        .then(({ error }) => {
          if (!chatActive) return;
          uploadRunner.setMetadataReady(!error);
          setMetadataAvailable(!error);
        });

      void supabase.from('schedules').select('materials_due_date,handoff_items,brief_revision').limit(1)
        .then(({ error }) => { if (chatActive) setWorkAvailable(!error); });

      const receiveChatMessage = (message: PortalMessage) => {
        if (!chatActive) return;
        chatReconciler.upsert(message);
        remoteDeletedMessageIdsRef.current.delete(String(message.id));
        if (!pendingDeleteKeysRef.current.has(`message:${message.id}`)) setMessages((current) => upsertTeamChatMessages(current, [message]));
      };
      const chatChannel = supabase.channel('chat_main').on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
        receiveChatMessage(payload.new as PortalMessage);
      }).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages' }, (payload) => {
        receiveChatMessage(payload.new as PortalMessage);
      }).on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'messages' }, (payload) => {
        if (!chatActive) return;
        chatReconciler.remove(payload.old.id);
        remoteDeletedMessageIdsRef.current.add(String(payload.old.id));
        setMessages((current) => current.filter((message) => String(message.id) !== String(payload.old.id)));
      }).subscribe((status) => { if (chatActive && status === 'SUBSCRIBED') void fetchMessages(); });
      
      const subscribe = (table: string, channel: string, refresh: () => Promise<void>) => {
        const update = onChange(table, refresh);
        return supabase.channel(channel).on('postgres_changes', { event: '*', schema: 'public', table }, update)
          .subscribe((status) => { if (status === 'SUBSCRIBED') update(); });
      };
      const channels = [
        chatChannel,
        subscribe('files', 'file_main', fetchFiles),
        subscribe('categories', 'cat_main', fetchCategories),
        subscribe('schedules', 'sche_main', fetchSchedules),
      ];
      return () => {
        chatActive = false;
        window.clearTimeout(initial);
        window.removeEventListener('online', reload);
        for (const timer of timers.values()) window.clearTimeout(timer);
        cancelFiles(); cancelCategories(); cancelSchedules();
        messageRequest.current?.abort();
        chatReconciler.reset();
        for (const channel of channels) void supabase.removeChannel(channel);
      };
    }
  }, [chatReconciler, uploadRunner, isAuthenticated, myId, fetchCategories, fetchFiles, fetchSchedules, fetchMessages, refreshDocuments, cancelFiles, cancelCategories, cancelSchedules]);

  useEffect(() => {
    if (!isAuthenticated || !team.available) return;
    let cancelled = false;
    void supabase.rpc('team_responsibility_available').then(({ data, error }) => {
      if (!cancelled) setResponsibilityAvailable(!error && data === true);
    }, () => { if (!cancelled) setResponsibilityAvailable(false); });
    return () => { cancelled = true; };
  }, [isAuthenticated, team.available]);

  // Completed uploads leave no permanent status panel or retained File objects.
  // Wait for the authoritative document row before removing its placeholder.
  useEffect(() => {
    const completed = getSettledDocumentUploadIds(files, uploadItems);
    if (completed.length === 0) return;
    const timer = window.setTimeout(() => {
      uploadRunner.forget(completed);
      const ids = new Set(completed);
      setUploadItems((current) => current.filter((item) => !ids.has(item.id)));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [files, uploadItems, uploadRunner]);

  // [신규 추가] 정밀 디데이 계산기 함수
  const effectiveScheduleName = team.member?.display_name ?? myScheduleName;
  const selectedFiles = linkedDocuments(selectedSchedule?.linked_file_ids, files);
  const currentPublication = importantSchedules.items.find((entry) => entry.schedule_id === Number(selectedSchedule?.id));
  const canManageOpenSchedule = !currentPublication || isDeviceAdmin || Boolean(team.member && selectedSchedule?.owner_member_id === team.member.id);
  const visibleSchedules = showMySchedules ? schedules.filter((schedule) => team.available && team.member
    ? schedule.handoff_member_id === team.member.id || (Array.isArray(schedule.attendee_member_ids) && schedule.attendee_member_ids.includes(team.member.id)) || (schedule.owner_member_id ? schedule.owner_member_id === team.member.id : schedule.owner_name === team.member.display_name)
    : scheduleMatchesPerson(schedule, myScheduleName)) : schedules;
  const schedulePeople = [...new Set([...getSchedulePeople(schedules), ...team.members.map((member) => member.display_name)])];
  const getCalendarScheduleTypeLabel = (schedule: (typeof schedules)[number]) => {
    if (getScheduleCategory(schedule) === 'leave') return getAbsenceTypeLabel(schedule);
    return scheduleCategoryStyles[getScheduleCategory(schedule)].label;
  };

  const moveCalendarMonth = (offset: number) => {
    const nextMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + offset, 1);
    const nextMonthKey = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}`;
    setCurrentMonth(nextMonth);
    setSelectedCalendarDate(todayStr.startsWith(nextMonthKey) ? todayStr : `${nextMonthKey}-01`);
  };

  const moveCalendarToToday = () => {
    setCurrentMonth(new Date());
    setSelectedCalendarDate(todayStr);
  };

  const addDaysToDateKey = (dateKey: string, days: number) => {
    const [year, month, day] = dateKey.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };

  const getDateDifference = (startDate: string, endDate: string) => {
    const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
    const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
    return Math.round((Date.UTC(endYear, endMonth - 1, endDay) - Date.UTC(startYear, startMonth - 1, startDay)) / 86_400_000);
  };

  const formatScheduleTitle = (schedule: PortalSchedule) => {
    const category = getScheduleCategory(schedule);
    if (category === 'leave') return formatCalendarLeaveTitle(schedule.title, getAbsenceTypeLabel(schedule));
    if (category === 'general') return schedule.title;
    const label = scheduleCategoryStyles[category].label;
    const title = schedule.title.replace(/^\s*(회의|출장|내부일정)\s*[)）:：·-]\s*/u, (prefix, type) => type === label ? '' : prefix);
    return title && title !== label ? `${label} · ${title}` : label;
  };

  const queueUndoableDeletion = ({
    label,
    keys,
    hide,
    restore,
    commit,
  }: {
    label: string;
    keys: string[];
    hide: () => void;
    restore: () => void;
    commit: () => Promise<void>;
  }) => {
    if (keys.some((key) => pendingDeleteKeysRef.current.has(key))) return;

    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    keys.forEach((key) => pendingDeleteKeysRef.current.add(key));
    undoActionsRef.current.set(token, { keys, restore });
    hide();
    setUndoNotices((current) => [...current, { token, label }]);

    const timer = setTimeout(async () => {
      setUndoNotices((current) => current.filter((notice) => notice.token !== token));
      try {
        await commit();
      } catch (error) {
        if (!keys.some((key) => /^(file|category):/.test(key))) restore();
        alert(error instanceof Error ? error.message : '삭제 중 오류가 발생했습니다.');
      } finally {
        keys.forEach((key) => pendingDeleteKeysRef.current.delete(key));
        undoActionsRef.current.delete(token);
        undoTimersRef.current.delete(token);
        // A storage failure can follow a committed DB change. Re-read instead of restoring phantom rows.
        if (keys.some((key) => /^(file|category):/.test(key))) await refreshDocuments();
      }
    }, 8000);

    undoTimersRef.current.set(token, timer);
  };

  const undoDeletion = (token: string) => {
    const action = undoActionsRef.current.get(token);
    const timer = undoTimersRef.current.get(token);
    if (!action || !timer) return;

    clearTimeout(timer);
    action.restore();
    action.keys.forEach((key) => pendingDeleteKeysRef.current.delete(key));
    undoActionsRef.current.delete(token);
    undoTimersRef.current.delete(token);
    setUndoNotices((current) => current.filter((notice) => notice.token !== token));
  };

  const dismissUndoNotice = (token: string) => {
    setUndoNotices((current) => current.filter((notice) => notice.token !== token));
  };

  const onDeleteMessage = (id: number) => {
    if (!confirm('메시지를 삭제하시겠습니까?')) return;
    const target = messages.find((message) => message.id === id);
    if (!target) return;

    queueUndoableDeletion({
      label: '메시지가 삭제 대기 중입니다.',
      keys: [`message:${id}`],
      hide: () => setMessages((current) => current.filter((message) => message.id !== id)),
      restore: () => { if (!remoteDeletedMessageIdsRef.current.has(String(id))) setMessages((current) => upsertTeamChatMessages(current, [target])); },
      commit: async () => {
        const { error } = await supabase.from('messages').delete().eq('id', id);
        if (error) throw new Error(`메시지를 삭제하지 못했습니다: ${error.message}`);
      },
    });
  };

  const onDeleteCategoryWithFiles = (id: number, catName: string) => {
    if (documentError || documentsLoading) return alert('문서 목록을 새로고침한 후 다시 시도해 주세요.');
    if (catName === '전체' || categories.filter((entry) => entry.name === catName).length !== 1) return alert('분류 이름이 중복되어 문서를 구분할 수 없습니다.');
    if (uploadItems.some((item) => item.targetCategory === catName)) return alert('이 분류의 업로드를 먼저 마무리해 주세요.');
    const targetFiles = folderDocuments(files, catName);
    const ids = new Set(targetFiles.map((file) => file.id));
    const targetCategory = categories.find((category) => category.id === id);
    if (!targetCategory) return;
    const confirmMsg = targetFiles.length > 0 ? `'${catName}' 분류와 파일 ${targetFiles.length}개${targetFiles.some(file => (file.version_no ?? 1) > 1) ? ' 및 이전 버전' : ''}를 삭제하시겠습니까?\n8초 동안 삭제를 되돌릴 수 있습니다.` : `'${catName}' 분류를 삭제하시겠습니까?`;
    if (!confirm(confirmMsg)) return;

    queueUndoableDeletion({
      label: `'${catName}' 분류가 삭제 대기 중입니다.`,
      keys: [`category:${id}`, ...targetFiles.map((file) => `file:${file.id}`)],
      hide: () => {
        setCategories((current) => current.filter((category) => category.id !== id));
        setFiles((current) => current.filter((file) => !ids.has(file.id)));
      },
      restore: () => {
        setCategories((current) => current.some((category) => category.id === id) ? current : [...current, targetCategory].sort((a, b) => a.order_index - b.order_index));
        setFiles((current) => {
          const existingIds = new Set(current.map((file) => file.id));
          return [...current, ...targetFiles.filter((file) => !existingIds.has(file.id))].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
        });
      },
      commit: async () => {
        const [currentFiles, currentCategories] = await Promise.all([readFiles(), readCategories()]);
        await removeFolderDocuments(currentFiles, currentCategories, targetCategory, targetFiles);
        const { data, error } = await supabase.from('categories').delete().eq('id', id).eq('name', catName).select('id');
        if (error || data?.length !== 1) throw new Error('분류가 변경되었거나 삭제할 수 없습니다. 목록을 확인해 주세요.');
      },
    });
  };

  const onDeleteSchedule = (id: number) => {
    if (!confirm('일정을 삭제하시겠습니까?')) return;
    const target = schedules.find((schedule) => schedule.id === id);
    if (!target) return;

    queueUndoableDeletion({
      label: `'${formatScheduleTitle(target)}' 일정이 삭제 대기 중입니다.`,
      keys: [`schedule:${id}`],
      hide: () => { setSchedules((current) => current.filter((schedule) => schedule.id !== id)); setSelectedSchedule(null); },
      restore: () => setSchedules((current) => current.some((schedule) => schedule.id === id) ? current : [...current, target]),
      commit: async () => {
        const { error } = await supabase.from('schedules').delete().eq('id', id);
        if (error) throw new Error(`일정을 삭제하지 못했습니다: ${error.message}`);
      },
    });
  };

  const onDeleteFile = (file: DocumentFile) => {
    if (!confirm(`‘${file.name}’ 파일${(file.version_no ?? 1) > 1 ? '과 이전 버전을 모두' : '을'} 삭제하시겠습니까?\n8초 동안 삭제를 되돌릴 수 있습니다.`)) return;
    const path = getDocumentStoragePath(file.url);
    queueUndoableDeletion({
      label: `'${file.name}' 파일이 삭제 대기 중입니다.`,
      keys: [`file:${file.id}`],
      hide: () => setFiles((current) => current.filter((item) => item.id !== file.id)),
      restore: () => setFiles((current) => current.some((item) => item.id === file.id) ? current : [file, ...current]),
      commit: async () => {
        const previous = await archiveVersions([file]);
        let query = supabase.from('files').delete().eq('id', file.id).eq('url', file.url).eq('name', file.name);
        if (file.version_no !== undefined) query = query.eq('version_no', file.version_no);
        const { data, error } = await (file.category == null ? query.is('category', null) : query.eq('category', file.category)).select('id');
        if (error || !data?.length) throw new Error('문서가 변경되었거나 삭제할 수 없습니다. 목록을 확인해 주세요.');
        if (path) await removeUnreferencedStorage([path, ...previous.map(version => getDocumentStoragePath(version.url)).filter((p): p is string => !!p)], await readFiles());
      },
    });
  };

  const openActivityHistory = async () => {
    if (!isDeviceAdmin) return;
    setIsActivityHistoryOpen(true);
    setIsActivityHistoryLoading(true);
    const { data, error } = await supabase
      .from('activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) {
      console.error('변경 이력을 불러오지 못했습니다.', error);
      alert('변경 이력 기능을 사용하려면 새 활동 이력 SQL을 Supabase에서 먼저 실행해 주십시오.');
    } else {
      setActivityLogs((data ?? []) as ActivityLogRow[]);
    }
    setIsActivityHistoryLoading(false);
  };

  const restoreActivityLog = async (log: ActivityLogRow) => {
    if (!log.record_id || !log.before_data || (log.table_name !== 'schedules' && log.table_name !== 'messages')) return;
    const allowedFields = log.table_name === 'schedules'
      ? ['title', 'date', 'end_date', 'start_time', 'end_time', 'is_notice', 'is_urgent', 'is_completed', 'is_todo', 'schedule_type', 'absence_type', 'recurrence_group_id', 'recurrence_original_date', 'recurrence_index', 'recurrence_status', 'recurrence_is_exception', 'recurrence_cancelled_at', ...(metadataAvailable ? ['owner_name', 'attendee_names', 'location', 'linked_file_ids'] : []), ...(workAvailable ? ['materials_due_date', 'materials_due_time', 'materials_done', 'handoff_member_id', 'handoff_items'] : []), ...('attendee_member_ids' in log.before_data ? ['attendee_member_ids'] : []), ...(responsibilityAvailable && 'owner_member_id' in log.before_data ? ['owner_member_id'] : [])]
      : ['content', 'sender_id', 'created_at', ...('mentioned_member_ids' in log.before_data ? ['mentioned_member_ids'] : [])];
    const restoredValues = Object.fromEntries(
      allowedFields
        .filter((field) => field in log.before_data!)
        .map((field) => [field, log.before_data![field]]),
    );

    const result = log.action === 'delete'
      ? await supabase.from(log.table_name).insert({ id: log.record_id, ...restoredValues })
      : await supabase.from(log.table_name).update(restoredValues).eq('id', log.record_id);
    if (result.error) {
      alert(`항목을 복원하지 못했습니다: ${result.error.message}`);
      return;
    }

    await Promise.all([fetchSchedules(), fetchMessages()]);
    const { data } = await supabase.from('activity_logs').select('*').order('created_at', { ascending: false }).limit(500);
    if (data) setActivityLogs(data as ActivityLogRow[]);
  };
  
  const onSendTeamMessage = async (content: string, mentionedIds: string[]) => {
    const text = content.trim();
    if (!text) return;
    if (!myId) throw new Error('기기 연결을 확인한 뒤 다시 전송해 주세요.');
    const { error } = await supabase.from('messages').insert({ content: text, sender_id: myId,
      ...(team.available ? { mentioned_member_ids: [...new Set(mentionedIds)] } : {}) });
    if (error) throw new Error('메시지를 보내지 못했습니다. 내용을 유지했으니 다시 시도해 주세요.');
    await fetchMessages();
    void team.refreshNotifications();
  };

  const openShareRoom = (tab: 'chat' | 'important') => {
    setChatTabRequest((previous) => ({ tab, requestId: (previous?.requestId ?? 0) + 1 }));
    setShareRoomTab(tab);
    setIsChatOpen(true);
  };

  const closeShareRoom = () => {
    setIsChatOpen(false);
    setFocusedMessageId(null);
  };

  const focusSharedMessage = (id: number) => {
    setFocusedMessageId(id);
    setFocusedMessageRequestId((current) => current + 1);
    openShareRoom('chat');
  };

  const openExactSchedule = async (id: number) => {
    const result = await supabase.from('schedules').select('*').eq('id', id).maybeSingle();
    if (result.error) throw new Error('일정을 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.');
    if (!result.data || result.data.recurrence_status === 'cancelled') return false;
    showScheduleDetail(result.data);
    return true;
  };

  const viewImportantSchedule = async (id: number) => {
    if (!await openExactSchedule(id)) {
      void importantSchedules.refresh();
      throw new Error('삭제되었거나 취소된 일정입니다.');
    }
  };

  const publishSelectedSchedule = async (id: number) => {
    if (scheduleShare?.id !== id || scheduleShare.busy) return;
    setScheduleShare({ id, busy: true, error: '' });
    try {
      await importantSchedules.publish(id);
      setScheduleShare(null);
      setSelectedSchedule(null);
      setRecurrenceScope('this');
      openShareRoom('important');
    } catch (error) {
      setScheduleShare({ id, busy: false, error: error instanceof Error ? error.message : '중요 일정에 공유하지 못했습니다.' });
    }
  };

  const openTeamNotification = async (notification: PortalNotification) => {
    try {
      if (notification.kind !== 'chat_mention') {
        const opened = await openExactSchedule(Number(notification.source_id));
        if (!opened) {
          if (notification.kind !== 'important_schedule') throw new Error('삭제되었거나 취소된 일정입니다.');
          openShareRoom('important');
        }
      } else {
        const result = await supabase.from('messages').select('*').eq('id', notification.source_id).maybeSingle();
        if (result.error) throw new Error('대화를 불러오지 못했습니다. 잠시 후 다시 확인해 주세요.');
        if (!result.data) throw new Error('삭제된 메시지입니다.');
        const message = result.data;
        chatReconciler.upsert(message);
        remoteDeletedMessageIdsRef.current.delete(String(message.id));
        setMessages((current) => upsertTeamChatMessages(current, [message]));
        focusSharedMessage(Number(message.id));
      }
      await team.markRead([notification.id]);
    } catch (failure) { alert(failure instanceof Error ? failure.message : '알림 내용을 열지 못했습니다.'); }
  };
  const downloadCleanupCategoryZip = async ({ category, files: targetFiles, registrationYear }: YearlyDocumentCleanupTarget, signal?: AbortSignal) => {
    const previous = await archiveVersions(targetFiles, signal);
    const blob = await createDocumentArchive([...targetFiles, ...previous], downloadDocumentBlob, { signal });
    signal?.throwIfAborted();
    const prefix = registrationYear === undefined ? '' : `${registrationYear}년_`;
    saveDocumentBlob(blob, `${prefix}${category.name}_전체문서.zip`);
  };

  const executeYearlyDocumentCleanup = async (targets: YearlyDocumentCleanupTarget[]) => {
    if (!isDeviceAdmin || !myId) throw new Error('관리자 기기에서만 연도 문서를 정리할 수 있습니다.');
    if (new Set(targets.map(target => target.detachedYear)).size !== 1) {
      throw new Error('이전 분류와 현재 분류는 각각 정리해 주세요.');
    }
    if (documentsLoading || documentError || uploadItems.length || [...pendingDeleteKeysRef.current].some((key) => /^(category|file):/.test(key))) {
      throw new Error('문서 작업이 끝나면 목록을 확인한 후 다시 시도해 주세요.');
    }
    try {
      const [currentFiles, currentCategories] = await Promise.all([readFiles(), readCategories()]);
      const nextNames = new Set<string>();
      for (const target of targets) {
        verifyFolder(currentFiles, currentCategories, target.category, target.files, target);
        if (target.nextCategoryName === null) continue;
        const name = validateCategoryName(target.nextCategoryName, currentCategories).toLocaleLowerCase('ko-KR');
        if (nextNames.has(name)) throw new Error('정리 후 분류 이름이 중복됩니다.');
        nextNames.add(name);
      }
      for (const [index, target] of targets.entries()) {
        // Earlier folders can take long enough for another person to change the next one.
        const [latestFiles, latestCategories] = index === 0
          ? [currentFiles, currentCategories] as const
          : await Promise.all([readFiles(), readCategories()]);
        if (target.nextCategoryName !== null) validateCategoryName(target.nextCategoryName, latestCategories);
        await removeFolderDocuments(latestFiles, latestCategories, target.category, target.files, {
          target,
          onStorageFailure: paths => setPendingStorage({ userId: myId, paths }),
        });
        if (target.nextCategoryName === null) continue;
        const { data, error } = await supabase.from('categories').update({ name: target.nextCategoryName })
          .eq('id', target.category.id).eq('name', target.category.name).select('id');
        if (error || !data?.length) throw new Error(`${target.category.name} 분류를 다음 연도로 변경하지 못했습니다.`);
      }
    } finally { await refreshDocuments(); }
  };
  const handleDownload = async (url: string, name: string) => {
    try { saveDocumentBlob(await downloadDocumentBlob(url), name); }
    catch { alert('파일을 내려받지 못했습니다. 접근 권한과 연결 상태를 확인해 주세요.'); }
  };

  const runUploads = async (items: UploadItem[]) => {
    if (uploadBusyRef.current || items.length === 0) return;
    uploadBusyRef.current = true;
    setUploading(true);
    try {
      await uploadRunner.run(items, (item) => setUploadItems((current) => current.map((entry) => entry.id === item.id ? item : entry)));
      await fetchFiles();
    } finally { uploadBusyRef.current = false; setUploading(false); }
  };
  const handleUpload = async (fileList: File[]) => {
    if (documentError || documentsLoading && !categories.length) return alert('문서 목록을 확인한 뒤 업로드해 주세요.');
    if (uploadBusyRef.current) return alert('현재 파일 전송이 끝난 뒤 추가해 주세요.');
    const items = createDocumentUploads(fileList, selectedCategory === '전체' ? '일반' : selectedCategory);
    setUploadItems((current) => [...current, ...items]);
    await runUploads(items);
  };
  const updateDocument = async (file: DocumentFile, values: DocumentUpdateValues) => {
    if (values.owner_member_id !== undefined && !responsibilityAvailable) throw new Error('담당자 지정 기능을 준비 중입니다. 다시 열어 시도해 주세요.');
    if (values.category !== (file.category ?? '') && !categories.some((item) => item.name === values.category)) {
      throw new Error('이동할 분류가 변경되었습니다. 목록을 확인해 주세요.');
    }
    const { replacement, ...metadata } = values;
    const uploaded = replacement ? await uploadReplacement(file, replacement) : null;
    let query = supabase.from('files').update({ ...metadata, ...uploaded }).eq('id', file.id).eq('name', file.name).eq('url', file.url);
    if (file.version_no !== undefined) {
      query = query.eq('version_no', file.version_no);
      query = file.document_state == null ? query.is('document_state', null) : query.eq('document_state', file.document_state);
      if (metadata.owner_member_id !== undefined) query = file.owner_member_id == null
        ? query.is('owner_member_id', null) : query.eq('owner_member_id', file.owner_member_id);
    }
    const { data, error, status } = await (file.category == null ? query.is('category', null) : query.eq('category', file.category)).select('id');
    if (error || !data?.length) {
      // Only discard a new UUID on a definite rejection, never on an ambiguous transport failure.
      const path = uploaded && getDocumentStoragePath(uploaded.url);
      if (path && (status === 200 || status >= 400 && status < 500)) await removeUnreferencedStorage([path], await readFiles());
      await fetchFiles();
      throw new Error(error?.message ?? '문서가 변경되었습니다. 최신 버전을 확인하고 다시 시도해 주세요.');
    }
    await fetchFiles();
  };
  const renameCategory = async (id: number, value: string) => {
    const targetCat = categories.find((category) => category.id === id);
    if (!targetCat) throw new Error('분류가 삭제되었거나 더 이상 존재하지 않습니다.');
    const nextName = validateCategoryName(value, categories, id);
    if (targetCat.name === nextName) return;
    if (uploadItems.some((item) => item.targetCategory === targetCat.name)) throw new Error('이 분류의 업로드를 먼저 마무리해 주세요.');
    if (categories.some((entry) => entry.id !== id && entry.name === targetCat.name)) throw new Error('같은 이름의 분류가 여러 개 있어 구분할 수 없습니다.');
    const { error } = await supabase.rpc('rename_category_with_files', { p_old_name: targetCat.name, p_new_name: nextName });
    if (error) throw new Error(`분류 이름을 변경하지 못했습니다: ${error.message}`);
    setCategories((current) => current.map((category) => category.id === id ? { ...category, name: nextName } : category));
    setFiles((current) => current.map((file) => file.category === targetCat.name ? { ...file, category: nextName } : file));
    await Promise.all([fetchCategories(), fetchFiles()]);
  };

  const createCategory = async (value: string) => {
    const name = validateCategoryName(value, categories);
    const order_index = categories.reduce((max, entry) => Math.max(max, entry.order_index ?? 0), -1) + 1;
    const { error } = await supabase.from('categories').insert([{ name, order_index }]);
    if (error) throw new Error('분류를 추가하지 못했습니다. 이름과 연결 상태를 확인해 주세요.');
    await fetchCategories();
  };
  const reorderCategory = async (fromId: number, toId: number) => {
    const from = categories.findIndex((cat) => cat.id === fromId);
    const to = categories.findIndex((cat) => cat.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...categories];
    next.splice(to, 0, ...next.splice(from, 1));
    setCategories(next);
    try {
      for (const [index, item] of next.entries()) {
        if (item.order_index === index) continue;
        const { error } = await supabase.from('categories').update({ order_index: index }).eq('id', item.id);
        if (error) throw new Error('분류 순서를 모두 저장하지 못했습니다. 새로고침 후 다시 시도해 주세요.');
      }
    } finally { await fetchCategories(); }
  };
  const openFolder = (name: string) => {
    setSelectedCategoryId(name === '전체' ? null : categories.find((category) => category.name === name)?.id ?? null);
    setViewMode('files');
    setIsMobileSidebarOpen(false);
  };

  const onAddSchedule = (dateStr: string) => {
    setEditingSchedule(null);
    setIsCopyingSchedule(false);
    setScheduleFormDate(dateStr);
  };

  const confirmScheduleDuplicates = async (entries: WorkflowSchedule[], excludedIds: Array<number | string> = []) => {
    if (entries.length === 0) return;
    const firstDate = entries.map((entry) => entry.date).sort()[0];
    const lastDate = entries.map((entry) => entry.end_date && entry.end_date > entry.date ? entry.end_date : entry.date).sort().at(-1)!;
    let existing: WorkflowSchedule[];
    try {
      existing = await readPortalPages<WorkflowSchedule>((from, to) => supabase.from('schedules')
        .select('id,title,date,end_date,recurrence_status', { count: 'exact' }).lte('date', lastDate)
        .or(`end_date.gte.${firstDate},date.gte.${firstDate}`)
        .order('id', { ascending: true }).range(from, to));
    } catch {
      throw new Error('기존 일정과 중복 여부를 확인하지 못했습니다. 연결 상태를 확인하고 다시 저장해 주세요.');
    }
    const matches = findDuplicateSchedules(entries, existing, excludedIds);
    if (matches.length === 0) return;
    const summary = [...new Set(matches.map((match) => `${match.existing.date} · ${match.existing.title}${match.inBatch ? ' (이번 입력 안에서 중복)' : ''}`))];
    const wording = matches.some((match) => match.kind === 'similar') ? '동일하거나 비슷한 내용' : '동일한 내용';
    if (!window.confirm(`같은 날짜에 ${wording}의 일정이 기입되어 있습니다. 그래도 등록하시겠습니까?\n\n${summary.slice(0, 5).join('\n')}${summary.length > 5 ? `\n외 ${summary.length - 5}건` : ''}\n\n확인: 그대로 저장 / 취소: 내용 다시 확인`)) {
      throw new Error('저장하지 않았습니다. 내용을 확인한 뒤 다시 등록할 수 있습니다.');
    }
  };

  const onSaveSchedule = async (scheduleEntries: NewScheduleInput[], recurrence?: ScheduleRecurrenceSubmission) => {
    const schedule = scheduleEntries[0];
    if (!schedule) return;
    const editingScheduleDate = editingSchedule ? String(editingSchedule.date) : '';
    const editingGroup = editingSchedule && !isCopyingSchedule && isRecurringSchedule(editingSchedule) && recurrenceScope !== 'this';
    const affected = editingGroup ? schedules.filter((item) => item.recurrence_group_id === editingSchedule.recurrence_group_id
      && item.recurrence_status === 'active' && (recurrenceScope === 'all' || (item.recurrence_index != null && item.recurrence_index >= editingSchedule.recurrence_index))) : [];
    const shiftedDays = editingGroup && recurrenceScope === 'all' ? getDateDifference(editingScheduleDate, schedule.date) : 0;
    const candidates = editingGroup ? affected.map((item) => ({ ...schedule, date: addDaysToDateKey(item.date, shiftedDays), end_date: item.end_date ? addDaysToDateKey(item.end_date, shiftedDays) : null })) : scheduleEntries;
    await confirmScheduleDuplicates(candidates, editingGroup ? affected.map((item) => item.id) : editingSchedule && !isCopyingSchedule ? [editingSchedule.id] : []);
    if (editingSchedule && !isCopyingSchedule) {
      if (isRecurringSchedule(editingSchedule) && recurrenceScope !== 'this') {
        const dayDelta = getDateDifference(editingScheduleDate, schedule.date);
        let shiftedGroup = false;
        const sharedValues = {
          title: schedule.title,
          start_time: schedule.start_time,
          end_time: schedule.end_time,
          is_notice: schedule.is_notice,
          is_urgent: schedule.is_urgent,
          is_completed: schedule.is_completed,
          is_todo: schedule.is_todo,
          schedule_type: schedule.schedule_type,
          absence_type: schedule.absence_type,
          ...(schedule.owner_name !== undefined ? { owner_name: schedule.owner_name } : {}),
          ...(responsibilityAvailable && schedule.owner_member_id !== undefined ? { owner_member_id: schedule.owner_member_id } : {}),
          ...(schedule.attendee_names !== undefined ? { attendee_names: schedule.attendee_names } : {}),
          ...(team.available && schedule.attendee_member_ids !== undefined ? { attendee_member_ids: schedule.attendee_member_ids } : {}),
          ...(schedule.location !== undefined ? { location: schedule.location } : {}),
          ...(schedule.linked_file_ids !== undefined ? { linked_file_ids: schedule.linked_file_ids } : {}),
        };
        if (recurrenceScope === 'all' && dayDelta !== 0) {
          const { error: shiftError } = await supabase.rpc('shift_schedule_recurrence_group', {
            p_group_id: editingSchedule.recurrence_group_id,
            p_day_delta: dayDelta,
          });
          if (shiftError) throw new Error(`반복 일정 전체 날짜를 이동하지 못했습니다: ${shiftError.message}`);
          shiftedGroup = true;
        }
        let query = supabase
          .from('schedules')
          .update(sharedValues)
          .eq('recurrence_group_id', editingSchedule.recurrence_group_id)
          .eq('recurrence_status', 'active');
        if (recurrenceScope === 'future') query = query.gte('recurrence_index', editingSchedule.recurrence_index);
        const { error } = await query;
        if (error) {
          if (shiftedGroup) await supabase.rpc('shift_schedule_recurrence_group', {
            p_group_id: editingSchedule.recurrence_group_id,
            p_day_delta: -dayDelta,
          });
          throw new Error(`반복 일정을 변경하지 못했습니다: ${error.message}`);
        }
      } else {
        const update = isRecurringSchedule(editingSchedule)
          ? { ...schedule, recurrence_is_exception: true }
          : schedule;
        let query = supabase.from('schedules').update(update).eq('id', editingSchedule.id);
        if (editingSchedule.brief_revision != null) query = query.eq('brief_revision', editingSchedule.brief_revision);
        if (schedule.handoff_items !== undefined) query = query.eq('handoff_items', JSON.stringify(editingSchedule.handoff_items ?? []));
        if (schedule.materials_done !== undefined) query = query.eq('materials_done', Boolean(editingSchedule.materials_done));
        if (editingSchedule.brief_revision == null) {
          const { error } = await query;
          if (error) throw new Error(`일정을 저장하지 못했습니다: ${error.message}`);
        } else {
          const { error, data } = await query.select('id');
          if (error || !data?.length) throw new Error(error?.message ?? '다른 팀원이 일정을 변경했습니다. 최신 내용을 확인해 주세요.');
        }
      }
    } else if (recurrence) {
      const recurrenceGroupId = createRecurrenceGroupId();
      const { error: groupError } = await supabase.from('schedule_recurrence_groups').insert({
        id: recurrenceGroupId,
        ...recurrence,
      });
      if (groupError) throw new Error(`반복 일정 기반을 만들지 못했습니다. 반복 일정 SQL 적용 여부를 확인해 주십시오: ${groupError.message}`);

      const recurringSchedules = attachRecurrenceMetadata(scheduleEntries, recurrenceGroupId).schedules;
      const { error: scheduleError } = await supabase.from('schedules').insert(recurringSchedules);
      if (scheduleError) {
        await supabase.from('schedule_recurrence_groups').delete().eq('id', recurrenceGroupId);
        throw new Error(`반복 일정을 저장하지 못했습니다: ${scheduleError.message}`);
      }
    } else {
      const { error } = await supabase.from('schedules').insert(scheduleEntries);
      if (error) throw new Error(`일정을 저장하지 못했습니다: ${error.message}`);
    }
    await fetchSchedules();
    setIsQuickScheduleOpen(false);
    setScheduleFormDate(null);
    setEditingSchedule(null);
    setIsCopyingSchedule(false);
    setRecurrenceScope('this');
  };

  const onEditSchedule = (schedule: PortalSchedule) => {
    setEditingSchedule(schedule);
    setIsCopyingSchedule(false);
    setScheduleFormDate(schedule.date);
    setSelectedSchedule(null);
  };

  const onCopySchedule = (schedule: PortalSchedule) => {
    setEditingSchedule(schedule);
    setIsCopyingSchedule(true);
    setScheduleFormDate(schedule.date);
    setSelectedSchedule(null);
    setRecurrenceScope('this');
  };

  const onCancelRecurringSchedule = (schedule: PortalSchedule) => {
    const targets = schedules.filter((candidate) => {
      if (recurrenceScope === 'this') return candidate.id === schedule.id;
      if (candidate.recurrence_group_id !== schedule.recurrence_group_id) return false;
      return recurrenceScope === 'all' || (isRecurringSchedule(candidate) && isRecurringSchedule(schedule) && candidate.recurrence_index >= schedule.recurrence_index);
    });
    if (targets.length === 0 || !confirm(`${targets.length}개의 반복 일정을 취소하시겠습니까?`)) return;

    queueUndoableDeletion({
      label: `반복 일정 ${targets.length}건이 취소 대기 중입니다.`,
      keys: targets.map((target) => `schedule:${target.id}`),
      hide: () => { setSchedules((current) => current.filter((item) => !targets.some((target) => target.id === item.id))); setSelectedSchedule(null); setRecurrenceScope('this'); },
      restore: () => setSchedules((current) => [...current, ...targets.filter((target) => !current.some((item) => item.id === target.id))]),
      commit: async () => {
        const { error } = await supabase.from('schedules').update({ recurrence_status: 'cancelled', recurrence_cancelled_at: new Date().toISOString() }).in('id', targets.map((target) => target.id));
        if (error) throw new Error(`반복 일정을 취소하지 못했습니다: ${error.message}`);
      },
    });
  };

  const onImportWhiteboardSchedules = async (
    importedSchedules: NewScheduleInput[],
    updates: WhiteboardScheduleUpdate[],
    corrections: WhiteboardCorrectionInput[],
    onPartialSave: (inserted: boolean, updatedIds: number[]) => void,
  ) => {
    await confirmScheduleDuplicates([...importedSchedules, ...updates.map((update) => update.values)], updates.map((update) => update.id));
    // Inserts are one batch, followed by individual changes. Do not resubmit
    // a confirmed write when a subsequent request fails.
    let inserted = false;
    const updatedIds: number[] = [];
    try {
      if (importedSchedules.length > 0) {
        const { error } = await supabase.from('schedules').insert(importedSchedules);
        if (error) throw new Error(`일정을 등록하지 못했습니다. ${error.message}`);
        inserted = true;
      }
      for (const update of updates) {
        const { error } = await supabase.from('schedules').update(update.values).eq('id', update.id);
        if (error) throw new Error(`기존 일정을 변경하지 못했습니다. ${error.message}`);
        updatedIds.push(update.id);
      }
    } catch (error) {
      if (inserted || updatedIds.length > 0) onPartialSave(inserted, updatedIds);
      await fetchSchedules();
      throw error;
    }
    if (corrections.length > 0) {
      try {
        const { error } = await supabase.rpc('save_whiteboard_corrections', { p_corrections: corrections });
        if (error) throw error;
      } catch (error) {
        // The schedules have already been saved. Feedback is best effort.
        console.error('화이트보드 교정 기록을 저장하지 못했습니다.', error);
      }
    }

    await fetchSchedules();
  };

  const openListedSchedule = ({ id, source_id }: { id: number | string; source_id?: number }) => {
    const schedule = schedules.find((entry) => String(entry.id) === String(source_id ?? id));
    if (schedule) showScheduleDetail(schedule);
  };

  const toggleWork = async (item: DashboardSchedule, line?: number) => {
    const update = line === undefined
      ? { materials_done: !item.materials_done }
      : { handoff_items: item.handoff_items?.map((row, i) => i === line ? { ...row, done: !row.done } : row) };
    let query = supabase.from('schedules').update(update).eq('id', item.id).eq('recurrence_status', 'active');
    if (item.brief_revision != null) query = query.eq('brief_revision', item.brief_revision);
    if (line === undefined) query = query.eq('materials_done', Boolean(item.materials_done));
    else if (item.handoff_member_id) query = query.eq('handoff_member_id', item.handoff_member_id).eq('handoff_items', JSON.stringify(item.handoff_items));
    const { data, error } = await query.select('*').maybeSingle();
    if (error || !data) {
      await fetchSchedules();
      alert(error ? '업무 상태를 저장하지 못했습니다. 다시 시도해 주세요.' : '업무가 변경되었습니다. 다시 열어 최신 내용을 확인하세요.');
      if (!error) setSelectedSchedule(current => current?.id === item.id ? null : current);
      return;
    }
    setSchedules(current => current.map(row => row.id === item.id ? data : row));
    setSelectedSchedule(current => current?.id === item.id ? data : current);
  };

  const onToggleScheduleComplete = async ({ id, source_id, task_kind }: DashboardSchedule) => {
    if (source_id != null) {
      const source = schedules.find(row => row.id === source_id);
      if (!source) return;
      if (task_kind === 'handoff' && source.handoff_items?.length !== 1) return showScheduleDetail(source);
      return toggleWork(source, task_kind === 'handoff' ? 0 : undefined);
    }
    const schedule = schedules.find((entry) => entry.id === id);
    if (!schedule) return;
    const nextCompleted = !schedule.is_completed;
    setSchedules((current) => current.map((item) => item.id === schedule.id ? { ...item, is_completed: nextCompleted } : item));
    const { error } = await supabase.from('schedules').update({ is_completed: nextCompleted }).eq('id', schedule.id);
    if (error) {
      setSchedules((current) => current.map((item) => item.id === schedule.id ? { ...item, is_completed: schedule.is_completed } : item));
      alert(`완료 상태를 변경하지 못했습니다: ${error.message}`);
    }
  };

  const onScheduleDragStart = (e: React.DragEvent, id: number) => { setDraggedScheduleId(id); e.dataTransfer.effectAllowed = "move"; };
  const moveSingleSchedule = async (schedule: PortalSchedule, dateStr: string) => {
    const endDate = getScheduleEndDate(schedule);
    const duration = getDateDifference(schedule.date, endDate);
    const update = {
      date: dateStr,
      end_date: duration > 0 ? addDaysToDateKey(dateStr, duration) : null,
      ...(isRecurringSchedule(schedule) ? { recurrence_is_exception: true } : {}),
    };
    const { error } = await supabase.from('schedules').update(update).eq('id', schedule.id);
    if (error) throw new Error(`일정을 이동하지 못했습니다: ${error.message}`);
  };

  const moveEntireRecurrence = async (schedule: PortalSchedule, dateStr: string) => {
    const sourceDate = String(schedule.date);
    if (!isRecurringSchedule(schedule)) return moveSingleSchedule(schedule, dateStr);
    const dayDelta = getDateDifference(sourceDate, dateStr);
    if (dayDelta === 0) return;
    const { error } = await supabase.rpc('shift_schedule_recurrence_group', {
      p_group_id: schedule.recurrence_group_id,
      p_day_delta: dayDelta,
    });
    if (error) throw new Error(`반복 일정 전체를 이동하지 못했습니다: ${error.message}`);
  };

  const confirmRecurrenceMove = async (scope: 'this' | 'all') => {
    if (!pendingRecurrenceMove) return;
    const { schedule, targetDate } = pendingRecurrenceMove;
    setPendingRecurrenceMove(null);
    try {
      if (scope === 'all') await moveEntireRecurrence(schedule, targetDate);
      else await moveSingleSchedule(schedule, targetDate);
      await fetchSchedules();
      setSelectedCalendarDate(targetDate);
    } catch (error) {
      alert(error instanceof Error ? error.message : '일정을 이동하지 못했습니다.');
    }
  };

  const onDayDrop = async (dateStr: string) => {
    if (draggedScheduleId === null) return;
    const draggedSchedule = schedules.find((schedule) => schedule.id === draggedScheduleId);
    if (!draggedSchedule) return;
    setDraggedScheduleId(null);
    if (dateStr === draggedSchedule.date) return;
    if (isRecurringSchedule(draggedSchedule)) {
      setPendingRecurrenceMove({ schedule: draggedSchedule, targetDate: dateStr });
      return;
    }
    try {
      await moveSingleSchedule(draggedSchedule, dateStr);
      await fetchSchedules();
      setSelectedCalendarDate(dateStr);
    } catch (error) {
      alert(error instanceof Error ? error.message : '일정을 이동하지 못했습니다.');
    }
  };
  const handlePortalExit = () => {
    window.location.assign('about:blank');
  };

  const notificationControl = team.available ? <PortalNotifications
    items={team.notifications}
    loading={team.notificationLoading}
    error={team.notificationError}
    onOpenChange={(open) => { if (open) void team.refreshNotifications(); }}
    onMarkRead={(id) => team.markRead([id])}
    onMarkAllRead={() => team.markRead(null)}
    onSelect={(notification) => void openTeamNotification(notification)}
    onRetry={() => void team.refreshNotifications()}
    onReleaseNotes={() => setNotesOpen(true)}
  /> : undefined;

  if (!isMounted) return null;

  if (!isAuthenticated) {
    return <DeviceAccessGate onApproved={handleDeviceApproved} />;
  }

  const scheduleScope = (
    <div className={shell.scope} data-schedule-scope>
      <div className={shell.range} role="group" aria-label="일정 표시 범위">
        <button type="button" aria-pressed={!showMySchedules} onClick={() => setShowMySchedules(false)}>전체 일정</button>
        <button type="button" aria-pressed={showMySchedules} disabled={!metadataAvailable || !effectiveScheduleName.trim()} onClick={() => setShowMySchedules(true)}>내 일정만</button>
      </div>
      {team.available && team.member ? <span aria-label="내 팀원 프로필" title={`${team.member.display_name} @${team.member.handle}`} className={shell.profile}>{team.member.display_name}</span> : <label className="flex min-w-0 items-center gap-1 whitespace-nowrap text-xs font-bold text-slate-600"><span className="hidden sm:inline">내 이름</span>
        <input aria-label="내 일정 기준 이름" title="담당자 또는 참석자에 이 이름이 있는 일정만 표시합니다. 접근 권한 설정이 아닙니다." list="portal-schedule-people" maxLength={100} disabled={!metadataAvailable} value={myScheduleName} onChange={(event) => { setMyScheduleName(event.target.value); if (!event.target.value.trim()) setShowMySchedules(false); try { localStorage.setItem('portal-schedule-person', event.target.value); } catch { /* Optional preference only. */ } }} placeholder="이름" className="min-h-8 min-w-0 w-20 rounded-lg border border-slate-300 bg-white px-1.5 text-sm text-slate-900 disabled:bg-slate-100 sm:w-28 sm:px-2" />
      </label>}
      <datalist id="portal-schedule-people">{schedulePeople.map((name) => <option key={name} value={name} />)}</datalist>
    </div>
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-(--portal-background) font-sans text-(--portal-ink)">
      <header className="z-[60] flex shrink-0 items-center justify-between gap-2 border-b border-[#11283c] bg-(--portal-navy) px-3 py-2 text-slate-50 shadow-sm sm:px-5 xl:h-[66px] xl:px-6">
        <div className="flex min-w-0 items-center gap-1.5 overflow-hidden sm:gap-3">
          <button aria-label="분류 메뉴" aria-expanded={isMobileSidebarOpen} onClick={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)} className="shrink-0 rounded-lg p-1.5 text-slate-100 hover:bg-white/10 xl:hidden"><Menu size={22}/></button>
          <h1 className="min-w-0" aria-label="공공의료지원과 문서함">
            <button type="button" className={shell.brand} aria-label="문서함 홈으로 이동" title="홈으로 이동" onClick={() => setViewMode('dashboard')}>
              <svg aria-hidden="true" viewBox="0 0 36 36" className="size-7 shrink-0 sm:size-9">
                <path fill="#21ab98" d="M11 3h8c3 0 5 2 5 5v4h9v8a5 5 0 0 1-5 5H16a5 5 0 0 1-5-5Z"/>
                <path fill="#68debf" d="M25 33h-8a5 5 0 0 1-5-5v-4H3v-8a5 5 0 0 1 5-5h12a5 5 0 0 1 5 5Z"/>
                <path fill="#077466" d="M11 11h9a5 5 0 0 1 5 5v9h-9a5 5 0 0 1-5-5Z"/>
                <path stroke="white" strokeWidth="2.4" strokeLinecap="round" d="M18 14.5v7m-3.5-3.5h7"/>
              </svg>
              <span className="hidden truncate sm:inline">공공의료지원과 문서함</span>
              <span className="hidden min-[375px]:inline sm:hidden">홈</span>
            </button>
          </h1>
        </div>
        {activeNotices.length > 0 && (
          <PortalNotice notices={activeNotices} today={todayStr} titleFor={formatScheduleTitle} onOpen={showScheduleDetail} />
        )}
        <PortalDesktopActions
          currentView={viewMode}
          onView={setViewMode}
          onChat={() => isChatOpen ? closeShareRoom() : openShareRoom(shareRoomTab)}
          onSearch={() => setIsCommandPaletteOpen(true)}
          onQuickAdd={() => setIsQuickScheduleOpen(true)}
          onWindows={() => setWindowsOpen(true)}
          onHistory={() => void openActivityHistory()}
          onDevices={() => setIsDeviceManagerOpen(true)}
          onCleanup={() => setIsYearlyCleanupOpen(true)}
          onExit={handlePortalExit}
          isAdmin={isDeviceAdmin}
          isChatOpen={isChatOpen}
          hasUnread={hasUnread || importantSchedules.unreadCount > 0}
          newScheduleCount={unread.length}
          notificationControl={notificationControl}
        />
        <PortalMobileActions onWindows={() => setWindowsOpen(true)} newScheduleCount={unread.length} view={viewMode} onView={setViewMode} onChat={() => openShareRoom(shareRoomTab)} onSearch={() => setIsCommandPaletteOpen(true)} onQuickAdd={() => setIsQuickScheduleOpen(true)} onHistory={() => void openActivityHistory()} onDevices={() => setIsDeviceManagerOpen(true)} onCleanup={() => setIsYearlyCleanupOpen(true)} onExit={handlePortalExit} isAdmin={isDeviceAdmin} notificationControl={notificationControl} />
      </header>

      <main className="flex-1 flex overflow-hidden relative">
        <DocumentSidebar
          open={isMobileSidebarOpen}
          onClose={() => setIsMobileSidebarOpen(false)}
          onHome={() => setViewMode('dashboard')}
          onFolder={openFolder}
          view={viewMode}
          selectedCategory={selectedCategory}
          categories={categories}
          fileCount={files.length}
          today={todayStr}
          meetingDate={folderMeeting}
          onRename={renameCategory}
          onDelete={onDeleteCategoryWithFiles}
          onCreate={createCategory}
          onReorder={reorderCategory}
          loadError={documentError}
          loading={documentsLoading}
          onRefresh={refreshDocuments}
        />

        <section
          onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
          onDrop={(event) => event.preventDefault()}
          className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${viewMode === 'external_calendar' ? 'bg-white' : 'bg-(--portal-background)'}`}
        >
          <div className={`${shell.content} ${viewMode === 'external_calendar' ? shell.external : ''}`}>

            {scheduleLoadError && <div role="alert" className="mb-2 flex shrink-0 items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-900"><span>{scheduleLoadError}</span><button onClick={() => void fetchSchedules()} className="shrink-0 rounded-lg bg-white px-3 py-2 font-bold">다시 시도</button></div>}
            <div className={`flex-1 flex flex-col min-h-0 ${viewMode === 'calendar' ? 'overflow-y-auto' : 'overflow-hidden'}`}>
              
              {viewMode === 'dashboard' ? (
                <SharedDashboard
                  onInstall={installPortal}
                  scopeControl={scheduleScope}
                  onAddSchedule={onAddSchedule}
                  schedules={visibleSchedules}
                  teamSchedules={schedules}
                  currentMemberId={team.member?.id}
                  personal={showMySchedules}
                  files={files}
                  onOpenFiles={ids => {
                    const group = linkedDocuments(ids, files);
                    if (group[0]) setPreview({ file: group[0], group });
                  }}
                  members={team.members}
                  holidaysByDate={koreanHolidays}
                  onChangeView={setViewMode}
                  onOpenCalendarDate={(date) => {
                    const target = new Date(`${date}T12:00:00`);
                    if (!Number.isFinite(target.getTime()) || getLocalDateKey(target) !== date) return;
                    setCurrentMonth(new Date(target.getFullYear(), target.getMonth(), 1));
                    setSelectedCalendarDate(date);
                    setViewMode('calendar');
                  }}
                  onOpenChat={() => openShareRoom(shareRoomTab)}
                  onOpenSchedule={openListedSchedule}
                  onToggleScheduleComplete={onToggleScheduleComplete}
                  onOpenAbsenceBoard={() => setIsAbsenceBoardOpen(true)}
                  onPrintWeek={() => setIsWeeklyPrintOpen(true)}
                />
              ) : viewMode === 'external_calendar' ? (
                <div className="relative h-full w-full overflow-hidden bg-slate-50 sm:rounded-[24px] sm:shadow-xl">
                  <div className="flex h-full items-center justify-center bg-[radial-gradient(circle_at_top,rgba(37,99,235,0.12),transparent_45%)] p-6 sm:hidden">
                    <a
                      href={EXTERNAL_CALENDAR_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex w-full max-w-sm flex-col items-center rounded-[28px] border border-blue-100 bg-white px-6 py-10 text-center shadow-xl transition-transform active:scale-[0.98]"
                    >
                      <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-lg shadow-blue-200"><CalendarDays size={30} /></span>
                      <strong className="mt-5 text-xl font-black tracking-tight text-slate-900">일정 확인하러 가기</strong>
                      <span className="mt-2 text-xs font-bold leading-5 text-slate-500">휴대폰에 최적화된 일정 공유 달력을 새 창에서 엽니다.</span>
                      <span className="mt-6 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-5 py-3 text-sm font-black text-white">일정 열기 <ExternalLink size={15} /></span>
                    </a>
                  </div>
                  <iframe
                    src={EXTERNAL_CALENDAR_EMBED_URL}
                    className="absolute inset-0 hidden h-full w-full border-0 sm:block"
                    title="손 일정확인 외부 달력"
                  />
                </div>

              ) : viewMode === 'calendar' ? (
                <MonthlyCalendar
                  month={currentMonth}
                  today={todayStr}
                  selectedDate={selectedCalendarDate}
                  holidays={koreanHolidays}
                  schedules={visibleSchedules}
                  unreadIds={unreadIds}
                  scope={scheduleScope}
                  news={unread.length > 0 && (
                    <NewScheduleList
                      unread={unread}
                      typeLabel={getCalendarScheduleTypeLabel}
                      onReadAll={() => markRead(unread.map((item) => item.id))}
                      onOpen={(item) => {
                        if (visibleSchedules.includes(item)) {
                          setCurrentMonth(new Date(`${item.date}T12:00:00`));
                          setSelectedCalendarDate(item.date);
                        }
                        showScheduleDetail(item);
                      }}
                    />
                  )}
                  titleFor={formatScheduleTitle}
                  typeFor={getCalendarScheduleTypeLabel}
                  onMove={moveCalendarMonth}
                  onToday={moveCalendarToToday}
                  onSelect={setSelectedCalendarDate}
                  onAdd={onAddSchedule}
                  onDetail={showScheduleDetail}
                  onPrint={() => setIsWeeklyPrintOpen(true)}
                  onImport={() => setIsWhiteboardImportOpen(true)}
                  onDragStart={onScheduleDragStart}
                  onDragEnd={() => setDraggedScheduleId(null)}
                  onDrop={onDayDrop}
                />

              ) : (
                <DocumentWorkspace
                  key={selectedCategoryId ?? 'all'}
                  files={files}
                  categories={categories.map((category) => category.name)}
                  selectedCategory={selectedCategory}
                  loading={documentsLoading}
                  error={documentError}
                  onRefresh={refreshDocuments}
                  onUpload={handleUpload}
                  onRename={selectedCategoryId !== null && selectedCategory !== '전체' ? (name) => renameCategory(selectedCategoryId, name) : undefined}
                  uploadItems={uploadItems}
                  uploading={uploading}
                  teamMembers={team.members}
                  teamMembersLoading={team.loading}
                  teamMembersError={team.error}
                  ownerAssignmentAvailable={team.available && responsibilityAvailable}
                  onRetryUpload={(id) => {
                    const item = uploadItems.find((entry) => entry.id === id);
                    if (item?.status === 'failed') void runUploads([item]);
                    else if (item?.status === 'succeeded') void fetchFiles();
                  }}
                  onDismissUpload={(id) => {
                    const item = uploadItems.find((entry) => entry.id === id);
                    if (item?.status !== 'failed') return;
                    uploadRunner.forget([id]);
                    setUploadItems((current) => current.filter((entry) => entry.id !== id));
                  }}
                  onDownload={(file) => void handleDownload(file.url, file.name)}
                  onDelete={onDeleteFile}
                  onUpdate={updateDocument}
                  onPreview={(file, group) => setPreview({ file, group })}
                />
              )}
            </div>
          </div>
        </section>
      </main>

      {isWeeklyPrintOpen && <WeeklySchedulePrint schedules={visibleSchedules} initialStartDate={todayStr} scopeLabel={showMySchedules ? `${effectiveScheduleName} 님의 일정` : '팀 전체 일정'} onClose={() => setIsWeeklyPrintOpen(false)} />}
      <DocumentPreviewModal
        file={previewFile}
        group={preview?.group}
        onSelect={file => setPreview({ file, group: preview?.group })}
        onClose={() => setPreview(null)}
        onDownload={(file) => void handleDownload(file.url, file.name)}
        relatedSchedules={previewFile ? schedules.filter((schedule) => Array.isArray(schedule.linked_file_ids) && schedule.linked_file_ids.some((id: number | string) => Number(id) === Number(previewFile.id)))
          .sort((a, b) => a.date.localeCompare(b.date)).map((schedule) => ({ id: Number(schedule.id), title: formatScheduleTitle(schedule), date: formatScheduleDateRange(schedule) })) : []}
        onOpenSchedule={(id) => {
          const schedule = schedules.find((row) => Number(row.id) === id);
          if (!schedule) return;
          setPreview(null);
          setRecurrenceScope('this');
          showScheduleDetail(schedule);
        }}
      />

      {isWhiteboardImportOpen && (
        <WhiteboardImportModal
          onClose={() => setIsWhiteboardImportOpen(false)}
          initialMonth={`${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}`}
          existingSchedules={schedules}
          teamMembers={team.members}
          teamMembersAvailable={team.available && metadataAvailable}
          teamMembersLoading={team.loading}
          teamMembersError={team.error}
          onImport={onImportWhiteboardSchedules}
        />
      )}

      {isDeviceManagerOpen && <DeviceManagerModal onClose={() => setIsDeviceManagerOpen(false)} />}

      <CommandPalette
        members={team.members}
        open={isCommandPaletteOpen}
        onOpen={() => setIsCommandPaletteOpen(true)}
        onClose={() => setIsCommandPaletteOpen(false)}
        files={files}
        categories={categories}
        schedules={schedules}
        messages={messages}
        onSelectFile={(result, matchingIds) => {
          const byId = new Map(files.map(file => [String(file.id), file]));
          const file = byId.get(String(result.id));
          const group = matchingIds.map(id => byId.get(String(id))).filter(entry => entry !== undefined);
          if (file) setPreview({ file, group });
        }}
        onSelectCategory={(category) => openFolder(category.name)}
        onSelectSchedule={openListedSchedule}
        onSelectMessage={(message) => focusSharedMessage(Number(message.id))}
      />

      {isDeviceAdmin && isActivityHistoryOpen && (
        <ActivityHistoryModal
          logs={activityLogs}
          isLoading={isActivityHistoryLoading}
          onRestore={restoreActivityLog}
          onClose={() => setIsActivityHistoryOpen(false)}
        />
      )}

      {myId && <WindowsDocuments key={myId} userId={myId} open={windowsOpen} notesOpen={notesOpen}
        onClose={() => { setWindowsOpen(false); setNotesOpen(false); }} />}

      <MonthlyAbsenceBoard
        members={team.members}
        open={isAbsenceBoardOpen}
        onClose={() => setIsAbsenceBoardOpen(false)}
        schedules={schedules}
        currentDate={todayStr}
        onOpenSchedule={(schedule) => { setIsAbsenceBoardOpen(false); openListedSchedule(schedule); }}
      />

      <YearlyDocumentCleanupModal
        open={isDeviceAdmin && isYearlyCleanupOpen}
        onClose={() => setIsYearlyCleanupOpen(false)}
        categories={categories}
        files={files}
        currentYear={Number(todayStr.slice(0, 4))}
        onDownloadCategoryZip={downloadCleanupCategoryZip}
        onExecuteCleanup={executeYearlyDocumentCleanup}
        onRetryStorage={isDeviceAdmin && pendingStorage && pendingStorage.userId === myId ? async () => {
          await removeUnreferencedStorage(pendingStorage.paths, await readFiles(), true);
          setPendingStorage(null);
          await refreshDocuments();
        } : undefined}
        onRefresh={refreshDocuments}
        unavailableReason={documentError || (documentsLoading ? '문서 목록을 확인하고 있습니다.' : uploadItems.length ? '업로드 대기 또는 실패 항목을 먼저 정리해 주세요.' : '')}
      />

      {(scheduleFormDate || isQuickScheduleOpen) && (
        <ScheduleFormModal
          key={`${scheduleFormDate}-${editingSchedule?.id ?? 'new'}`}
          date={scheduleFormDate ?? todayStr}
          quick={isQuickScheduleOpen}
          compact={!editingSchedule && viewMode === 'dashboard'}
          workAvailable={workAvailable}
          initialSchedule={editingSchedule ?? undefined}
          existingSchedules={schedules}
          copyMode={isCopyingSchedule}
          availableFiles={files}
          people={schedulePeople}
          metadataAvailable={metadataAvailable}
          teamMembers={team.members}
          teamMembersAvailable={team.available}
          teamMembersLoading={team.loading}
          teamMembersError={team.error}
          ownerAssignmentAvailable={team.available && responsibilityAvailable}
          currentMemberId={team.member?.id ?? null}
          recurrenceEditScope={recurrenceScope}
          publishedSchedule={importantSchedules.items.some((entry) => entry.schedule_id === Number(editingSchedule?.id))}
          onClose={() => { setIsQuickScheduleOpen(false); setScheduleFormDate(null); setEditingSchedule(null); setIsCopyingSchedule(false); setRecurrenceScope('this'); }}
          onSubmit={onSaveSchedule}
        />
      )}

      {selectedSchedule && (
        <div inert={previewFile !== null} className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm">
          <ScheduleDetailDialog busy={Boolean(scheduleShare?.busy)} onClose={() => { setSelectedSchedule(null); setScheduleShare(null); setRecurrenceScope('this'); }}>
            <div className="mb-3 flex min-h-9 items-center gap-2 pr-10 text-sm font-semibold">
              <span className={`rounded-md px-2.5 py-1 ring-1 ring-inset ${scheduleCategoryStyles[getScheduleCategory(selectedSchedule)].badge}`}>{getCalendarScheduleTypeLabel(selectedSchedule)}</span>
              {selectedSchedule.is_urgent && <span className="flex items-center gap-1 text-red-700"><Siren size={16} />긴급 일정</span>}
            </div>
            <h3 className={`mb-2 text-[22px] font-bold leading-snug tracking-tight [overflow-wrap:anywhere] ${selectedSchedule.is_completed ? 'text-slate-500 line-through' : 'text-(--portal-ink)'}`}>
              {getScheduleCategory(selectedSchedule) === 'leave' ? formatScheduleTitle(selectedSchedule) : selectedSchedule.title}
            </h3>
            <p className="mb-5 text-[15px] font-medium text-(--portal-muted)">{formatScheduleDateRange(selectedSchedule)} · {formatScheduleTime(selectedSchedule)}</p>
            <ScheduleBrief item={selectedSchedule} publication={currentPublication?.revision}
              delegate={team.members.find(member => member.id === selectedSchedule.handoff_member_id)?.display_name}
              onRead={importantSchedules.refresh} onToggle={toggleWork} />
            {(selectedSchedule.owner_name || selectedSchedule.attendee_names?.length || selectedSchedule.location || selectedSchedule.linked_file_ids?.length) ? <div className="mb-5 w-full space-y-3 rounded-xl border border-(--portal-line) bg-(--portal-paper) p-4 text-sm text-slate-800 [overflow-wrap:anywhere]">
              {selectedSchedule.owner_name && <p><span className="mr-2 font-bold text-slate-600">담당자</span>{selectedSchedule.owner_name}</p>}
              {!!selectedSchedule.attendee_names?.length && <p className="break-words"><span className="mr-2 font-bold text-slate-600">참석자</span>{selectedSchedule.attendee_names.join(', ')}</p>}
              {selectedSchedule.location && <p className="break-words"><span className="mr-2 font-bold text-slate-600">장소</span>{selectedSchedule.location}</p>}
              {!!selectedSchedule.linked_file_ids?.length && <div><p className="mb-2 font-bold text-slate-600">관련 문서</p><ul className="space-y-1">
                {selectedFiles.map(file => <li key={file.id}><button onClick={() => setPreview({ file, group: selectedFiles })}
                  className="min-h-10 w-full break-words rounded-lg border border-blue-200 bg-white px-3 py-2 text-left text-sm font-bold text-blue-700 hover:bg-blue-50">
                  {file.document_state === 'final' && <span className="mr-2 text-teal-800">최종본</span>}{file.name}
                </button></li>)}
                {selectedFiles.length < selectedSchedule.linked_file_ids.length && <li className="text-xs text-slate-500">삭제되었거나 접근할 수 없는 문서가 있습니다.</li>}
              </ul></div>}
            </div> : null}
            {isRecurringSchedule(selectedSchedule) && (
              <div className="mb-5 w-full rounded-2xl bg-slate-50 p-3">
                <p className="mb-2 text-[10px] font-black text-slate-500">반복 일정 적용 범위</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    { value: 'this', label: '이번 일정만' },
                    { value: 'all', label: '전체 반복 일정' },
                  ] as const).map((scope) => (
                    <button key={scope.value} type="button" onClick={() => setRecurrenceScope(scope.value)} className={`rounded-xl px-2 py-2 text-[10px] font-black transition-colors ${recurrenceScope === scope.value ? 'bg-blue-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-100'}`}>{scope.label}</button>
                  ))}
                </div>
                {recurrenceScope !== 'this' && <p className="mt-2 text-[9px] font-bold text-slate-400">날짜를 옮기면 모든 회차가 같은 일수만큼 함께 이동합니다.</p>}
              </div>
            )}
            {importantSchedules.available && (isDeviceAdmin || (team.member && selectedSchedule.owner_member_id === team.member.id)) && (
              <div className="mb-4 w-full rounded-xl border border-indigo-100 bg-indigo-50/60 p-3">
                {scheduleShare?.id === Number(selectedSchedule.id) ? <>
                  <p className="text-sm font-bold text-indigo-950">공유방의 중요 일정에 올릴까요?</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">팀이 원본 일정을 볼 수 있고, 참석자에게 사이트 알림이 갑니다.</p>
                  {scheduleShare.error && <p role="alert" className="mt-2 text-xs font-semibold text-red-700">{scheduleShare.error}</p>}
                  <div className="mt-3 flex justify-end gap-2">
                    <button type="button" disabled={scheduleShare.busy} onClick={() => setScheduleShare(null)} className="min-h-10 rounded-lg px-3 text-sm font-bold text-slate-700 hover:bg-white">취소</button>
                    <button type="button" disabled={scheduleShare.busy} onClick={() => void publishSelectedSchedule(Number(selectedSchedule.id))} className="min-h-10 rounded-lg bg-indigo-700 px-4 text-sm font-bold text-white hover:bg-indigo-800 disabled:opacity-50">{scheduleShare.busy ? '공유 중…' : '공유하기'}</button>
                  </div>
                </> : <button type="button" onClick={() => setScheduleShare({ id: Number(selectedSchedule.id), busy: false, error: '' })} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-lg bg-white px-3 text-sm font-bold text-indigo-800 ring-1 ring-indigo-200 hover:bg-indigo-100"><Pin size={16} /> 중요 일정에 공유</button>}
              </div>
            )}
            {!canManageOpenSchedule && <p className="mb-3 w-full text-xs font-semibold text-slate-600">공유된 중요 일정은 담당자 또는 관리자가 수정할 수 있습니다.</p>}
            <div className={shell.actions}>
              {canManageOpenSchedule && <button type="button" onClick={() => onEditSchedule(selectedSchedule)} className={shell.primary}><Pencil size={16}/> 일정 수정</button>}
              <button type="button" onClick={() => onCopySchedule(selectedSchedule)}><Copy size={16}/> 일정 복사</button>
              {canManageOpenSchedule && <button type="button" onClick={() => isRecurringSchedule(selectedSchedule) ? onCancelRecurringSchedule(selectedSchedule) : onDeleteSchedule(Number(selectedSchedule.id))} className={shell.remove}><Trash2 size={16}/> {isRecurringSchedule(selectedSchedule) ? '일정 취소' : '일정 삭제'}</button>}
            </div>
          </ScheduleDetailDialog>
        </div>
      )}

      {pendingRecurrenceMove && (
        <div className="fixed inset-0 z-[240] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="recurrence-move-title">
          <div className="w-full max-w-md rounded-[28px] bg-white p-6 shadow-2xl sm:p-7">
            <div className="mb-5 flex items-start gap-3">
              <div className="rounded-2xl bg-blue-50 p-3 text-blue-600"><CalendarDays size={22}/></div>
              <div className="min-w-0">
                <p className="text-[10px] font-black uppercase tracking-[0.16em] text-blue-600">반복 일정 이동</p>
                <h3 id="recurrence-move-title" className="mt-1 text-xl font-black text-slate-900">어느 범위까지 변경하시겠습니까?</h3>
                <p className="mt-2 text-sm font-bold text-slate-500">{pendingRecurrenceMove.schedule.date} → {pendingRecurrenceMove.targetDate}</p>
              </div>
            </div>
            <div className="space-y-2.5">
              <button type="button" onClick={() => void confirmRecurrenceMove('this')} className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-4 text-left transition-colors hover:border-blue-300 hover:bg-blue-50">
                <span className="block text-sm font-black text-slate-900">이번 일정만 이동</span>
                <span className="mt-1 block text-[11px] font-bold text-slate-400">선택한 회차만 새 날짜로 옮깁니다.</span>
              </button>
              <button type="button" onClick={() => void confirmRecurrenceMove('all')} className="w-full rounded-2xl bg-blue-600 px-4 py-4 text-left text-white shadow-lg transition-colors hover:bg-blue-700">
                <span className="block text-sm font-black">전체 반복 일정 이동</span>
                <span className="mt-1 block text-[11px] font-bold text-blue-100">모든 회차를 {Math.abs(getDateDifference(pendingRecurrenceMove.schedule.date, pendingRecurrenceMove.targetDate))}일씩 함께 {getDateDifference(pendingRecurrenceMove.schedule.date, pendingRecurrenceMove.targetDate) > 0 ? '뒤로' : '앞으로'} 옮깁니다.</span>
              </button>
            </div>
            <button type="button" onClick={() => setPendingRecurrenceMove(null)} className="mt-3 w-full rounded-2xl bg-slate-100 py-3.5 text-sm font-black text-slate-600 hover:bg-slate-200">취소</button>
          </div>
        </div>
      )}

      {isChatOpen && <div inert={Boolean(selectedSchedule || previewFile || scheduleFormDate)}><TeamChatPanel
        messages={messages}
        loadFailed={messageError}
        onRetryLoad={fetchMessages}
        members={team.members}
        currentUserId={myId}
        currentMemberId={team.member?.id}
        canMention={team.available}
        focusedMessageId={focusedMessageId}
        focusedMessageRequestId={focusedMessageRequestId}
        importantSchedules={{ ...importantSchedules, items: importantSchedules.items.map(item => ({
          ...item, changes: schedules.find(schedule => schedule.id === item.schedule_id)?.last_changes,
        })) }}
        tabRequest={chatTabRequest}
        onTabChange={setShareRoomTab}
        onOpenSchedule={viewImportantSchedule}
        isAdmin={isDeviceAdmin}
        notice={chatNotice.notice}
        noticeAvailable={chatNotice.available}
        noticeLoading={chatNotice.loading}
        noticeBusy={chatNotice.busy}
        noticeError={chatNotice.error}
        noticeCollapsed={chatNotice.collapsed}
        noticeHidden={chatNotice.hidden}
        onPublishNotice={chatNotice.publish}
        onNoticePreference={chatNotice.setPreference}
        onRemoveNotice={chatNotice.remove}
        onRefreshNotice={chatNotice.refresh}
        onSend={onSendTeamMessage}
        onDelete={onDeleteMessage}
        onClose={closeShareRoom}
      /></div>}

      <UndoToast notices={undoNotices} onUndo={undoDeletion} onDismiss={dismissUndoNotice} />

      <style jsx global>{`
        html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; }
        .custom-scrollbar::-webkit-scrollbar { width: 6px; } 
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #CBD5E0; border-radius: 10px; } 
        .scrollbar-hide::-webkit-scrollbar { display: none; } 
        .scrollbar-hide { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </div>
  );
}
