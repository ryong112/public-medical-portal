import type { PhotoAnalysis, PhotoSchedule, StoredCorrection } from './analysis.ts';

export type SpellingHint = { misread: string; spelling: string; kind?: 'contextual' };

const MAX_CORRECTIONS = 60;
const MAX_HINTS = 20;
const MAX_ROWS = 160;
const MAX_TITLE_LENGTH = 200;
const MIN_CONTEXT = 3;
const MIN_LEADING_CONTEXT = 4;
const canonical = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').toLocaleLowerCase('ko-KR');
const hangul = /^[가-힣]+$/u;
const words = (text: string) => text.matchAll(/[가-힣]+/gu);
const boundedTitle = (text: unknown) => typeof text === 'string' && text.length <= MAX_TITLE_LENGTH ? text.trim() : '';
const calendarWord = /^(?:(?:영|공|일|이|삼|사|오|육|칠|팔|구|십|백|천|만|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스물|스무|서른)+(?:년|월|일|시|분|회기|주|차)|(?:오전|오후|새벽|정오|자정|오늘|내일|어제))/u;

type Pair = {
  misread: string;
  spelling: string;
  fromKey: string;
  toKey: string;
  word: string;
  correctedWord: string;
  changedAt: number;
  length: number;
  leadingContext?: string;
};

/** A short location word can borrow context only from an adjoining strong title word. */
const leadingContext = (text: string, index: number): string | undefined =>
  /([가-힣]{4,})(?:[ \t]+|[ \t]*[-‐‑‒–—−(（][ \t]*)$/u.exec(text.slice(0, index))?.[1];

const hasLiteralWord = (text: string, word: string, anchor?: string): boolean =>
  [...words(text)].some((token) => token[0] === word && (!anchor || leadingContext(text, token.index) === anchor));

/** Only learn a small spelling change inside one word, not intentional renames or changed details. */
function spellingPair(misread: string, spelling: string): Pair | undefined {
  const fromKey = canonical(misread), toKey = canonical(spelling);
  if (!fromKey || fromKey === toKey || fromKey.length !== toKey.length) return undefined;
  let first = 0;
  while (fromKey[first] === toKey[first]) first++;
  let end = fromKey.length;
  while (fromKey[end - 1] === toKey[end - 1]) end--;
  if (end - first > 2 || !hangul.test(fromKey.slice(first, end)) || !hangul.test(toKey.slice(first, end))) return undefined;

  for (const token of words(misread)) {
    const word = token[0];
    const start = canonical(misread.slice(0, token.index)).length;
    if (start > first || end > start + word.length) continue;
    const anchor = leadingContext(misread, token.index);
    // Standalone short forms are more likely names, initials or organizational codes.
    if (word.length < 2 || (word.length < MIN_LEADING_CONTEXT && !anchor) || calendarWord.test(word)) return undefined;
    const correctedWord = toKey.slice(start, start + word.length);
    if (!hangul.test(correctedWord) || calendarWord.test(correctedWord)) return undefined;
    return { misread, spelling, fromKey, toKey, word, correctedWord, changedAt: first - start, length: end - first, leadingContext: anchor };
  }
  return undefined;
}

function conflicts(corrections: StoredCorrection[]) {
  const byFrom = new Map<string, Map<string, Pair | undefined>>();
  for (const entry of corrections.slice(0, MAX_CORRECTIONS)) {
    const misread = boundedTitle(entry.ai_title);
    const spelling = boundedTitle(entry.corrected_title);
    const from = canonical(misread), to = canonical(spelling);
    if (!from || !to || from === to) continue;
    const alternatives = byFrom.get(from) ?? new Map();
    const pair = spellingPair(misread, spelling);
    const prior = alternatives.get(to);
    if (!alternatives.has(to) || (pair && (!prior || pair.changedAt > prior.changedAt
      || (!prior.leadingContext && pair.leadingContext)))) alternatives.set(to, pair);
    byFrom.set(from, alternatives);
  }
  const pairs: Pair[] = [];
  const blocked: string[] = [];
  for (const [from, alternatives] of byFrom) {
    if (alternatives.size !== 1) blocked.push(from);
    else {
      const pair = alternatives.values().next().value;
      if (pair) pairs.push(pair);
    }
  }
  return { pairs, blocked };
}

function touchesPerson(item: PhotoSchedule, ...spelling: string[]): boolean {
  const people = item.person_labels.map(canonical).filter(Boolean);
  return people.some((person) => spelling.some((text) => {
    const key = canonical(text);
    return key === person || (person.length >= 2 && key.includes(person));
  }));
}

// Modern Hangul syllables encode initial, medial and final consonant as coordinates.
function oneComponentApart(first: string, second: string, vowelOnly = false): boolean {
  const a = first.charCodeAt(0) - 0xAC00, b = second.charCodeAt(0) - 0xAC00;
  if (a < 0 || b < 0 || a > 11171 || b > 11171) return false;
  const initial = Math.floor(a / 588) !== Math.floor(b / 588);
  const aMedial = Math.floor(a / 28) % 21, bMedial = Math.floor(b / 28) % 21;
  const medial = aMedial !== bMedial;
  const final = a % 28 !== b % 28;
  if (!vowelOnly) return Number(initial) + Number(medial) + Number(final) === 1;
  // Short terms are frequently real place names. Only allow a simple shared vowel shape, not compound vowels.
  return medial && !initial && !final
    && [[0, 2], [4, 6], [8, 13, 18]].some((family) => family.includes(aMedial) && family.includes(bMedial));
}

function contextualTitle(item: PhotoSchedule, observedTitle: string, observedSource: string, pairs: Pair[]): string | undefined {
  const proposals = new Set<string>();
  for (const token of words(observedTitle)) {
    const observedWord = token[0];
    if (observedWord.length < 2 || calendarWord.test(observedWord) || touchesPerson(item, observedWord)) continue;
    for (const pair of pairs) {
      const { word, correctedWord, changedAt } = pair;
      const anchor = changedAt < MIN_CONTEXT ? pair.leadingContext : undefined;
      if (pair.length !== 1 || (changedAt < MIN_CONTEXT && (!anchor || leadingContext(observedTitle, token.index) !== anchor))
        || word.length !== observedWord.length
        || !observedWord.startsWith(word.slice(0, changedAt))
        || observedWord.slice(changedAt + 1) !== word.slice(changedAt + 1)
        || !hasLiteralWord(observedSource, observedWord, anchor)
        || touchesPerson(item, pair.misread, pair.spelling, correctedWord)) continue;
      const observed = observedWord[changedAt];
      const vowelOnly = observedWord.length < MIN_LEADING_CONTEXT;
      if (observed === correctedWord[changedAt]
        || (!oneComponentApart(observed, word[changedAt], vowelOnly)
          && !oneComponentApart(observed, correctedWord[changedAt], vowelOnly))) continue;
      // Keep every other character (including spaces, numbers and symbols) exactly as observed.
      const index = token.index + changedAt;
      proposals.add(observedTitle.slice(0, index) + correctedWord[changedAt] + observedTitle.slice(index + 1));
      if (proposals.size > 1) return undefined;
    }
  }
  return proposals.values().next().value;
}

export function buildSpellingHints(analysis: PhotoAnalysis, corrections: StoredCorrection[]): SpellingHint[] {
  const { pairs, blocked } = conflicts(corrections);
  const exact = new Map<string, SpellingHint>();
  const contextual = new Map<string, SpellingHint | null>();
  for (const item of analysis.schedules.slice(0, MAX_ROWS)) {
    if (item.schedule_type === 'leave') continue;
    const title = boundedTitle(item.title);
    // Never join title and raw text, or one row with another.
    const observedSource = item.source_text.slice(0, MAX_TITLE_LENGTH * 2);
    const sources = [canonical(title), canonical(observedSource)];
    if (blocked.some((term) => sources.some((source) => source.includes(term)))) continue;
    const matches = pairs.filter(({ fromKey, misread, spelling, word, correctedWord, leadingContext: anchor }) =>
      !touchesPerson(item, misread, spelling, word, correctedWord) && sources.some((source, index) => source.includes(fromKey)
        && (word.length >= MIN_LEADING_CONTEXT || hasLiteralWord(index === 0 ? title : observedSource, word, anchor))));
    if (matches.length) {
      for (const pair of matches) exact.set(pair.fromKey, { misread: pair.misread, spelling: pair.spelling });
      continue;
    }
    if (!title) continue;
    const proposal = contextualTitle(item, title, observedSource, pairs);
    if (!proposal) continue;
    const key = canonical(title);
    const existing = contextual.get(key);
    if (existing === null || (existing && canonical(existing.spelling) !== canonical(proposal))) contextual.set(key, null);
    else contextual.set(key, { misread: title, spelling: proposal, kind: 'contextual' });
  }
  return [...exact.values(), ...[...contextual.entries()].flatMap(([key, hint]) =>
    hint && !exact.has(key) ? [hint] : [])].slice(0, MAX_HINTS);
}

/** Proposals are shown only against the still-matching whole title and an exact raw token. */
export function getSpellingSuggestion(item: PhotoSchedule, hints: SpellingHint[]): string | undefined {
  const title = boundedTitle(item.title);
  if (!title || item.schedule_type === 'leave') return undefined;
  const key = canonical(title);
  const proposals = new Set<string>();
  for (const hint of hints) {
    if (canonical(hint.misread) !== key) continue;
    const pair = spellingPair(hint.misread, hint.spelling);
    if (!pair || (hint.kind === 'contextual' && pair.length !== 1)
      || touchesPerson(item, hint.misread, hint.spelling, pair.word, pair.correctedWord)) continue;
    const anchor = pair.changedAt < MIN_CONTEXT ? pair.leadingContext : undefined;
    if ((pair.changedAt < MIN_CONTEXT && !anchor)
      || !hasLiteralWord(item.source_text.slice(0, MAX_TITLE_LENGTH * 2), pair.word, anchor)) continue;
    const tokens = [...words(title)].filter((token) => token[0] === pair.word && (!anchor || leadingContext(title, token.index) === anchor));
    if (tokens.length !== 1) continue;
    const index = tokens[0].index + pair.changedAt;
    proposals.add(title.slice(0, index) + pair.correctedWord.slice(pair.changedAt, pair.changedAt + pair.length) + title.slice(index + pair.length));
  }
  return proposals.size === 1 ? proposals.values().next().value : undefined;
}
