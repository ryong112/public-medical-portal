import { useLayoutEffect, useRef, useState } from 'react';
import { PanelsTopLeft, X } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import styles from './portal-actions.module.css';

type Destination = 'files' | 'calendar' | 'dashboard';

const channel = 'department:metrics';
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function allowClose(frame: HTMLIFrameElement | null) {
  const child = frame?.contentDocument?.defaultView as (Window & { canLeave?: () => boolean }) | null;
  return typeof child?.canLeave !== 'function' || child.canLeave();
}

async function dispatchMetrics(message: Record<string, unknown>, send: (error: string | null, result?: unknown) => void) {
  try {
    const year = message.year;
    if (typeof year !== 'number' || !Number.isInteger(year) || year < 2026 || year > 2100) return send('INVALID');
    const input = message.data;
    const known = isObject(input) && typeof input.known === 'number' && Number.isSafeInteger(input.known) ? input.known : -1;
    const query = { p_year: year, p_known: known };
    const team = message.team;
    if (team !== 'public' && team !== 'child' && team !== 'ict') return send('INVALID');
    const read = message.verb === 'read';
    const reset = message.verb === 'resetYear' && isObject(input) && typeof input.all === 'boolean' &&
      isObject(input.versions) && typeof input.phrase === 'string' && input.phrase.length < 40
      ? { p_year: year, p_team: team, p_all: input.all, p_versions: input.versions, p_confirmation: input.phrase }
      : null;
    if (!read && !reset && (message.verb !== 'save' || !isObject(input) ||
      typeof input.version !== 'number' || !Number.isSafeInteger(input.version) || input.version < 0 ||
      !isObject(input.plan) || input.plan.year !== year || !isObject(input.values) ||
      (team === 'public' ? input.plan.v !== 2 || 'team' in input.plan : input.plan.team !== team))) return send('INVALID');
    // Keep the existing browser session inside Supabase's client. Never relay a token to the iframe.
    const params = !read && !reset && isObject(input)
      ? { p_year: year, p_version: input.version, p_plan: input.plan, p_values: input.values }
      : null;
    const { data, error } = reset
      ? await supabase.rpc('reset_metrics_beta', reset)
      : team === 'public'
      ? (params
        ? await supabase.rpc('save_rehab_metrics_beta', params)
        : await supabase.rpc('read_rehab_metrics_beta', query))
      : (params
        ? await supabase.rpc('save_department_team_metrics_beta', {p_team: team, ...params})
        : await supabase.rpc('read_department_team_metrics_beta', {p_team: team, ...query}));
    if (error) {
      if (error.code === 'P4090' || error.code === '40001') return send('CONFLICT');
      if (error.code === '42501') return send('PERMISSION');
      if (error.code?.startsWith('22')) return send('INVALID');
      return send('UNAVAILABLE');
    }
    if (!isObject(data)) return send('UNAVAILABLE');
    send(null, { version: data.version, admin: data.admin, state: data.state, unchanged: data.unchanged === true });
  } catch {
    send('UNAVAILABLE');
  }
}

export default function DepartmentHub({ onNavigate }: { onNavigate: (view: Destination) => void }) {
  const [active, setActive] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);

  const bindEscape = () => {
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    // Keyboard events in a child document do not bubble to the native dialog.
    doc.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || doc.querySelector('dialog[open], [aria-modal="true"]')) return;
      event.preventDefault();
      if (allowClose(frame.current)) dialog.current?.close();
    });
  };

  useLayoutEffect(() => {
    if (!active) return;
    const navigate = (event: MessageEvent) => {
      const source = frame.current?.contentWindow;
      if (!dialog.current?.open || !source || event.source !== source || event.origin !== window.location.origin) return;
      const data = event.data;
      if (!isObject(data)) return;
      if (data.type === channel) {
        const id = data.id;
        const currentDocument = frame.current?.contentDocument;
        if (!currentDocument || currentDocument.location.pathname !== '/department-hub.html' ||
          typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return;
        void dispatchMetrics(data, (error, result) => {
          if (dialog.current?.open && frame.current?.contentDocument === currentDocument)
            source.postMessage({ type: channel + ':reply', id, team: data.team, error, result }, window.location.origin);
        });
        return;
      }
      if (data.type !== 'department:open') return;
      const view = data.view;
      if (view !== 'files' && view !== 'calendar' && view !== 'dashboard' && view !== 'close') return;
      dialog.current.close();
      if (view !== 'close') onNavigate(view);
    };
    window.addEventListener('message', navigate);
    return () => window.removeEventListener('message', navigate);
  }, [active, onNavigate]);

  return <>
    <button type="button" ref={launcher} className={styles.external + ' ' + styles.metricsBeta}
      title="실적공유 베타" aria-label="실적공유 베타" aria-haspopup="dialog"
      onClick={() => { dialog.current?.showModal(); setActive(true); }}>
      <PanelsTopLeft size={17} aria-hidden="true" />
      <span>실적공유 <b>베타</b></span>
    </button>
    <dialog ref={dialog} aria-label="실적공유 베타" className={styles.hubDialog}
      onCancel={event => { if (!allowClose(frame.current)) event.preventDefault(); }}
      onClose={() => { setActive(false); launcher.current?.focus({ preventScroll: true }); }}>
      <div className={styles.hubBar}>
        <strong>실적공유 베타</strong>
        <button type="button" aria-label="실적공유 베타 닫기"
          onClick={() => { if (allowClose(frame.current)) dialog.current?.close(); }}>
          <X size={18} aria-hidden="true" />닫기
        </button>
      </div>
      {active && <iframe ref={frame} title="실적공유 베타" src="/department-hub.html" referrerPolicy="no-referrer" onLoad={bindEscape} />}
    </dialog>
  </>;
}
