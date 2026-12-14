'use client';

import Image from 'next/image';
import { Pause, Play } from 'lucide-react';
import { useDisplayToggle } from './use-display-toggle';
import styles from './campus-photo.module.css';

// Both layers use the same responsive source, so the browser downloads one photo.
const photo = {
  src: '/hospital-front.jpg',
  width: 6000,
  height: 4000,
  sizes: '(max-width: 750px) min(60vw, 265px), min(57vw, 58vh, 640px)',
  loading: 'eager',
} as const;

export default function CampusPhoto() {
  const [paused, togglePause] = useDisplayToggle('portal-campus-paused');
  const label = paused ? '구름 애니메이션 재생' : '구름 애니메이션 일시정지';

  return <div className={styles.scene}>
    <div className={styles.photo} aria-hidden="true">
      <Image {...photo} alt="" />
      <Image {...photo} alt="" className={styles.sky} data-paused={paused || undefined} />
    </div>
    <button type="button" className={styles.motion} aria-label={label} title={label} onClick={togglePause}>
      {paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
    </button>
  </div>;
}
