import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: '공공의료지원과 문서함',
    short_name: '공공의료 문서함',
    description: '공유 문서, 팀 일정과 공지사항을 한곳에서 확인합니다.',
    lang: 'ko',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#eef1f6',
    theme_color: '#19243b',
    icons: [
      { src: '/portal-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/portal-512.png', sizes: '512x512', type: 'image/png' },
    ],
    shortcuts: [
      { name: '전체 문서', url: '/?view=files', description: '공유 문서 목록 열기' },
      { name: '일정 공유', url: '/?view=calendar', description: '월간 달력 열기' },
    ],
  };
}
