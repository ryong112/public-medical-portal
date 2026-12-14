'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Clock3 } from 'lucide-react';

interface DirectTimeInputProps {
  label: string;
  value: string;
  helpId?: string;
  disabled?: boolean;
  allowEmpty?: boolean;
  ariaLabel?: string;
  /** A filtered list can unmount the field. Keep a rejected draft in its row for correction. */
  onInvalidValue?: (value: string) => void;
  minimumTime?: string;
  durationFrom?: string;
  onChange: (value: string) => void;
}

const toMinutes = (time: string) => {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
};

const parseDirectTime = (input: string) => {
  const normalized = input.trim().replace(/\s+/gu, '');
  const colonMatch = normalized.match(/^(\d{1,2}):(\d{1,2})$/u);
  let hour: number;
  let minute: number;

  if (colonMatch) {
    hour = Number(colonMatch[1]);
    minute = Number(colonMatch[2]);
  } else {
    if (!/^\d{1,4}$/u.test(normalized)) return null;
    const digits = normalized;
    if (digits.length < 1 || digits.length > 4) return null;
    if (digits.length <= 2) {
      hour = Number(digits);
      minute = 0;
    } else {
      hour = Number(digits.slice(0, -2));
      minute = Number(digits.slice(-2));
    }
  }

  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
};

const formatDuration = (minutes: number) => {
  if (minutes <= 0) return '';
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${remainder}분`;
  if (remainder === 0) return `${hours}시간`;
  return `${hours}시간 ${remainder}분`;
};

const formatTwelveHourTime = (time: string) => {
  if (!/^\d{2}:\d{2}$/u.test(time)) return time;
  const [hour, minute] = time.split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`;
};

export default function DirectTimeInput({
  label,
  value,
  helpId,
  disabled = false,
  allowEmpty = false,
  ariaLabel,
  onInvalidValue,
  minimumTime,
  durationFrom,
  onChange,
}: DirectTimeInputProps) {
  const inputId = useId();
  const displayTime = /^(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/u.exec(value)?.[1] ?? value;
  // A rejected edit must stay visible until corrected or explicitly cancelled.
  const [draft, setDraft] = useState<string | null>(null);
  const timeError = '시간은 0~23시, 분은 0~59분으로 입력해 주세요.';
  const [error, setError] = useState(() => onInvalidValue && displayTime && !parseDirectTime(displayTime) ? timeError : '');
  const beforeEdit = useRef(value);
  const cancelEdit = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const editing = draft !== null;

  // Switching 4:30 to 16:30 resets the caret. Select after React writes the
  // 24-hour value, only on entry, so typing replaces it rather than appending.
  useLayoutEffect(() => {
    if (editing && inputRef.current === document.activeElement) inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    if (cancelEdit.current) {
      cancelEdit.current = false;
      return;
    }
    if (disabled || draft === null) return;
    if (allowEmpty && !draft.trim()) {
      setDraft(null);
      setError('');
      if (displayTime) onChange('');
      return;
    }
    const parsed = parseDirectTime(draft);
    if (!parsed) {
      setError(timeError);
      onInvalidValue?.(draft);
      return;
    }
    if (minimumTime && toMinutes(parsed) <= toMinutes(minimumTime)) {
      setError('시작 시간 이후로 입력해 주세요.');
      return;
    }
    setDraft(null);
    setError('');
    if (parsed !== displayTime) onChange(parsed);
  };

  const preview = draft === null ? displayTime : parseDirectTime(draft);
  const hour = preview && /^\d{2}:\d{2}$/u.test(preview) ? Number(preview.slice(0, 2)) : null;
  const period = hour === null ? '' : hour < 12 ? '오전' : '오후';
  const duration = durationFrom && preview && /^\d{2}:\d{2}$/u.test(preview)
    ? formatDuration(toMinutes(preview) - toMinutes(durationFrom))
    : '';

  return (
    <label className="block min-w-0">
      <span className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-xs font-semibold text-slate-600">
        <span>{label}</span>
        {!disabled && duration && <span className="text-blue-600">{duration}</span>}
      </span>
      <span className={`flex min-h-11 min-w-0 items-center rounded-xl border bg-white transition-colors focus-within:ring-2 ${
        !disabled && error ? 'border-red-300 focus-within:border-red-500 focus-within:ring-red-100' : 'border-slate-200 focus-within:border-blue-500 focus-within:ring-blue-100'
      } ${disabled ? 'cursor-not-allowed bg-slate-100' : ''}`}>
        <Clock3 size={14} className={`ml-3 shrink-0 ${disabled ? 'text-slate-300' : 'text-blue-500'}`} />
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          data-direct-time
          autoComplete="off"
          disabled={disabled}
          value={disabled ? '' : draft ?? formatTwelveHourTime(displayTime)}
          placeholder={disabled ? '선택 안 함' : allowEmpty ? '미정' : '예: 1030'}
          aria-label={ariaLabel ?? `${label} 시간 직접 입력`}
          aria-invalid={!disabled && Boolean(error)}
          aria-describedby={`${helpId ?? `${inputId}-help`}${!disabled && error ? ` ${inputId}-error` : ''}`}
          onFocus={(event) => {
            if (editing) event.currentTarget.select();
            else {
              beforeEdit.current = value;
              setDraft(displayTime);
            }
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            setError('');
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              cancelEdit.current = true;
              setDraft(null);
              if (onInvalidValue && value !== beforeEdit.current) onChange(beforeEdit.current);
              setError(onInvalidValue && beforeEdit.current && !parseDirectTime(beforeEdit.current) ? timeError : '');
              event.currentTarget.blur();
            }
          }}
          className="w-full min-w-0 flex-1 bg-transparent px-2 py-2.5 text-base font-bold tabular-nums text-slate-800 outline-none placeholder:text-slate-400 disabled:cursor-not-allowed"
        />
        {!disabled && period && <span className="mr-2.5 shrink-0 whitespace-nowrap rounded-md bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">{period}</span>}
      </span>
      {!helpId && <span id={`${inputId}-help`} className="mt-1.5 block text-xs leading-relaxed text-slate-500">{disabled ? '사용하지 않는 시간입니다.' : '24시간 기준 입력 · 예: 930, 14:20'}</span>}
      {!disabled && error && <span id={`${inputId}-error`} role="alert" className="mt-1 block text-xs font-semibold leading-relaxed text-red-600">{error}</span>}
    </label>
  );
}
