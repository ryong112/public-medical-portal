'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export function usePortalList<T>(read: (signal: AbortSignal) => Promise<T[]>, errorMessage: string) {
  const [rows, setRows] = useState<T[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const current = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setLoading(true);
    try {
      const next = await read(controller.signal);
      if (controller.signal.aborted) return;
      setRows(next);
      setError('');
    } catch {
      if (!controller.signal.aborted) setError(errorMessage);
    } finally {
      if (current.current === controller) {
        current.current = null;
        setLoading(false);
      }
    }
  }, [read, errorMessage]);

  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return { rows, setRows, refresh, cancel, error, loading };
}
