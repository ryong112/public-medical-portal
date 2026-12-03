import { createClient } from 'npm:@supabase/supabase-js@2.104.0';
import { buildPhotoPrompt, buildPhotoReviewPrompt, normalizePhotoAnalysis, photoAnalysisSchema, reconcilePhotoAnalyses, relevantSpellingHints, validDate, withSpellingReviewSuggestions, type StoredCorrection } from './analysis.ts';
import { fetchWithPhotoRetry, getPhotoReviewDetail, isPhotoBase64, PHOTO_MODEL_BUDGET_MS, photoPhaseDeadline } from './request.ts';
import { authorizeWhiteboardRequest, extractUserBearer, MAX_IMAGE_BASE64_LENGTH, PhotoBodyError, readBoundedPhotoBody } from './access.ts';
import { attachWhiteboardStaffAliases, readWhiteboardStaffAliases } from './people.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const allowedMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

const clientKey = (): string | undefined => {
  const newKeys = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (newKeys) {
    const parsed = JSON.parse(newKeys) as Record<string, unknown>;
    if (typeof parsed.default === 'string') return parsed.default;
  }
  return Deno.env.get('SUPABASE_ANON_KEY');
};

class AnalysisError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

const readPhoto = async (
  apiKey: string, model: string, imageBase64: string, mimeType: string, prompt: string,
  deadline: number, requestSignal: AbortSignal, phase: 'initial' | 'review', reviewDetail?: string,
  knownAliases?: ReadonlySet<string>,
) => {
  const remainingMs = Math.ceil(deadline - performance.now());
  if (remainingMs <= 0) throw new DOMException('Photo analysis stage timed out', 'TimeoutError');
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(remainingMs)]);
  const parts = [
    { inlineData: { mimeType, data: imageBase64 } },
    ...(phase === 'review' && reviewDetail ? [
      { text: '다음 사진은 같은 화이트보드 하반부를 확대한 보조 사진입니다. 새 달력이나 새 일정의 출처가 아닙니다. 날짜와 줄 위치는 첫 전체 사진을 기준으로 대응시키고, 확대에서 본 같은 글씨를 두 번 세지 마십시오.' },
      { inlineData: { mimeType: 'image/jpeg', data: reviewDetail } },
    ] : []),
    { text: prompt },
  ];
  const response = await fetchWithPhotoRetry(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 24576,
        mediaResolution: 'MEDIA_RESOLUTION_HIGH',
        responseMimeType: 'application/json',
        responseSchema: photoAnalysisSchema,
      },
    }),
  }, undefined, undefined, {
    maxRetries: phase === 'initial' ? 1 : 0,
    canStartRetry: (delayMs) => deadline - performance.now() >= delayMs + 12_000,
  });
  if (!response.ok) {
    if (response.body) void response.body.cancel().catch(() => undefined);
    console.error('Gemini analysis request failed:', response.status);
    if (response.status === 429) throw new AnalysisError('사진 분석 사용량이 많습니다. 잠시 후 다시 시도해 주십시오.', 429);
    if ([408, 500, 502, 503, 504].includes(response.status)) throw new AnalysisError('사진 분석 서비스가 일시적으로 혼잡합니다. 잠시 후 다시 시도해 주십시오.', 503);
    throw new AnalysisError('사진을 분석하지 못했습니다. 잠시 후 다시 시도해 주십시오.');
  }
  const result = await response.json();
  const candidate = result?.candidates?.[0];
  if (!candidate || (candidate.finishReason && candidate.finishReason !== 'STOP')) {
    throw new AnalysisError('사진 전체를 읽지 못했습니다. 사진을 선명하게 촬영하거나 나누어 다시 분석해 주십시오.');
  }
  const rawText = candidate.content?.parts
    ?.filter((part: { thought?: boolean }) => !part.thought)
    .map((part: { text?: string }) => part.text ?? '').join('') ?? '';
  if (!rawText.trim()) throw new AnalysisError('사진에서 일정을 읽지 못했습니다. 사진을 확인해 주십시오.');
  try {
    const analysis = JSON.parse(rawText);
    if (!analysis || !Array.isArray(analysis.schedules)) throw new Error('Missing schedule list');
    return normalizePhotoAnalysis(analysis, knownAliases);
  } catch {
    throw new AnalysisError('사진 분석 결과를 읽지 못했습니다. 다시 분석해 주십시오.');
  }
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'POST 요청만 지원합니다.' }, 405);

  try {
    const token = extractUserBearer(request.headers.get('Authorization'));
    if (!token) return jsonResponse({ error: '로그인 및 기기 승인이 필요합니다.' }, 401);
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const key = clientKey();
    if (!supabaseUrl || !key) return jsonResponse({ error: '사진 분석 권한을 확인하지 못했습니다.' }, 503);
    const caller = createClient(supabaseUrl, key, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const access = await authorizeWhiteboardRequest(token, async (jwt) => {
      const { data, error } = await caller.auth.getUser(jwt);
      if (error && (error.status === undefined || error.status === 0 || error.status >= 500)) throw error;
      return !error && !!data.user;
    }, async () => {
      const { data, error } = await caller.rpc('is_approved_human_device');
      if (error) throw error;
      return data === true;
    });
    if (!access.ok) {
      const error = access.status === 503 ? '사진 분석 권한을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.'
        : access.status === 401 ? '로그인 및 기기 승인이 필요합니다.' : '승인된 팀원 기기에서만 사진을 분석할 수 있습니다.';
      return jsonResponse({ error }, access.status);
    }

    const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
    if (!geminiApiKey) return jsonResponse({ error: 'Gemini API 키가 설정되지 않았습니다.' }, 500);

    const { imageBase64, mimeType, currentDate, targetMonth, reviewDetailBase64 } = await readBoundedPhotoBody(request);
    if (typeof imageBase64 !== 'string' || !imageBase64 || typeof mimeType !== 'string') {
      return jsonResponse({ error: '분석할 이미지가 없습니다.' }, 400);
    }
    if (!allowedMimeTypes.has(mimeType)) {
      return jsonResponse({ error: '지원하지 않는 이미지 형식입니다.' }, 400);
    }
    if (imageBase64.length > MAX_IMAGE_BASE64_LENGTH) {
      return jsonResponse({ error: '이미지가 너무 큽니다. 12MB 이하의 사진을 사용해 주십시오.' }, 413);
    }
    if (!isPhotoBase64(imageBase64)) {
      return jsonResponse({ error: '이미지 형식을 읽지 못했습니다. 사진을 다시 선택해 주세요.' }, 400);
    }
    const reviewDetail = getPhotoReviewDetail(reviewDetailBase64, imageBase64.length, MAX_IMAGE_BASE64_LENGTH);

    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!serviceRoleKey) {
      return jsonResponse({ error: 'Supabase 함수 환경이 올바르지 않습니다.' }, 500);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);
    const { data: claimed, error: claimError } = await supabaseAdmin.rpc('claim_whiteboard_analysis', { p_daily_limit: 20 });
    if (claimError) return jsonResponse({ error: '분석 사용량을 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 503);
    if (!claimed) return jsonResponse({ error: '오늘의 화이트보드 분석 한도에 도달했습니다. 내일 다시 시도해 주십시오.' }, 429);

    const aliases = readWhiteboardStaffAliases(Deno.env.get('WHITEBOARD_STAFF_ALIASES_B64'));
    const knownAliases = new Set(aliases.keys());
    // Use the already approved caller. Never put staff names or IDs in the model request.
    const rosterRequest: Promise<unknown> = aliases.size ? (async () => {
      try {
        const { data, error } = await caller.rpc('list_team_members').abortSignal(AbortSignal.any([request.signal, AbortSignal.timeout(2_000)]));
        return error ? [] : data;
      } catch {
        return [];
      }
    })() : Promise.resolve([]);

    const referenceDate = validDate(currentDate) ?? new Date().toISOString().slice(0, 10);
    const referenceMonth = typeof targetMonth === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/u.test(targetMonth) ? targetMonth : referenceDate.slice(0, 7);
    const prompt = buildPhotoPrompt(referenceDate, referenceMonth);
    const model = Deno.env.get('GEMINI_MODEL') || 'gemini-2.5-flash';
    const startedAt = performance.now();
    const modelDeadline = startedAt + PHOTO_MODEL_BUDGET_MS;
    const initialDeadline = photoPhaseDeadline(modelDeadline, 'initial', startedAt) ?? modelDeadline;
    const hintsController = new AbortController();
    const hintsSignal = AbortSignal.any([request.signal, hintsController.signal, AbortSignal.timeout(2_000)]);
    let storedCorrections: StoredCorrection[] = [];
    // Spelling hints are optional and only useful for the second read. A slow
    // DB request must never block the first image read or the response.
    void (async () => {
      try {
        const { data, error } = await supabaseAdmin
          .from('whiteboard_corrections')
          .select('ai_title, corrected_title, ai_schedule_type, corrected_schedule_type')
          .order('occurrence_count', { ascending: false })
          .order('updated_at', { ascending: false })
          .limit(60)
          .abortSignal(hintsSignal);
        if (hintsSignal.aborted) return;
        if (error) console.warn('Correction memory is unavailable');
        else storedCorrections = (data ?? []) as StoredCorrection[];
      } catch {
        if (!hintsSignal.aborted) console.warn('Correction memory is unavailable');
      }
    })();
    const initialAnalysis = await readPhoto(geminiApiKey, model, imageBase64, mimeType, prompt, initialDeadline, request.signal, 'initial', undefined, knownAliases)
      .finally(() => { hintsController.abort(); });
    let analysis = initialAnalysis;
    let verified = false;
    let reviewedSchedules: typeof initialAnalysis.schedules | undefined;
    const spellingHints = relevantSpellingHints(initialAnalysis, storedCorrections);
    const reviewDeadline = photoPhaseDeadline(modelDeadline, 'review', performance.now());
    try {
      if (reviewDeadline === null) throw new DOMException('Insufficient time for photo review', 'TimeoutError');
      const reviewed = await readPhoto(
        geminiApiKey, Deno.env.get('GEMINI_REVIEW_MODEL') || model, imageBase64, mimeType,
        buildPhotoReviewPrompt(referenceDate, referenceMonth, initialAnalysis, spellingHints),
        reviewDeadline, request.signal, 'review', reviewDetail, knownAliases,
      );
      analysis = reconcilePhotoAnalyses(initialAnalysis, reviewed, spellingHints);
      reviewedSchedules = reviewed.schedules;
      verified = true;
    } catch (reviewError) {
      console.warn('Photo verification did not complete:', reviewError instanceof Error ? reviewError.name : 'unknown');
      analysis.analysis_warnings.push('두 번째 검토를 완료하지 못해 처음 읽은 일정을 표시합니다. 날짜 칸 아래의 작은 휴가 메모를 사진과 대조해 주세요.');
    }
    // Reconciliation only reduces rows on positive line-continuation evidence.
    // Its adjusted visible count handles real gaps without reporting joins as missing entries.
    analysis = withSpellingReviewSuggestions(analysis, spellingHints);
    return jsonResponse({
      schedules: attachWhiteboardStaffAliases(analysis.schedules, aliases, await rosterRequest, initialAnalysis.schedules, reviewedSchedules),
      visible_months: [...new Set(analysis.visible_months.map((item) => item.month))],
      visible_schedule_count: analysis.visible_schedule_count,
      analysis_warnings: [...new Set(analysis.analysis_warnings)],
      verified,
    });
  } catch (error) {
    if (error instanceof PhotoBodyError) return jsonResponse({ error: error.status === 413
      ? '이미지가 너무 큽니다. 12MB 이하의 사진을 사용해 주십시오.'
      : '사진 분석 요청을 읽지 못했습니다. 사진을 다시 선택해 주세요.' }, error.status);
    console.error('Whiteboard analysis failed:', error instanceof Error ? error.name : 'unknown');
    if (error instanceof AnalysisError) return jsonResponse({ error: error.message }, error.status);
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return jsonResponse({ error: '사진 분석 시간이 초과되었습니다. 사진을 나누어 다시 분석해 주십시오.' }, 504);
    return jsonResponse({ error: '사진 분석 중 오류가 발생했습니다. 다시 시도해 주십시오.' }, 500);
  }
});
