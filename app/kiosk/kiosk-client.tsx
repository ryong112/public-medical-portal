'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import DashboardKiosk, { type KioskSchedule } from '@/app/components/dashboard-kiosk';
import DeviceAccessGate from '@/app/components/device-access-gate';
import { supabase } from '@/lib/supabase';
import { readPortalPages } from '@/lib/portal-pages';
import type { AbsenceMember } from '@/lib/absence-calendar';

export default function KioskClient({ nativeLauncher }: { nativeLauncher: boolean }) {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [schedules, setSchedules] = useState<KioskSchedule[] | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const scheduleRequest = useRef<AbortController | null>(null);
  const [members, setMembers] = useState<AbsenceMember[]>([]);
  const handleApproved = useCallback(() => setIsAuthenticated(true), []);

  const fetchSchedules = useCallback(async () => {
    scheduleRequest.current?.abort();
    const request = new AbortController();
    scheduleRequest.current = request;
    try {
      const data = await readPortalPages<KioskSchedule>((from, to) => supabase.from('schedules')
        .select('*', { count: 'exact' }).order('start_time').order('id').range(from, to)
        .abortSignal(request.signal));
      if (request.signal.aborted) return;
      setSchedules(data.filter((schedule) => schedule.recurrence_status !== 'cancelled'));
      setRefreshFailed(false);
    } catch {
      if (!request.signal.aborted) setRefreshFailed(true);
    } finally {
      if (scheduleRequest.current === request) scheduleRequest.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !refreshFailed) return;
    const retry = () => { if (!scheduleRequest.current) void fetchSchedules(); };
    const timer = window.setInterval(retry, 15_000);
    window.addEventListener('online', retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [isAuthenticated, refreshFailed, fetchSchedules]);

  const fetchMembers = useCallback(async () => {
    const { data, error } = await supabase.rpc('list_team_members');
    if (!error && Array.isArray(data)) setMembers(data.filter((member): member is AbsenceMember => Boolean(member && typeof member === 'object' && typeof member.id === 'string' && typeof member.display_name === 'string' && typeof member.handle === 'string')));
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    const memberTimer = window.setTimeout(() => void fetchMembers(), 0);
    let scheduleTimer = window.setTimeout(() => void fetchSchedules(), 0);
    const refreshSchedules = () => {
      if (!active) return;
      // Batch the Realtime events emitted for a single recurring schedule edit.
      window.clearTimeout(scheduleTimer);
      scheduleTimer = window.setTimeout(() => void fetchSchedules(), 100);
    };
    const channel = supabase
      .channel('kiosk_schedules')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'schedules' }, refreshSchedules)
      .subscribe((status) => { if (status === 'SUBSCRIBED') refreshSchedules(); });
    const verifyTimer = window.setInterval(async () => {
      const { data, error } = await supabase.rpc('get_device_access_status');
      if (!error && data?.status !== 'approved') setIsAuthenticated(false);
      else if (!error) void fetchMembers();
    }, 30_000);
    return () => {
      active = false;
      scheduleRequest.current?.abort();
      window.clearTimeout(scheduleTimer);
      window.clearTimeout(memberTimer);
      window.clearInterval(verifyTimer);
      void supabase.removeChannel(channel);
    };
  }, [fetchMembers, fetchSchedules, isAuthenticated]);

  if (!isAuthenticated) {
    return <DeviceAccessGate onApproved={handleApproved} nativeKioskPairing={nativeLauncher} />;
  }

  if (schedules === null) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#071022] text-blue-200">
        {refreshFailed ? <div role="alert" className="space-y-4 px-4 text-center">
          <p>전광판 일정을 불러오지 못했습니다. 잠시 후 자동으로 다시 시도합니다.</p>
          <button type="button" className="rounded-lg bg-blue-600 px-4 py-2 font-bold text-white" onClick={() => void fetchSchedules()}>다시 시도</button>
        </div> : <div className="flex items-center gap-3 text-sm font-black"><LoaderCircle className="animate-spin" size={22} /> 전광판을 준비하고 있습니다.</div>}
      </main>
    );
  }

  return <>
    <DashboardKiosk
      schedules={schedules}
      members={members}
      dedicatedWindow
      nativeLauncher={nativeLauncher}
      onClose={() => {
        window.close();
        window.setTimeout(() => window.location.assign('about:blank'), 100);
      }}
    />
    {refreshFailed && <div role="status" className="fixed bottom-2 left-2 z-[401] hidden rounded-lg bg-amber-100 px-3 py-2 text-xs font-semibold text-amber-950 [[data-kiosk-board]~&]:block">
      일정 업데이트 지연 · 마지막으로 확인한 일정을 표시합니다.
    </div>}
  </>;
}
