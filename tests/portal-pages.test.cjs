/* eslint-disable @typescript-eslint/no-require-imports -- Load the TypeScript helper without a browser. */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const { createClient } = require('@supabase/supabase-js');

const code = readFileSync(path.join(__dirname, '../lib/portal-pages.ts'), 'utf8');
const output = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const helpers = {};
new Function('exports', output)(helpers);
const { readPortalPages } = helpers;
const rows = Array.from({ length: 1051 }, (_, id) => ({ id, title: '같은 이름' }));

test('keeps every row in server order and uses inclusive ranges beyond 1,000 rows', async () => {
  const calls = [];
  const result = await readPortalPages(async (from, to) => {
    calls.push([from, to]);
    return { data: rows.slice(from, to + 1), count: rows.length, error: null };
  });
  assert.deepEqual(calls, [[0, 499], [500, 999], [1000, 1499]]);
  assert.deepEqual(result, rows);
});

test('Supabase uses exact Content-Range totals and stable ordering across capped pages', async () => {
  const calls = [];
  const client = createClient('https://example.invalid', 'local-test', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, options) => {
        const params = new URL(input).searchParams;
        assert.equal(params.get('order'), 'start_time.asc,id.asc');
        assert.match(new Headers(options.headers).get('prefer'), /count=exact/);
        const from = Number(params.get('offset'));
        calls.push(from);
        const data = rows.slice(from, from + Math.min(300, Number(params.get('limit'))));
        return Response.json(data, {
          status: 206,
          headers: { 'Content-Range': `${from}-${from + data.length - 1}/${rows.length}` },
        });
      },
    },
  });
  const result = await readPortalPages((from, to) => client.from('schedules')
    .select('*', { count: 'exact' }).order('start_time').order('id').range(from, to));
  assert.deepEqual(calls, [0, 300, 600, 900]);
  assert.deepEqual(result, rows);
});

test('an exact count handles smaller server caps and avoids an extra out-of-range request', async () => {
  const calls = [];
  const result = await readPortalPages(async (from) => {
    calls.push(from);
    return { data: rows.slice(from, from + 250), count: 1000, error: null };
  });
  assert.deepEqual(calls, [0, 250, 500, 750]);
  assert.deepEqual(result, rows.slice(0, 1000));
  assert.deepEqual(await readPortalPages(async () => ({ data: [], count: 0, error: null })), []);
});

test('without count headers a short or empty final page ends the read', async () => {
  for (const size of [0, 5, 500, 501, 1000]) {
    const sample = rows.slice(0, size);
    let reads = 0;
    const result = await readPortalPages(async (from, to) => {
      reads++;
      return { data: sample.slice(from, to + 1), error: null, count: null };
    });
    assert.deepEqual(result, sample);
    assert.equal(reads, Math.floor(size / 500) + 1);
  }
});

test('a failed or incomplete later page never returns the partial first page', async () => {
  const failure = new Error('offline');
  const first = { data: rows.slice(0, 500), count: 501, error: null };
  await assert.rejects(readPortalPages(async (from) => from ? { data: null, error: failure } : first), failure);
  for (const next of [
    { data: null, count: 501 },
    { data: [], count: 501 },
    { data: [], count: null },
    { data: rows.slice(500, 502), count: 502 },
    { data: rows.slice(500, 502), count: 501 },
  ]) {
    await assert.rejects(readPortalPages(async (from) => from ? next : first));
  }
});

test('rejects ignored ranges, duplicate identities and malformed pages', async () => {
  let reads = 0;
  await assert.rejects(readPortalPages(async () => {
    reads++;
    return { data: rows.slice(0, 500), error: null };
  }));
  assert.equal(reads, 2);
  for (const data of [[{ id: '8' }, { id: 8 }], [null], [{}], rows.slice(0, 501)]) {
    await assert.rejects(readPortalPages(async () => ({ data, error: null })));
  }
});
