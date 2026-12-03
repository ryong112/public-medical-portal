/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the Deno helper using Node's installed test runner and TypeScript compiler. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const filename = path.join(__dirname, '..', 'supabase', 'functions', 'analyze-whiteboard', 'request.ts');
const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const helpers = {};
vm.runInNewContext(compiled, { exports: helpers, Set, Promise, setTimeout, fetch });
const { fetchWithPhotoRetry, getPhotoReviewDetail, PHOTO_MODEL_BUDGET_MS, photoPhaseDeadline } = helpers;
const url = 'https://example.invalid/photo-analysis';

test('a transient 503 retries once, cancels the discarded body, then returns the successful response', async () => {
  let calls = 0;
  let cancellations = 0;
  const pauses = [];
  const controller = new AbortController();
  const init = { method: 'POST', body: 'image-request', signal: controller.signal };
  const success = new Response('{"schedules":[]}', { status: 200 });
  const response = await fetchWithPhotoRetry(url, init, async (input, options) => {
    assert.equal(input, url);
    assert.equal(options, init);
    assert.equal(options.signal, controller.signal);
    calls += 1;
    return calls === 1
      ? new Response(new ReadableStream({ cancel() { cancellations += 1; } }), { status: 503 })
      : success;
  }, async (milliseconds) => { pauses.push(milliseconds); });
  assert.equal(response, success);
  assert.equal(calls, 2);
  assert.equal(cancellations, 1);
  assert.deepEqual(pauses, [500]);
});

test('only the specified transient HTTP statuses are retried', async () => {
  for (const status of [408, 500, 502, 503, 504]) {
    let calls = 0;
    const response = await fetchWithPhotoRetry(url, {}, async () => {
      calls += 1;
      return new Response(null, { status: calls === 1 ? status : 200 });
    }, async () => undefined);
    assert.equal(calls, 2, String(status));
    assert.equal(response.status, 200);
  }
});

test('authorization, validation, and quota responses are returned without retries or delays', async () => {
  for (const status of [400, 401, 403, 404, 422, 429]) {
    let calls = 0;
    const original = new Response('request rejected', { status });
    const response = await fetchWithPhotoRetry(url, {}, async () => {
      calls += 1;
      return original;
    }, async () => { assert.fail('Non-transient errors must not pause'); });
    assert.equal(response, original);
    assert.equal(calls, 1);
    assert.equal(await response.text(), 'request rejected');
  }
});

test('persistent transient failures stop after three attempts and preserve the final response', async () => {
  let calls = 0;
  const pauses = [];
  const response = await fetchWithPhotoRetry(url, {}, async () => {
    calls += 1;
    return new Response('failure-' + calls, { status: 503 });
  }, async (milliseconds) => { pauses.push(milliseconds); });
  assert.equal(calls, 3);
  assert.deepEqual(pauses, [500, 1000]);
  assert.equal(await response.text(), 'failure-3');
});

test('an already aborted request never reaches fetch or pause', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetchWithPhotoRetry(url, { signal: controller.signal }, async () => {
    assert.fail('Aborted requests must not fetch');
  }, async () => { assert.fail('Aborted requests must not pause'); }), { name: 'AbortError' });
});

test('aborting after a transient response prevents the retry and its delay', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(fetchWithPhotoRetry(url, { signal: controller.signal }, async () => {
    calls += 1;
    controller.abort();
    return new Response(null, { status: 503 });
  }, async () => { assert.fail('Aborted request must not pause'); }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('aborting during the delay preserves the shared deadline and prevents another fetch', async () => {
  const controller = new AbortController();
  let calls = 0;
  const pauses = [];
  await assert.rejects(fetchWithPhotoRetry(url, { signal: controller.signal }, async () => {
    calls += 1;
    return new Response(null, { status: 503 });
  }, async (milliseconds) => {
    pauses.push(milliseconds);
    controller.abort();
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.deepEqual(pauses, [500]);
});

test('network exceptions propagate without an unbounded transport retry', async () => {
  const failure = new TypeError('network unavailable');
  let calls = 0;
  await assert.rejects(fetchWithPhotoRetry(url, {}, async () => {
    calls += 1;
    throw failure;
  }, async () => { assert.fail('Network exceptions must propagate'); }), (error) => error === failure);
  assert.equal(calls, 1);
});

test('initial and review stages both fit one budget, with no late review', () => {
  const start = 100;
  const deadline = start + PHOTO_MODEL_BUDGET_MS;
  assert.equal(photoPhaseDeadline(deadline, 'initial', start), start + 55_000);
  assert.equal(photoPhaseDeadline(deadline, 'review', start + 1_000), start + 28_000);
  assert.equal(photoPhaseDeadline(deadline, 'review', deadline - 9_000), deadline);
  assert.equal(photoPhaseDeadline(deadline, 'review', deadline - 8_999), null);
  assert.equal(photoPhaseDeadline(deadline, 'initial', deadline), null);
});

test('review JPEG is optional and bounded independently and together with original', () => {
  assert.equal(getPhotoReviewDetail(undefined, 8, 100), undefined);
  assert.equal(getPhotoReviewDetail('YQ==', 8, 100), undefined);
  assert.equal(getPhotoReviewDetail('/9j/!', 8, 100), undefined);
  assert.equal(getPhotoReviewDetail('/9j/2Q==', 8, 15), undefined);
  assert.equal(getPhotoReviewDetail('/9j/2Q==', 8, 16), '/9j/2Q==');
  const largeJpeg = Buffer.alloc(1024 * 1024 + 1);
  largeJpeg.set([0xff, 0xd8, 0xff]);
  assert.equal(getPhotoReviewDetail(largeJpeg.subarray(0, -1).toString('base64'), 8, 16 * 1024 * 1024)?.length, 1_398_104);
  assert.equal(getPhotoReviewDetail(largeJpeg.toString('base64'), 8, 16 * 1024 * 1024), undefined);
});

test('review never retries and a first-pass retry is conditional on remaining time', async () => {
  for (const [policy, expectedCalls] of [
    [{ maxRetries: 0 }, 1],
    [{ maxRetries: 1 }, 2],
    [{ maxRetries: 1, canStartRetry: () => false }, 1],
  ]) {
    let calls = 0;
    let pauses = 0;
    await fetchWithPhotoRetry(url, {}, async () => {
      calls += 1;
      return new Response(null, { status: 503 });
    }, async () => { pauses += 1; }, policy);
    assert.equal(calls, expectedCalls);
    assert.equal(pauses, expectedCalls - 1);
  }
});

const moduleFrom = (name, context = {}) => {
  const mod = {};
  const output = ts.transpileModule(readFileSync(path.join(path.dirname(filename), name), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(output, { exports: mod, ...context });
  return mod;
};

const modelFixture = (schedules) => new Response(JSON.stringify({ candidates: [{
  finishReason: 'STOP',
  content: { parts: [{
    text: JSON.stringify({
      visible_months: [{ month: '2026-12', evidence: '12월' }],
      visible_schedule_count: schedules.length,
      schedules,
      analysis_warnings: [],
    }),
  }] },
}] }), { status: 200 });

const photoFixture = (days) => modelFixture(days.map((day) => ({
  title: '휴가', date: `2026-12-${day}`, end_date: null, start_time: null, end_time: null, absence_type: 'annual',
  ink_color: 'orange', color_confidence: 0.98, confidence: 0.94, is_urgent: false, source_text: '휴-슬',
  person_labels: ['슬'], warnings: [],
})));

const invokeFixture = async (responses, reviewDetailBase64, corrections, people = {}) => {
  const events = [];
  const modelBodies = [];
  const modules = Object.fromEntries(['title.ts', 'spelling.ts', 'wrapped-lines.ts'].map((name) => [`./${name}`, moduleFrom(name)]));
  const analysisModule = moduleFrom('analysis.ts', { require: (id) => {
    assert.ok(Object.hasOwn(modules, id));
    return modules[id];
  } });
  const peopleModule = moduleFrom('people.ts', { TextDecoder, atob, require: (id) => {
    assert.equal(id, './analysis.ts');
    return analysisModule;
  } });
  const accessModule = moduleFrom('access.ts', { TextDecoder });
  const env = new Map([['SUPABASE_URL', url], ['SUPABASE_ANON_KEY', 'public'], ['SUPABASE_SERVICE_ROLE_KEY', 'privileged'], ['GEMINI_API_KEY', 'synthetic']]);
  if (people.aliases) env.set('WHITEBOARD_STAFF_ALIASES_B64', Buffer.from(JSON.stringify(people.aliases)).toString('base64'));
  let handler;
  moduleFrom('index.ts', {
    console: { warn() {}, error() {} },
    Request, Response, DOMException, AbortController, AbortSignal, performance,
    Deno: { env, serve: (callback) => { handler = callback; } },
    require: (id) => {
      if (id === './analysis.ts') return analysisModule;
      if (id === './access.ts') return accessModule;
      if (id === './people.ts') return peopleModule;
      if (id === './request.ts') return {
        ...helpers,
        fetchWithPhotoRetry: (input, init, _fetcher, _pause, policy) => fetchWithPhotoRetry(input, init, async (_input, options) => {
          modelBodies.push(JSON.parse(options.body));
          events.push('model');
          const response = responses.shift();
          assert.ok(response, 'test must never make an extra image request');
          return response;
        }, async () => undefined, policy),
      };
      assert.ok(id.startsWith('npm:@supabase/supabase-js'));
      return { createClient(_url, key) {
        if (key !== 'privileged') return {
          auth: { getUser: async () => ({ data: { user: { id: 'synthetic' } } }) },
          rpc: (name) => name === 'list_team_members' ? {
            abortSignal: async () => { events.push('active-roster'); return { data: people.roster ?? [] }; },
          } : Promise.resolve({ data: true }),
        };
        const query = {
          select: () => query,
          order: () => query,
          limit: () => query,
          abortSignal(signal) {
            events.push('hints-started');
            if (corrections) return Promise.resolve({ data: corrections });
            return new Promise((_, reject) => signal.addEventListener('abort', () => {
              events.push('hints-aborted');
              reject(signal.reason);
            }, { once: true }));
          },
        };
        return { rpc: async () => ({ data: true }), from: () => query };
      } };
    },
  });
  const response = await handler(new Request(url, {
    method: 'POST', headers: { authorization: 'Bearer fixture.synthetic.signature' },
    body: JSON.stringify({ imageBase64: 'YQ==', mimeType: 'image/png', currentDate: '2026-12-01', targetMonth: '2026-12', reviewDetailBase64 }),
  }));
  return { status: response.status, body: await response.json(), modelBodies, events };
};

test('Edge handler reviews an optional zoom crop without blocking on correction lookup', async () => {
  const { status, body, modelBodies, events } = await invokeFixture([photoFixture([15, 17]), photoFixture([16, 18])], '/9j/2Q==');
  assert.equal(status, 200);
  assert.equal(body.verified, true);
  assert.deepEqual(body.schedules.map(({ date }) => date).sort(), ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
  assert.deepEqual(events, ['hints-started', 'model', 'hints-aborted', 'model']);
  assert.equal(modelBodies.length, 2);
  const media = (body) => body.contents[0].parts.filter((part) => part.inlineData).map((part) => part.inlineData);
  assert.deepEqual(media(modelBodies[0]), [{ mimeType: 'image/png', data: 'YQ==' }]);
  assert.deepEqual(media(modelBodies[1]), [{ mimeType: 'image/png', data: 'YQ==' }, { mimeType: 'image/jpeg', data: '/9j/2Q==' }]);
  assert.ok(modelBodies[1].contents[0].parts.some((part) => part.text?.includes('같은 화이트보드')));
});

test('Edge handler keeps first-pass schedules after failed review without resending photo', async () => {
  const { status, body, modelBodies } = await invokeFixture([photoFixture([15, 16, 17, 18]), new Response(null, { status: 503 })]);
  assert.equal(status, 200);
  assert.equal(body.verified, false);
  assert.equal(body.schedules.length, 4);
  assert.equal(modelBodies.length, 2);
  assert.ok(body.analysis_warnings.some((warning) => warning.includes('처음 읽은 일정')));
});

test('Edge handler sends a contextual hint only to the existing second read and returns an unconfirmed suggestion', async () => {
  const source = '방문재활-흥천 ③';
  const spelling = '방문재활-홍천 ③';
  const row = { title: source, source_text: source, date: '2026-12-18', ink_color: 'green', color_confidence: 0.96, confidence: 0.93, cell_line: 2 };
  const { status, body, events, modelBodies } = await invokeFixture([
    modelFixture([row]), modelFixture([{ ...row, spelling_review: 'unclear' }]),
  ], undefined, [{ ai_title: '방문재활-녹천', corrected_title: '방문재활-홍천' }]);
  assert.equal(status, 200);
  assert.deepEqual(events, ['hints-started', 'model', 'model']);
  assert.equal(modelBodies.length, 2);
  assert.ok(!modelBodies[0].contents[0].parts.some((part) => part.text?.includes(spelling)));
  assert.ok(modelBodies[1].contents[0].parts.some((part) => part.text?.includes(spelling)));
  assert.equal(body.schedules.length, 1);
  assert.equal(body.schedules[0].title, source);
  assert.equal(body.schedules[0].spelling_suggestion, spelling);
});

const syntheticRoster = [
  { id: '11111111-1111-4111-8111-111111111111', display_name: '박가람' },
  { id: '22222222-2222-4222-8222-222222222222', display_name: '김소리' },
];
const aliasFixture = { aliases: { 람: '박가람', 소: '김소리', 리: '김소리' }, roster: syntheticRoster };
const aliasRow = (source_text, date = '2026-12-18') => ({
  title: source_text, source_text, date, ink_color: 'red', color_confidence: 0.96, confidence: 0.94,
  warnings: [], person_labels: [], absence_type: 'annual',
});

test('approved OCR maps visible leave shorthand to a unique active team ID without sending the roster to the model', async () => {
  const fixture = [aliasRow('오전-람'), aliasRow('오후-소', '2026-12-21'), aliasRow('휴-리', '2026-12-22'), aliasRow('오후-보고서', '2026-12-23')];
  const { status, body, modelBodies, events } = await invokeFixture([modelFixture(fixture), modelFixture(fixture)], undefined, [], aliasFixture);
  assert.equal(status, 200);
  assert.equal(events.filter((event) => event === 'active-roster').length, 1);
  const [am, pm, full, work] = body.schedules;
  assert.deepEqual([am.annual_leave_part, am.schedule_type, am.absence_type, am.start_time, am.end_time, am.suggested_attendee_member_ids],
    ['am', 'leave', 'annual', '09:00', '12:00', [syntheticRoster[0].id]]);
  assert.deepEqual([pm.annual_leave_part, pm.start_time, pm.end_time, pm.suggested_attendee_member_ids],
    ['pm', '13:00', '18:00', [syntheticRoster[1].id]]);
  assert.deepEqual(full.suggested_attendee_member_ids, [syntheticRoster[1].id]);
  assert.equal(full.annual_leave_part, undefined);
  assert.notEqual(work.schedule_type, 'leave');
  assert.equal(work.suggested_attendee_member_ids, undefined);
  const requestText = JSON.stringify(modelBodies);
  for (const member of syntheticRoster) {
    assert.ok(!requestText.includes(member.display_name));
    assert.ok(!requestText.includes(member.id));
  }
});

test('alias matching requires two agreeing reads and never chooses between people with the same active name', async () => {
  const am = aliasRow('오전-람');
  const pm = aliasRow('오후-람');
  const disagreement = await invokeFixture([modelFixture([am]), modelFixture([pm])], undefined, [], aliasFixture);
  assert.equal(disagreement.status, 200);
  assert.ok(disagreement.body.schedules.every((item) => !item.suggested_attendee_member_ids && item.requires_confirmation));

  const duplicateRoster = [...syntheticRoster, { id: '33333333-3333-4333-8333-333333333333', display_name: syntheticRoster[0].display_name }];
  const ambiguous = await invokeFixture([modelFixture([am]), modelFixture([am])], undefined, [], { ...aliasFixture, roster: duplicateRoster });
  assert.equal(ambiguous.status, 200);
  assert.equal(ambiguous.body.schedules[0].suggested_attendee_member_ids, undefined);
  assert.equal(ambiguous.body.schedules[0].requires_confirmation, true);
});

test('휴 and 연 are the same annual leave in both reads, without merging different people or altering observed ink', async () => {
  const initial = [aliasRow('휴-람'), aliasRow('연-리')];
  const reviewed = [
    { ...aliasRow('연-람'), ink_color: 'orange' },
    { ...aliasRow('휴-리'), ink_color: 'red' },
  ];
  const { status, body } = await invokeFixture([modelFixture(initial), modelFixture(reviewed)], undefined, [], aliasFixture);
  assert.equal(status, 200);
  assert.deepEqual(body.schedules.map((item) => [
    item.source_text, item.title, item.schedule_type, item.absence_type, item.ink_color, item.annual_leave_part ?? null, item.suggested_attendee_member_ids,
  ]), [
    ['연-람', '휴가', 'leave', 'annual', 'orange', null, [syntheticRoster[0].id]],
    ['휴-리', '휴가', 'leave', 'annual', 'red', null, [syntheticRoster[1].id]],
  ]);
});
