'use client';

import { Bell, BellRing, Check, ChevronDown, ChevronRight, FileText, FolderUp, LoaderCircle, MonitorOff, Sparkles, X } from 'lucide-react';
import { portalRelease } from '@/lib/portal-release';
import styles from './portal-release-notes.module.css';

type Props = {
  onClose: () => void;
  onEnable?: () => void;
  onInstall?: () => void;
  connected: boolean;
  subscribed: boolean;
  busy: boolean;
  error: string;
};

const icons = { bell: BellRing, folder: FolderUp, screen: MonitorOff };

export default function PortalReleaseNotes({ onClose, onEnable, onInstall, connected, subscribed, busy, error }: Props) {
  return <div className={styles.layout} data-release-notes={portalRelease.id}>
    <div className={styles.header}>
      <div className={styles.mark} aria-hidden="true">
        <div><FileText size={41} strokeWidth={1.5}/></div>
        <span><Bell size={24} strokeWidth={2.2} /></span>
      </div>
      <div className={styles.eyebrow}>
        <Sparkles size={15} aria-hidden="true" />문서함 패치노트
        <time dateTime={portalRelease.date}>{portalRelease.date.replaceAll('-', '. ')}</time>
      </div>
      <h2 id="portal-release-title">{portalRelease.title}</h2>
      <button type="button" className={styles.close} disabled={busy} onClick={onClose} aria-label="패치노트 닫기"><X size={19}/></button>
    </div>
    <div className={styles.body}>
      <ul>
        {portalRelease.changes.map(item => {
          const Icon = icons[item.icon];
          const installed = item.icon === 'folder' && connected;
          const active = item.icon === 'bell' && subscribed;
          return <li key={item.icon}>
            <span className={styles[item.icon]} aria-hidden="true"><Icon size={19} strokeWidth={2.1}/></span>
            <div>
              <h3>{item.title}
                {installed || active ? <small><Check size={12}/>{installed ? '연결됨' : '사용 중'}</small> :
                  item.icon === 'bell' ? <small>설치 없이 사용</small> :
                  item.icon === 'folder' && <small className={styles.optional}>선택 설치</small>}
              </h3>
              <p>{item.body}</p>
              {item.icon === 'folder' && onInstall && <button type="button" disabled={busy} className={styles.textLink} onClick={onInstall}>
                우클릭 업로드 설치 안내<ChevronRight size={14} aria-hidden="true"/>
              </button>}
            </div>
          </li>;
        })}
      </ul>
      <details className={styles.previous}>
        <summary>최근 바뀐 일정·문서 기능<ChevronDown size={16} aria-hidden="true"/></summary>
        <dl>{portalRelease.previous.map(([name, text]) => <div key={name}><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
      </details>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>
    <div className={styles.footer}>
      <p>다시 보기 <span>개인 알림 → 패치노트</span></p>
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={onClose} className={onEnable ? styles.secondary : styles.primary}>확인했어요</button>
        {onEnable && <button type="button" disabled={busy} onClick={onEnable} className={styles.primary}>
          {busy ? <LoaderCircle className="motion-safe:animate-spin" size={16}/> : <BellRing size={16}/>}알림 켜기
        </button>}
      </div>
    </div>
  </div>;
}
