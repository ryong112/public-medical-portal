import { getDayDistance } from '@/lib/schedule-proximity';
import styles from './schedule-countdown.module.css';

type CountdownProps = {
  date: string;
  today: string;
  deadline?: boolean;
  className?: string;
};

export default function ScheduleCountdown({ date, today, deadline, className = styles.badge }: CountdownProps) {
  const days = getDayDistance(date, today);
  if (days === null) return null;

  const label = days < 0 ? (deadline ? '지연' : '진행 중') : days === 0 ? 'D-Day' : `D-${days}`;
  const tone = days < 0 ? (deadline ? 'due' : 'active') : days === 0 ? 'due' : days <= 3 ? 'soon' : days <= 7 ? 'week' : 'later';
  return <span className={className} data-countdown={label} data-tone={tone} data-imminent={days === 0 || days === 1}>{label}</span>;
}
