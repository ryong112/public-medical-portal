-- Run after the team, important schedule and private document migrations.
-- Old clients can continue to read and write their existing columns.
begin;
set local lock_timeout = '5s';

alter table public.schedules
  add column if not exists materials_due_date date,
  add column if not exists materials_due_time text,
  add column if not exists materials_done boolean not null default false,
  add column if not exists handoff_member_id uuid references public.team_members(id) on delete restrict,
  add column if not exists handoff_items jsonb not null default '[]'::jsonb,
  add column if not exists brief_revision integer not null default 1,
  add column if not exists last_changes jsonb not null default '[]'::jsonb;

-- Record just the latest human-readable change. Checklist progress never resets read receipts.
create or replace function public.prepare_schedule_work()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  changes jsonb;
  fresh_ids uuid[];
  previous_attendees uuid[] := '{}';
begin
  if tg_op = 'UPDATE' then
    previous_attendees := array_remove(coalesce(old.attendee_member_ids, '{}'), null);
    if new.date is distinct from old.date and old.materials_due_date is not null
      and new.materials_due_date = old.materials_due_date then
      new.materials_due_date := old.materials_due_date + (new.date - old.date);
    end if;
  end if;
  fresh_ids := array(select id from unnest(new.attendee_member_ids) as input(id)
                     where id is not null and not (id = any(previous_attendees)));
  if new.owner_member_id is not null and (tg_op = 'INSERT' or new.owner_member_id is distinct from old.owner_member_id) then
    fresh_ids := array_append(fresh_ids, new.owner_member_id);
  end if;
  if new.handoff_member_id is not null and (tg_op = 'INSERT' or new.handoff_member_id is distinct from old.handoff_member_id) then
    fresh_ids := array_append(fresh_ids, new.handoff_member_id);
  end if;
  -- Existing references and general reading permissions survive administrator renames.
  if exists (select 1 from public.team_members m where m.id = any(fresh_ids)
      and regexp_replace(translate(normalize(m.display_name, NFKC), U&'\200B\200C\200D\FEFF', ''), '[[:space:][:punct:]·〈〉「」【】]+', '', 'g') ~ '과장(님)?(직책)?$') then
    raise exception '담당자·참석자·대행자 목록이 바뀌었습니다. 팀원을 다시 선택해 주세요.';
  end if;
  if new.materials_due_date is null then
    new.materials_due_time := null;
    new.materials_done := false;
  elsif new.materials_due_date > new.date or new.materials_due_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    or (new.materials_due_date = new.date and new.materials_due_time > nullif(left(new.start_time::text, 5), '')) then
    raise exception '자료 제출 마감이 올바르지 않습니다. 일정 시작 이전으로 지정해 주세요.';
  end if;
  if jsonb_typeof(new.handoff_items) <> 'array' or jsonb_array_length(new.handoff_items) > 20
    or (new.handoff_member_id is null) <> (jsonb_array_length(new.handoff_items) = 0)
    or exists (select 1 from jsonb_array_elements(new.handoff_items) as lines(line)
      where jsonb_typeof(line->'text') is distinct from 'string' or length(btrim(line->>'text')) not between 1 and 300
        or jsonb_typeof(line->'done') is distinct from 'boolean' or line - 'text' - 'done' <> '{}'::jsonb) then
    raise exception '대행 업무와 대행자를 함께 확인해 주세요.';
  end if;
  if new.handoff_member_id is not null and (
    new.handoff_member_id = new.owner_member_id or new.handoff_member_id = any(new.attendee_member_ids)
    or (new.handoff_member_id is distinct from old.handoff_member_id and not public.team_member_is_active(new.handoff_member_id))
  ) then raise exception '휴가자와 다른 활동 중인 팀원을 선택해 주세요.'; end if;

  if tg_op = 'INSERT' then
    new.brief_revision := 1;
    new.last_changes := '[]'::jsonb;
    return new;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('label', field, 'before', coalesce(nullif(a,''),'미정'),
    'after', coalesce(nullif(b,''),'미정')) order by pos), '[]'::jsonb) into changes
  from (values
    (1,'날짜', concat_ws(' ~ ', old.date, old.end_date), concat_ws(' ~ ', new.date, new.end_date)),
    (2,'시간', nullif(concat_ws(' ~ ', nullif(left(old.start_time::text,5),''),
        case when old.end_time is not null then left(old.end_time::text,5) || case when old.start_time is null then '까지' else '' end end),''),
      nullif(concat_ws(' ~ ', nullif(left(new.start_time::text,5),''),
        case when new.end_time is not null then left(new.end_time::text,5) || case when new.start_time is null then '까지' else '' end end),'')),
    (3,'장소', nullif(btrim(old.location),''), nullif(btrim(new.location),'')),
    (4,'제목', old.title, new.title),
    (5,'제출 마감', concat_ws(' ', old.materials_due_date, old.materials_due_time), concat_ws(' ', new.materials_due_date, new.materials_due_time)),
    (6,'상태', case when old.recurrence_status='cancelled' then '취소' else '예정' end,
      case when new.recurrence_status='cancelled' then '취소' else '예정' end)
  ) as fields(pos,field,a,b) where a is distinct from b;
  new.last_changes := case when changes <> '[]'::jsonb then changes else old.last_changes end;
  new.brief_revision := old.brief_revision + case when changes <> '[]'::jsonb
    or old.is_notice is distinct from new.is_notice or old.linked_file_ids is distinct from new.linked_file_ids then 1 else 0 end;
  return new;
end;
$$;
-- Deadline moves are prepared before the existing publication guard.
drop trigger if exists apply_schedule_work on public.schedules;
create trigger apply_schedule_work before insert or update on public.schedules
  for each row execute function public.prepare_schedule_work();

create or replace function public.schedule_team_notification_fingerprint(p_row jsonb)
returns text language sql immutable set search_path = '' as $$
  select md5(jsonb_build_array(p_row->'title', p_row->'date', p_row->'end_date',
    p_row->'start_time', p_row->'end_time', p_row->'location', p_row->'recurrence_status',
    p_row->'materials_due_date', p_row->'materials_due_time')::text);
$$;
create or replace function public.important_schedule_has_change(old_row jsonb, new_row jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_build_array(old_row->'date', old_row->'end_date', old_row->'start_time', old_row->'end_time',
    nullif(btrim(old_row->>'location'), ''), old_row->'recurrence_status', old_row->'materials_due_date', old_row->'materials_due_time') is distinct from
    jsonb_build_array(new_row->'date', new_row->'end_date', new_row->'start_time', new_row->'end_time',
    nullif(btrim(new_row->>'location'), ''), new_row->'recurrence_status', new_row->'materials_due_date', new_row->'materials_due_time');
$$;

-- The inbox keeps its own comparison even if another edit happens before opening.
create or replace function public.describe_schedule_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare summary text;
begin
  if new.kind in ('important_schedule', 'schedule_attendee') and new.title like '%일정이 변경%' then
    select string_agg((change->>'label') || ' ' || (change->>'before') || ' → ' || (change->>'after'), ' · ' order by pos)
      into summary from public.schedules s, jsonb_array_elements(s.last_changes) with ordinality as diff(change,pos)
      where s.id = new.source_id::bigint;
    -- UPSERT can run both the INSERT and UPDATE triggers for the same message.
    if summary is not null and right(new.body, length(left(summary, 740))) is distinct from left(summary, 740) then
      new.body := left(new.body, 260) || E'\n' || left(summary, 740);
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists describe_schedule_notification on public.team_notifications;
create trigger describe_schedule_notification before insert or update of body on public.team_notifications
  for each row execute function public.describe_schedule_notification();

alter table public.team_notifications drop constraint if exists team_notifications_kind_check;
alter table public.team_notifications add constraint team_notifications_kind_check
  check (kind in ('schedule_attendee', 'chat_mention', 'important_schedule', 'schedule_handoff'));

create or replace function public.notify_schedule_handoff()
returns trigger language plpgsql security definer set search_path = '' as $$
declare actor uuid; fingerprint text; items jsonb;
begin
  if tg_op <> 'INSERT' and old.handoff_member_id is not null and (tg_op = 'DELETE'
     or old.handoff_member_id is distinct from new.handoff_member_id or new.recurrence_status = 'cancelled') then
    delete from public.team_notifications where kind = 'schedule_handoff' and source_id = old.id::text;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.handoff_member_id is null or new.recurrence_status = 'cancelled' or auth.uid() is null
     or not public.is_approved_human_device() then return new; end if;
  actor := public.current_team_member_id();
  select jsonb_agg(line->>'text' order by pos) into items from jsonb_array_elements(new.handoff_items) with ordinality as task(line,pos);
  fingerprint := md5(jsonb_build_array(new.date, new.end_date, new.title, items, new.linked_file_ids)::text);
  insert into public.team_notifications as existing(recipient_member_id, actor_member_id, actor_display_name,
    kind, source_id, source_fingerprint, title, body)
  select new.handoff_member_id, actor, m.display_name, 'schedule_handoff', new.id::text, fingerprint,
    '대행 업무를 확인해 주세요', left(concat_ws(' · ', new.title, concat_ws(' ~ ', new.date, new.end_date),
      jsonb_array_length(items)::text || '건', items->>0), 500)
  from public.team_members m where m.id=actor and actor <> new.handoff_member_id and public.team_member_is_active(new.handoff_member_id)
  on conflict(kind, source_id, recipient_member_id) do update
    set actor_member_id = excluded.actor_member_id, actor_display_name = excluded.actor_display_name,
      source_fingerprint = excluded.source_fingerprint, body = excluded.body, updated_at = now(), read_at = null
    where existing.source_fingerprint is distinct from excluded.source_fingerprint;
  return new;
end;
$$;
drop trigger if exists notify_schedule_handoff on public.schedules;
create trigger notify_schedule_handoff after insert or update or delete on public.schedules
  for each row execute function public.notify_schedule_handoff();

create table if not exists public.schedule_notice_reads (
  schedule_id bigint not null references public.schedules(id) on delete cascade,
  principal_id uuid not null,
  revision integer not null,
  primary key(schedule_id, principal_id)
);
alter table public.schedule_notice_reads enable row level security;
revoke all on public.schedule_notice_reads from public, anon, authenticated;

-- Called only for an explicitly opened detail, never from the carousel, list, or kiosk.
-- Protect against a stale browser confirming a newer revision. Never expose a named list.
create or replace function public.read_schedule_brief(p_schedule_id bigint, p_revision integer, p_publication integer default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare viewer uuid; entry public.schedules%rowtype; pub public.important_schedule_publications%rowtype;
  total integer; seen integer;
begin
  viewer := public.important_schedule_viewer();
  select * into entry from public.schedules where id=p_schedule_id for share;
  if not found or entry.recurrence_status='cancelled' or p_revision is distinct from entry.brief_revision then
    return jsonb_build_object('stale',true);
  end if;
  if p_publication is not null then
    select * into pub from public.important_schedule_publications
      where schedule_id=p_schedule_id and status<>'cancelled' and withdrawn_at is null for share;
    if not found or pub.revision is distinct from p_publication then return jsonb_build_object('stale',true); end if;
    perform public.mark_important_schedule_read(p_schedule_id, p_publication);
  elsif entry.is_notice is not true then return '{}'::jsonb;
  end if;
  if entry.is_notice then
    insert into public.schedule_notice_reads as r(schedule_id, principal_id, revision) values(p_schedule_id,viewer,p_revision)
      on conflict(schedule_id, principal_id) do update set revision=excluded.revision where r.revision<excluded.revision;
  end if;
  if not (public.is_device_admin() or viewer is not distinct from entry.owner_member_id
    or viewer is not distinct from pub.publisher_member_id) then return '{}'::jsonb; end if;
  select count(*)::integer, count(*) filter(where reads.principal_id is not null)::integer into total, seen
    from public.team_members m left join (
      select principal_id from public.important_schedule_reads
        where p_publication is not null and schedule_id=p_schedule_id and revision=p_publication
      union all
      select principal_id from public.schedule_notice_reads
        where p_publication is null and schedule_id=p_schedule_id and revision=p_revision
    ) as reads on reads.principal_id=m.id where public.team_member_is_active(m.id);
  return jsonb_build_object('seen',seen,'total',total);
end;
$$;
revoke all on function public.read_schedule_brief(bigint, integer, integer) from public, anon, authenticated;
grant execute on function public.read_schedule_brief(bigint, integer, integer) to authenticated;

-- A replacement gets its own immutable object path. The public file ID, category
-- and meeting references don't move. Previously uploaded files start unlabelled.
alter table public.files
  add column if not exists document_state text check (document_state in ('draft','review','final')),
  add column if not exists version_no integer not null default 1;
create table if not exists public.document_versions (
  file_id bigint not null references public.files(id) on delete cascade,
  version_no integer not null,
  name text,
  url text not null,
  size bigint,
  document_state text,
  replaced_at timestamptz not null default now(),
  primary key(file_id, version_no)
);
alter table public.document_versions enable row level security;
revoke all on public.document_versions from public, anon, authenticated;
grant select on public.document_versions to authenticated;
drop policy if exists human_file_history on public.document_versions;
create policy human_file_history on public.document_versions for select to authenticated
  using ((select public.is_approved_human_device()) and exists (select 1 from public.files f where f.id = file_id));
create or replace function public.snapshot_document_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' then new.version_no := 1; return new; end if;
  new.version_no := old.version_no;
  if old.url is distinct from new.url and nullif(old.url, '') is not null then
    insert into public.document_versions(file_id,version_no,name,url,size,document_state)
      values(old.id,old.version_no,old.name,old.url,old.size,old.document_state);
    new.version_no := old.version_no+1;
  end if;
  return new;
end;
$$;
drop trigger if exists snapshot_document_version on public.files;
create trigger snapshot_document_version before insert or update on public.files
  for each row execute function public.snapshot_document_version();

revoke all on function public.prepare_schedule_work(), public.notify_schedule_handoff(),
  public.describe_schedule_notification(), public.snapshot_document_version() from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
