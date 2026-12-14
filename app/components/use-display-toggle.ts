'use client';

import { useState } from 'react';

// The portal mounts its display controls on the client after the session loads.
export function useDisplayToggle(key: string) {
  const [enabled, setEnabled] = useState(() => {
    try { return typeof window !== 'undefined' && localStorage.getItem(key) === '1'; }
    catch { return false; }
  });

  return [enabled, () => {
    setEnabled(!enabled);
    try { localStorage.setItem(key, enabled ? '0' : '1'); }
    catch { /* The control still works when local storage is unavailable. */ }
  }] as const;
}
