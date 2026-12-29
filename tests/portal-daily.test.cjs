/* eslint-disable @typescript-eslint/no-require-imports -- TypeScript helpers with Node's built-in test runner. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

const modules = new Map();
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const filename = path.join(__dirname, '..', file + (file.startsWith('app/') ? '.tsx' : '.ts'));
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  modules.set(file, exports);
  vm.runInNewContext(outputText, { exports, Date, Intl, require: name => load(name.replace(/^@\//, '').replace(/^\.\//, 'lib/')) });
  return exports;
}
const { participantConflicts, linkedTasks, dailyTimeline, linkedDocuments } = load('lib/schedule-assist');
const { canChooseForSchedule, isDepartmentHead, filterScheduleSuggestions } = load('lib/schedule-roster');
const { workDraft, workError, workValues, offsetDate } = load('lib/work-fields');
const { parseQuickSchedule } = load('app/components/quick-schedule-input');
const { portalQuery, normalizeTerm, searchDate } = load('lib/portal-search');
const today = '2026-12-29';
const now = new Date(2026, 11, 29, 10, 30);
const members = [
  { id: 'A', display_name: '가나', handle: 'first' },
  { id: 'B', display_name: '가나', handle: 'second' },
  { id: 'C', display_name: '김이름 과장님', handle: 'observer' },
  { id: 'D', display_name: '한유진', handle: '과장' },
];
const meeting = { id: 1, title: '주간회의', date: today, owner_member_id: 'B', start_time: '10:00', end_time: '11:00' };

test('assignment is based on the renamed display name only', () => {
  for (const display_name of ['과장', '과장님', '김이름과장님', '김이름(과장)', '김이름（ 과장님 ）', '김이름 과장님(직책)', '김이름\u200b 과 장 님']) {
    assert.equal(isDepartmentHead(display_name), true, display_name);
  }
  for (const member of [members[3], { display_name: '과장보' }, { display_name: '이팀장' }, { display_name: '과장실 직원' }]) {
    assert.equal(canChooseForSchedule(member), true);
  }
  assert.equal(canChooseForSchedule({display_name: '가나',active: false}), false);
  const list = filterScheduleSuggestions(['김이름', '이전 이름', '다른 이름', '가나', '김이름 과장님'], members,
    [{ owner_member_id: 'C', owner_name: '이전 이름', attendee_member_ids: ['C'], attendee_names: ['다른 이름'] }]);
  assert.equal(list.join(), '가나');
});

test('one line supports Korean date/time, no invented times, and year boundaries', () => {
  const parse = line => parseQuickSchedule(line, today, now);
  const item = parse('내일 1630 팀회의').schedule;
  assert.equal(item.date, '2026-12-30');
  assert.equal(item.start_time, '16:30');
  assert.equal(item.end_time, null);
  assert.equal(item.title, '팀회의');
  assert.equal(item.schedule_type, 'meeting');
  assert.equal(parse('오늘 오전 12시 외출').schedule.start_time, '00:00');
  assert.equal(parse('다음 주 월요일 오후 2시~3시 간담회').schedule.date, '2027-01-04');
  assert.equal(parse('다음 주 월요일 오후 2시~3시 간담회').schedule.end_time, '15:00');
  assert.equal(parse('2027-01-02 930~1030 출장 방문').schedule.end_time, '10:30');
  assert.equal(parse('2026 사업보고').schedule.start_time, null);
  assert.equal(parse('보고서 1630').schedule.start_time, null);
  assert.equal(parse('오후반차 이팀원').part, 'pm');
  assert.ok(parse('내일 2461 방문').warnings.length);
  assert.ok(parse('2/29 업무').warnings.length);
  assert.ok(parse('1500~1430 업무').warnings.length);
});

test('overlap checks are ID scoped, respect boundaries, multi-day leave, unknown times and changes', () => {
  const detect = (cand, rest, skip) => participantConflicts([cand], rest, members, skip);
  const row = { ...meeting, owner_member_id: 'A', attendee_member_ids: ['B'] };
  assert.equal(detect(row,[meeting])[0].names, '가나 @second');
  assert.equal(detect(row,[meeting],new Set(['1'])).length, 0);
  assert.equal(detect(row,[{ ...meeting, recurrence_status: 'cancelled' }]).length, 0);
  assert.equal(detect({ ...row, attendee_member_ids: [] },[meeting]).length, 0);
  assert.equal(detect(row,[{ ...meeting, start_time: '11:00', end_time:'13:00' }]).length, 0);
  assert.equal(detect(row,[{ ...meeting, start_time: null, end_time:null }]).length, 0);
  const leave = { ...meeting, title:'오전반차) 가나', schedule_type:'leave', date:'2026-12-27', end_date:today, start_time: null, end_time: null };
  assert.equal(detect(row,[leave]).length, 1);
  assert.equal(detect(row,[{ ...leave, title:'오후반차) 가나' }]).length, 0);
  assert.equal(detect(row,[{ ...meeting, start_time:'10:30', end_time:null }]).length, 1);
});

test('dashboard chooses the next page, keeps unknown end time open and puts final documents first', () => {
  const items = [meeting, { ...meeting, id: 2, end_time: '10:30' }, { ...meeting, id: 3, start_time: '11:15', end_time:'12:00' },
    { ...meeting, id: 4, end_time: null }];
  const { statuses, focus } = dailyTimeline(items, now);
  assert.equal(statuses.get(1).state, 'current');
  assert.equal(statuses.get(2).state, 'past');
  assert.equal(statuses.get(3).text, '45분 후 시작');
  assert.equal(statuses.has(4), false);
  assert.equal(focus, 2);
  const files = [{id:1},{id:2,document_state:'final'},{id:3},{id:4,document_state:'review'}];
  assert.equal(linkedDocuments([4,2,1,5],files).map(file=>file.id).join(','),'2,4,1');
  assert.equal(files[0].id,1);
});

test('derived deadline and delegation tasks never duplicate the shared source or leak into other personal lists', () => {
  const due = { ...meeting, materials_due_date: '2026-12-28', materials_due_time:'16:30' };
  const absence = { ...meeting, id:2, end_date:'2026-12-31', handoff_member_id:'A', handoff_items:[{text:'대행',done:false}] };
  const mine = linkedTasks([due,absence],today,'A',true);
  assert.equal(mine.length,1);
  assert.equal(mine[0].source_id,2);
  assert.equal(mine[0].date,'2026-12-31');
  assert.equal(linkedTasks([due,absence],today,'B').length,1);
  assert.equal(linkedTasks([due,absence],today,'A').length,2);
  assert.equal(linkedTasks([{...due,materials_done:true}],today,'A').length,0);
  assert.equal(linkedTasks([{...due,materials_due_date:'2027-01-06'}],today).length,0);
  assert.equal(offsetDate('2026-12-27',today,'2027-01-05'),'2027-01-03');
  assert.ok(workError({...workDraft(),due:today,time:'15:00'},false,today,'14:00'));
  assert.ok(workError({...workDraft(),delegate:'A',notes:'건의서'},true,today,null,'B',['A']));
});

test('edits preserve completed work without resubmitting an unmodified checklist', () => {
  const old = {handoff_member_id:'A',handoff_items:[{text:'기존',done:true},{text:'추가',done:false}]};
  const draft=workDraft(old);
  assert.equal(Object.keys(workValues(draft,true,old)).length,0);
  const moved = workValues({...draft,notes:'추가\n기존\n기존'},true,old);
  assert.equal(moved.handoff_items.map(line=>line.done).join(),'false,true,false');
  assert.equal(workValues({...draft,delegate:'B'},true,old).handoff_items[0].done,false);
  assert.equal(workValues(draft,false,old).handoff_member_id,null);
});

test('combined terms, date spans, KST midnight, names and literal searches', () => {
  const query = term => portalQuery(term,now);
  const prev = query('지난달 출장');
  assert.equal(prev.scope('일정','', '2026-10-27','2026-11-01'),true);
  assert.equal(prev.scope('일정','',today),false);
  assert.equal(prev.matches('출장방문'),true);
  const docs = query('김팀원 담당 문서');
  assert.equal(docs.scope('문서','김팀원',''),true);
  assert.equal(docs.scope('일정','김팀원',today),false);
  assert.equal(docs.scope('문서','이팀원',today),false);
  assert.equal(query('12월 확대간부회의').scope('문서','','2026-11-01',undefined,'2026년_12월_자료.ppt'),true);
  assert.equal(query('2월').scope('일정','','2026-12-02'),false);
  assert.equal(query('이번 주').scope('일정','','2027-01-03'),true);
  assert.equal(query('지난달').scope('일정','','2026-11-30'),true);
  assert.equal(query('올해 사업계획서').matches(normalizeTerm('사업_계획서.PDF')),true);
  assert.equal(query('"다음 달 계획"').matches('다음달계획'),true);
  assert.equal(query('"다음 달 계획"').matches('계획'),false);
  assert.equal(searchDate('2026-11-30T15:01:00Z'),'2026-12-01');
});
