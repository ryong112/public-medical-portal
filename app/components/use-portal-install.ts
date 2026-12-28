'use client';

import { useEffect, useState } from 'react';

interface InstallPrompt extends Event {
  prompt: () => Promise<unknown>;
}

// Listen before device approval finishes. A prompt is single-use and must be
// triggered by the person using the browser, including on managed PCs.
export function usePortalInstall() {
  const [request, setRequest] = useState<InstallPrompt | null>(null);
  useEffect(() => {
    if (window.matchMedia('(display-mode: standalone)').matches) return;
    const offer = (event: Event) => {
      if (!('prompt' in event) || typeof event.prompt !== 'function') return;
      event.preventDefault();
      setRequest(event as InstallPrompt);
    };
    const clear = () => setRequest(null);
    window.addEventListener('beforeinstallprompt', offer);
    window.addEventListener('appinstalled', clear);
    return () => {
      window.removeEventListener('beforeinstallprompt', offer);
      window.removeEventListener('appinstalled', clear);
    };
  }, []);

  if (!request) return undefined;
  return () => {
    setRequest(null);
    void request.prompt().catch(() => {
      window.alert('브라우저의 앱 메뉴에서 이 사이트를 앱으로 설치해 주세요.');
    });
  };
}
