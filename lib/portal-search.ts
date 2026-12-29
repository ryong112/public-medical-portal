export const normalizeTerm = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

function key(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

// Timestamps in Supabase are UTC. Calendar dates and file labels are Korean business dates.
export function searchDate(input?: string | null) {
  if (!input) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input;
  const time = Date.parse(input);
  return Number.isFinite(time) ? new Date(time + 9 * 3600000).toISOString().slice(0, 10) : '';
}

export function portalQuery(input: string, today = new Date()) {
  const year = today.getFullYear(), month = today.getMonth(), date = today.getDate();
  let start = '', end = '', monthNumber = 0;
  let words = input.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (words.length > 1 && /^["“].*["”]$/u.test(words)) {
    const tokens = [normalizeTerm(words.slice(1, -1))].filter(Boolean);
    return { scope: () => true, tokens, period: undefined, matches: (target: string) => tokens.every(token => target.includes(token)) };
  }
  const period = /(?:^|\s)((?:(?:20\d{2}년|올해|작년|내년)\s*)?(?:1[0-2]|0?[1-9])월|20\d{2}년|올해|작년|내년|(?:이번|지난|다음)\s*(?:주|달)|어제|오늘|내일)(?=\s|$)/u.exec(words);
  if (period) {
    const matched = period[1].replace(/\s/g, '');
    words = words.replace(period[0], ' ').trim();
    const m = /(\d+)월$/u.exec(matched);
    const y = /^(20\d{2}년|올해|작년|내년)/u.exec(matched);
    const yy = !y || y[1] === '올해' ? year : y[1] === '작년' ? year - 1 : y[1] === '내년' ? year + 1 : Number(y[1].slice(0, 4));
    const offset = /^(지난|어제)/u.test(matched) ? -1 : /^(다음|내일)/u.test(matched) ? 1 : 0;
    if (m && !y) monthNumber = Number(m[1]);
    else if (m || matched.endsWith('달')) {
      const target = m ? Number(m[1]) - 1 : month + offset;
      start = key(new Date(yy, target, 1)); end = key(new Date(yy, target + 1, 0));
    } else if (y) {
      start = yy + '-01-01'; end = yy + '-12-31';
    } else if (matched.endsWith('주')) {
      const monday = date - (today.getDay() + 6) % 7 + offset * 7;
      start = key(new Date(year, month, monday)); end = key(new Date(year, month, monday + 6));
    } else start = end = key(new Date(year, month, date + offset));
  }
  const onlyDocs = /(?:^|\s)(?:문서|파일)(?=\s|$)/u.test(words);
  const onlySchedules = /(?:^|\s)일정(?=\s|$)/u.test(words);
  const onlyOwner = /(?:^|\s)담당(?:자)?(?=\s|$)/u.test(words);
  const tokens = words.split(/\s/u).filter(term => !/^(?:문서|파일|일정|담당|담당자)$/u.test(term))
    .map(normalizeTerm).filter(Boolean);
  function dateMatches(first: string, last = first, title = '') {
    if (monthNumber) {
      if (new RegExp('(?:^|[^0-9])0?' + monthNumber + '월').test(title)) return true;
      if (!first) return false;
      const yy = Number(first.slice(0, 4)) + (Number(first.slice(5, 7)) > monthNumber ? 1 : 0);
      return key(new Date(yy,monthNumber-1,1)) <= (last || first) && key(new Date(yy,monthNumber,0)) >= first;
    }
    return !start || (first <= end && (last || first) >= start);
  }
  function scope(group: string, owner: string, first: string, last?: string, title?: string) {
    if (onlyDocs && group !== '문서' || onlySchedules && group !== '일정') return false;
    if (onlyOwner && (!owner || tokens.length && !tokens.some(word => normalizeTerm(owner).includes(word)))) return false;
    return dateMatches(first, last, title);
  }
  function matches(target: string) {
    return tokens.every(term => target.includes(term));
  }
  return { scope, tokens, matches, period: period?.[1] };
}

export function searchMemberText(members: { id: string; display_name: string; handle?: string }[]) {
  const values = new Map(members.map(member => [member.id, member.display_name + ' ' + (member.handle ?? '')]));
  return (id: unknown) => typeof id === 'string' ? values.get(id) ?? '' : '';
}
