// Increase the ID (YYYYMMDD + revision) only when publishing a new team-facing note.
// Routine deploys and copy fixes keep the existing ID.
export const portalRelease = {
  id: 2026122901,
  date: '2026-12-29',
  title: '새 자료를 더 빨리 확인하세요',
  changes: [
    {
      icon: 'bell',
      title: '새 자료 알림',
      body: '팀원이 자료를 올리면 Windows에 분류와 등록자가 표시돼요. 알림을 누르면 해당 문서가 열립니다.',
    },
    {
      icon: 'folder',
      title: '우클릭으로 바로 업로드',
      body: '문서함을 닫아도 파일을 우클릭해 ‘공공의료지원과 문서함에 넣기’에서 분류를 고르면 바로 올라갑니다.',
    },
    {
      icon: 'screen',
      title: '전광판 운영 종료',
      body: '오늘의 일정과 공지, 휴가 현황은 홈에서 확인하세요.',
    },
  ],
  previous: [
    ['연도 문서 정리', '이전 분류명으로 남은 회의 자료를 별도 ZIP으로 받고 정리할 수 있어요. 현재 분류에 다시 올린 문서는 유지됩니다. 공공어린이재활운영단의 올해 등록 문서는 현재 분류에서 정리할 수 있어요.'],
    ['빠른 일정 입력', '상단 번개 버튼에서 ‘내일 1630 팀회의’처럼 한 줄로 입력하고 날짜와 시간을 확인하세요.'],
    ['회의 자료와 대행 업무', '일정에 회의 자료를 연결하고, 부재 시 업무를 대신할 팀원과 할 일을 지정할 수 있어요.'],
    ['문서 미리보기와 버전 관리', '파일을 누르면 미리보기가 열려요. 자료를 교체할 때 ‘새 버전 선택’을 사용하면 이전 파일도 다시 받을 수 있습니다.'],
  ],
} as const;

export function releaseKey(userId: string) {
  return 'portal-release:' + userId;
}

export function releaseSeen(lastRelease: unknown, localRelease: string | null) {
  return typeof lastRelease === 'number' && Number.isSafeInteger(lastRelease) && lastRelease >= 0 &&
    (lastRelease >= portalRelease.id || Number(localRelease) >= portalRelease.id);
}

export function releaseEligible(search: string, hash: string) {
  const params = new URLSearchParams(search);
  return !hash && !params.has('document') && !params.has('share') && !params.has('schedule');
}
