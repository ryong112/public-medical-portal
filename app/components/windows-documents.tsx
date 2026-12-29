'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, Check, CircleCheck, Download, FolderUp, LoaderCircle, MonitorDown, ShieldCheck, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import PortalReleaseNotes from './portal-release-notes';
import { portalRelease, releaseEligible, releaseKey, releaseSeen } from '@/lib/portal-release';
import { canUsePush, currentSubscription, disableDocumentPush, enableDocumentPush, removeBrowserSubscription } from '@/lib/document-push';
import { desktopWindows, pairingId, readWindowsStatus, saveInstaller, showWindowsInvite, WINDOWS_DOWNLOAD, type WindowsStatus } from '@/lib/windows-documents';

type Props = { userId: string; open: boolean; notesOpen: boolean; onClose: () => void };
const action = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold transition-colors disabled:opacity-60';
const primary = action + ' bg-teal-700 text-white hover:bg-teal-800';
const quiet = action + ' bg-slate-100 text-slate-700 hover:bg-slate-200';

export default function WindowsDocuments({ userId, open, notesOpen, onClose }: Props) {
  const storageKey = 'portal-windows-invite:' + userId;
  const dialog = useRef<HTMLDialogElement>(null);
  const [notes, setNotes] = useState(false);
  const [offer, setOffer] = useState(false);
  const readKey = releaseKey(userId);
  const [automatic, setAutomatic] = useState(false);
  const [status, setStatus] = useState<WindowsStatus | null>(null);
  const [request, setRequest] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [digest, setDigest] = useState('');
  const [supported, setSupported] = useState(false);
  const [pushAvailable, setPushAvailable] = useState(false);
  const [repair, setRepair] = useState(false);
  const [installer, setInstaller] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [nowLinked, setNowLinked] = useState(false);
  const visible = open || automatic || notes;
  const sequence = useRef(0);
  const remind = useCallback((value: string) => {
    try {
      if (value !== 'never' && localStorage.getItem(storageKey) === 'never') return;
      localStorage.setItem(storageKey, value);
    } catch { /* Optional local preference. */ }
  }, [storageKey]);

  const markRead = useCallback(() => {
    const version = String(portalRelease.id);
    try {
      localStorage.setItem(readKey, version);
      localStorage.setItem(readKey + ':pending', version);
    } catch { /* Server state still applies. */ }
    void supabase.rpc('dismiss_portal_release', { p_release: portalRelease.id }).then(({ error, data }) => {
      try {
        if (!error && data === true) localStorage.removeItem(readKey + ':pending');
        else localStorage.setItem(readKey + ':pending', version);
      } catch { /* Optional retry marker. */ }
    });
  }, [readKey]);

  const refresh = useCallback(async (pair: string | null, mode: 'release' | 'manual' | 'monitor') => {
    const ticket = ++sequence.current;
    if (mode === 'manual') { setChecking(true); setError(''); }
    try {
      const { data, error } = mode === 'release'
        ? await supabase.rpc('portal_release_status', {}, { get: true })
        : pair ? await supabase.rpc('windows_status', { p_request: pair })
        : await supabase.rpc('windows_status', {}, { get: true });
      if (ticket !== sequence.current) return;
      const info = readWindowsStatus(data);
      if (!info || error) throw new Error();
      setStatus(info);
      if (mode === 'release') {
        const version = data.last_release;
        if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return;
        let local = null, pending = null, preference = null;
        try {
          local = localStorage.getItem(readKey);
          pending = localStorage.getItem(readKey + ':pending');
          preference = localStorage.getItem(storageKey);
        } catch { /* A server read is sufficient in private browsing mode. */ }
        if (pending === String(portalRelease.id)) {
          if (version < portalRelease.id) markRead();
          else try { localStorage.removeItem(readKey + ':pending'); } catch { /* Server already has the read. */ }
        }
        if (!notesOpen && releaseSeen(version, local)) return;
        if (!notesOpen && (document.hidden || !releaseEligible(location.search, location.hash)
          || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
          || document.activeElement?.matches('input,textarea,select,[contenteditable=true]'))) return;
        setOffer(notesOpen ? !info.connected && !info.pending && !info.push : showWindowsInvite(info, preference, Date.now()));
        setNotes(true);
        return;
      }
      if (info.connected) {
        if (mode === 'monitor') {
          setNowLinked(true);
          if (canUsePush()) void removeBrowserSubscription().catch(() => undefined);
        }
        return;
      }
      if (info.push && !pair && mode === 'manual') {
        const exists = await currentSubscription().catch(() => null);
        if (ticket === sequence.current) setRepair(!exists);
      }
    } catch {
      if (mode === 'release' && notesOpen && ticket === sequence.current) { setOffer(false); setNotes(true); }
      if (ticket === sequence.current && mode === 'manual') setError('연결 상태를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      if (mode === 'manual' && ticket === sequence.current) setChecking(false);
    }
  }, [storageKey, readKey, notesOpen, markRead]);

  useEffect(() => {
    const windows = desktopWindows(navigator.userAgent, navigator.platform);
    const invalidate = () => { ++sequence.current; };
    const onRead = (event: StorageEvent) => {
      if (event.key === readKey && Number(event.newValue) >= portalRelease.id && !notesOpen) setNotes(false);
    };
    const init = () => {
      setSupported(windows);
      setPushAvailable(windows && canUsePush());
      const id = pairingId(location.hash);
      if (id) {
        setNotes(false);
        setRequest(id);
        setAutomatic(true);
        setStatus(null);
        window.history.replaceState(window.history.state, '', location.pathname + location.search);
        if (windows) void refresh(id, 'manual');
      } else if (!open && (notesOpen || releaseEligible(location.search, location.hash))) {
        let seen = false;
        try {
          seen = releaseSeen(0, localStorage.getItem(readKey)) && !localStorage.getItem(readKey + ':pending');
        } catch { /* Fall back to server. */ }
        if (notesOpen || (!seen && !document.hidden)) void refresh(null, 'release');
      }
    };
    // Background tabs and direct document links should never interrupt ongoing work.
    const deferred = document.hidden && !open && !notesOpen && releaseEligible(location.search, location.hash);
    const timer = deferred ? null : window.setTimeout(init, 0);
    const firstVisible = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', firstVisible);
      init();
    };
    if (deferred) document.addEventListener('visibilitychange', firstVisible);
    window.addEventListener('hashchange', init);
    window.addEventListener('storage', onRead);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', firstVisible);
      window.removeEventListener('hashchange', init);
      window.removeEventListener('storage', onRead);
      invalidate();
    };
  }, [refresh, open, notesOpen, readKey]);

  useEffect(() => {
    if (!visible) return;
    const panel = dialog.current;
    const previous = document.activeElement;
    panel?.showModal();
    const check = open && supported ? window.setTimeout(() => void refresh(request, 'manual'), 0) : null;
    return () => {
      if (check !== null) window.clearTimeout(check);
      panel?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [visible, open, supported, request, refresh]);

  useEffect(() => {
    if (!visible || notes || busy || status?.connected || !(digest || status?.pending) || (request && status?.challenge)) return;
    const watch = () => { if (!document.hidden) void refresh(null, 'monitor'); };
    const timer = window.setInterval(watch, 3500);
    const deadline = window.setTimeout(() => window.clearInterval(timer), 310000);
    window.addEventListener('focus', watch);
    return () => {
      window.clearTimeout(deadline); window.clearInterval(timer); window.removeEventListener('focus', watch);
    };
  }, [visible, notes, status?.connected, status?.pending, status?.challenge, refresh, digest, busy, request]);

  const close = (never = false) => {
    if (busy) return;
    if (notes) { markRead(); setNotes(false); }
    if (never) remind('never');
    else if ((automatic || open) && !request && !status?.connected && !status?.push) remind(String(Date.now() + 7 * 86400000));
    ++sequence.current;
    setAutomatic(false); setRequest(null); setDisconnecting(false); setChecking(false);
    setDigest(''); setInstaller(false); setRepair(false); setNowLinked(false); setError(''); onClose();
  };
  const save = async (command: 'download' | 'confirm' | 'unlink' | 'enable' | 'disable') => {
    if (busy) return;
    ++sequence.current;
    setBusy(true); setChecking(false); setError('');
    try {
      if (command === 'enable' || command === 'disable') {
        if (command === 'enable') {
          await enableDocumentPush();
          if (notes) { markRead(); setAutomatic(true); setNotes(false); }
        }
        else { await disableDocumentPush(); remind('never'); }
        setStatus({ connected: false, pending: false, challenge: null, push: command === 'enable' });
        setRepair(false);
      } else if (command === 'download') {
        const { data } = await supabase.auth.getSession();
        if (!data.session?.access_token) throw new Error();
        setDigest(await saveInstaller(data.session.access_token));
        remind(String(Date.now() + 7 * 86400000));
      } else if (command === 'confirm') {
        if (!request || !status?.challenge) throw new Error();
        const { error, data } = await supabase.rpc('windows_confirm', { p_request: request, p_challenge: status.challenge });
        if (error || data !== true) throw new Error();
        setRequest(null); setStatus({ connected: false, pending: true, challenge: null, push: !!status.push });
      } else {
        const { error, data } = await supabase.rpc('windows_unlink');
        if (error || data !== true) throw new Error();
        setStatus({ connected: false, pending: false, challenge: null, push: !!status?.push });
        setDisconnecting(false); setNowLinked(false); setDigest(''); remind('never');
        if (request) void refresh(request, 'manual');
      }
    } catch (cause) {
      if (command === 'enable') {
        const reason = cause instanceof Error ? cause.message : '';
        if (reason === 'denied') remind('never');
        setError(reason === 'denied' ? '알림이 차단되어 있어요. 주소창 왼쪽 사이트 설정에서 알림을 허용한 뒤 다시 켜세요.'
          : reason === 'default' ? '알림을 허용해야 새 자료 소식을 받을 수 있어요.'
          : '알림을 켜지 못했어요. 브라우저 권한과 인터넷 연결을 확인하고 다시 시도하세요.');
      } else if (command === 'disable') setError('알림을 끄지 못했습니다. 연결을 확인하고 다시 시도하세요.');
      else setError(command === 'confirm' ? '연결 요청이 만료되었거나 이미 사용되었습니다. 설치 창에서 다시 요청해 주세요.'
        : command === 'download' ? '설치 파일을 받지 못했습니다. 기기 승인과 연결 상태를 확인해 주세요.' : '연결을 해제하지 못했습니다. 다시 시도해 주세요.');
    } finally { setBusy(false); }
  };
  if (!visible) return null;
  if (notes) return <dialog ref={dialog} aria-labelledby="portal-release-title" data-windows-documents
    className="fixed inset-0 m-auto w-[min(538px,calc(100vw-24px))] max-w-none overflow-hidden rounded-3xl bg-white shadow-2xl backdrop:bg-slate-950/45"
    onCancel={e => { e.preventDefault(); close(); }}>
    <PortalReleaseNotes onClose={() => close()} busy={busy} error={error}
      subscribed={!!status?.push} connected={!!status?.connected}
      onEnable={supported && offer && pushAvailable ? () => void save('enable') : undefined}
      onInstall={supported && status && !status.connected && !status.pending ? () => {
        markRead(); setAutomatic(true); setNotes(false); setInstaller(true); setError('');
      } : undefined} />
  </dialog>;
  const ready = supported && !!status && !request && !status.connected && !status.pending && !digest;
  const install = ready && (installer || (!pushAvailable && !status.push));
  const intro = ready && !install && !status.push;
  const subscribed = ready && status.push && !install;
  const downloaded = !!digest && !request && !status?.connected && !status?.pending;
  return <dialog ref={dialog} aria-labelledby="win-doc-title" data-windows-documents
    className="fixed inset-0 m-auto max-h-[90dvh] w-[min(440px,calc(100vw-32px))] overflow-auto rounded-3xl bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/40"
    onCancel={e => { e.preventDefault(); close(); }}>
    <div className="p-6 sm:p-7">
      <div className="mb-5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-teal-800"><MonitorDown size={19}/>Windows 문서함</div>
        <button type="button" disabled={busy} aria-label="설치 안내 닫기" className="grid size-8 place-items-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" onClick={() => close()}><X size={17}/></button>
      </div>
      <h2 className="text-[22px] font-bold leading-snug tracking-tight" id="win-doc-title">
        {!supported ? 'Windows PC에서 사용할 수 있어요' : status?.connected ? nowLinked ? '연결이 완료됐어요' : '이 PC에 연결되어 있어요'
          : request ? '이 PC의 설치 요청인가요?' : status?.pending ? 'PC에서 연결을 마무리하고 있어요' : digest ? '받은 파일을 실행해 주세요'
          : install ? '우클릭 업로드와 알림 설치' : subscribed ? repair ? '알림을 다시 연결해 주세요' : '새 자료 알림이 켜졌어요' : '새 자료를 알림으로 받을까요?'}
      </h2>
      <div className="mt-3 space-y-3 break-keep text-[14px] leading-relaxed text-slate-600" aria-live="polite">
        {!supported ? <p>문서함에 승인된 Windows 10·11 PC에서 열어 주세요. 현재 기기에서도 기존 문서함을 계속 사용할 수 있습니다.</p>
          : checking && !status ? <p>연결 확인 중…</p>
          : status?.connected ? <>
            <p className="flex items-center gap-2 font-semibold text-teal-800"><CircleCheck size={17}/>문서 업로드 알림 · 파일 우클릭 업로드</p>
            <p>작업 표시줄의 문서함 아이콘을 우클릭하면 알림을 받을 분류와 자동 시작을 변경할 수 있습니다.</p>
            <p>파일을 우클릭한 뒤 <b>공공의료지원과 문서함에 넣기</b>에서 분류를 고르세요. Windows 11에서는 ‘더 많은 옵션 표시’를 먼저 열어 주세요.</p>
            {request && <p className="font-semibold text-amber-800">다른 설치를 연결하려면 기존 연결을 먼저 해제하세요.</p>}
          </> : request ? status?.challenge ? <>
            <p>방금 실행한 설치 창과 아래 코드가 같을 때만 연결하세요. 코드는 5분 동안 한 번만 사용할 수 있습니다.</p>
            <strong className="block rounded-xl bg-slate-100 py-3 text-center font-mono text-3xl tracking-[.18em] text-slate-900">{status.challenge}</strong>
            <p>이 PC에서 문서 분류와 새 자료 알림을 받고 파일을 올릴 수 있습니다. 직접 시작한 요청이 아니면 닫아 주세요.</p>
          </> : status && <p>요청을 사용할 수 없습니다. PC 설치 창에서 새 연결을 시작하세요.</p>
          : status?.pending ? <p>설치 창을 열어 두세요. 연결이 끝나면 이 안내는 다시 뜨지 않습니다. 설치를 취소했다면 연결을 해제하고 다시 시도하세요.</p>
          : digest ? <>
            <strong className="block break-all rounded-xl bg-slate-100 p-3 text-slate-900">{WINDOWS_DOWNLOAD}</strong>
            <p>브라우저 다운로드 목록에서 파일을 열고, 설치 창에 표시된 코드와 문서함의 코드를 확인해 주세요.</p>
            <details className="text-xs"><summary className="cursor-pointer font-bold">파일 확인용 SHA-256</summary><span className="mt-1 block break-all font-mono">{digest}</span></details>
          </> : install ? <>
            <p>탐색기에서 파일을 우클릭하고 <b>공공의료지원과 문서함에 넣기</b>에서 분류를 선택하면 바로 올라갑니다.</p>
            <div className="space-y-2 rounded-2xl bg-slate-100 p-4 text-[13px] text-slate-700">
              <p><b>1.</b> 설치 파일을 받아 직접 한 번 실행하세요.</p>
              <p><b>2.</b> 설치 창과 승인된 문서함에 뜨는 코드가 같으면 연결하세요.</p>
              <p><b>3.</b> Windows에 로그인하면 알림 프로그램이 시작됩니다. 설치 창에서 자동 시작을 끌 수 있어요.</p>
            </div>
            {status.push && <p>설치가 완료되면 같은 알림이 두 번 오지 않도록 브라우저 알림을 끕니다.</p>}
            {!pushAvailable && <p>이 환경은 브라우저 알림을 지원하지 않습니다.</p>}
            <p className="flex items-start gap-2 text-[13px] text-amber-900"><ShieldCheck size={16} className="mt-0.5 shrink-0"/>전자서명이 없는 사내 설치 파일입니다. 보안 경고가 뜨면 실행을 중단하고 전산 담당자에게 확인하세요.</p>
          </> : subscribed ? <>
            {repair ? <p>브라우저의 알림 권한이나 연결 상태가 변경되었습니다. 이 브라우저에서 알림을 다시 켜세요.</p> : <>
              <p className="flex items-center gap-2 font-semibold text-teal-800"><CircleCheck size={17}/>Windows 알림 · 이 브라우저</p>
              <p>다른 팀원이 자료를 올리면 분류와 등록자를 알려 드립니다. 알림을 누르면 해당 문서가 열립니다.</p>
              <p className="text-xs">Windows의 알림 설정과 브라우저 백그라운드 실행 상태에 따라 알림이 늦어질 수 있습니다.</p>
            </>}
          </> : intro && <>
            <p>다른 팀원이 자료를 올리면 Windows에서 알려 드립니다. 알림을 눌러 문서를 바로 확인하세요.</p>
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-2 flex items-center gap-2 text-xs font-bold text-teal-800"><BellRing size={16}/>공공의료지원과 문서함<span className="ml-auto font-medium text-slate-500">알림 예시</span></div>
              <b className="block text-[15px] text-slate-900">정책결정회의 · 새 자료</b>
              <p className="text-[13px]">홍길동님이 자료를 올렸습니다.</p>
            </div>
            <p className="text-[13px]">브라우저에서 <b>허용</b>하면 설치 없이 받을 수 있어요.<br/>알림에는 파일명이 표시되지 않습니다.</p>
          </>}
        {disconnecting && <p className="rounded-lg bg-amber-50 p-3 text-amber-900">이 PC의 업로드와 알림이 중단됩니다. 기존 문서와 브라우저 승인은 유지됩니다.</p>}
        {error && <p className="text-red-700" role="alert">{error}</p>}
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        {disconnecting ? <>
          <button className={quiet} onClick={() => setDisconnecting(false)}>취소</button>
          <button className={primary} disabled={busy} onClick={() => void save('unlink')}>연결 해제 확인</button>
        </> : <>
          {(status?.connected || status?.pending) && <button className={quiet} onClick={() => setDisconnecting(true)}>연결 해제</button>}
          {intro && <button className={quiet} disabled={busy} onClick={() => close()}>나중에</button>}
          {subscribed && <button className={quiet} disabled={busy} onClick={() => void save('disable')}>알림 끄기</button>}
          {(intro || (subscribed && repair && pushAvailable)) && <button disabled={busy} className={primary} onClick={() => void save('enable')}>
            {busy ? <LoaderCircle className="animate-spin" size={17}/> : <BellRing size={17}/>}알림 켜기
          </button>}
          {install && pushAvailable && <button className={quiet} disabled={busy} onClick={() => { setInstaller(false); setError(''); }}>돌아가기</button>}
          {(install || downloaded) && <button disabled={busy} className={primary} onClick={() => void save('download')}>
            {busy ? <LoaderCircle className="animate-spin" size={17}/> : <Download size={17}/>}{digest ? '다시 받기' : '설치 파일 받기'}
          </button>}
          {request && status?.challenge && !status.connected && <button className={primary} disabled={busy} onClick={() => void save('confirm')}><Check size={16}/>코드가 같아요 · 연결</button>}
          {error && !status && <button className={quiet} onClick={() => void refresh(request,'manual')}>다시 확인</button>}
          {!intro && !(install && pushAvailable) && (!request || !status?.challenge || status.connected) && <button className={subscribed && !repair ? primary : quiet} onClick={() => close()}>닫기</button>}
        </>}
      </div>
      {(intro || subscribed) && <button type="button" disabled={busy} className="mt-5 flex w-full items-center justify-center gap-2 border-t border-slate-200 pt-4 text-sm font-bold text-teal-800 hover:text-teal-950" onClick={() => { setInstaller(true); setError(''); }}>
        <FolderUp size={17}/>탐색기 우클릭 업로드 설치
      </button>}
      {(intro || (install && !pushAvailable)) && <button type="button" disabled={busy} className="mt-3 block w-full py-1.5 text-center text-xs font-medium text-slate-500 underline underline-offset-4" onClick={() => close(true)}>이 PC에서 다시 보지 않기</button>}
    </div>
  </dialog>;
}
