-- A Windows helper is an upload-only client, never a second approved portal login.
begin;
set local lock_timeout = '5s';

-- Keep historical companion markers so these sessions don't become human logins.
revoke execute on function public.create_kiosk_pair_request(), public.approve_kiosk_pair(uuid)
  from public, anon, authenticated;

create table if not exists public.windows_links (
  target_id uuid primary key references auth.users(id) on delete cascade,
  request_id uuid not null unique default gen_random_uuid(),
  challenge text not null default upper(left(gen_random_uuid()::text,6)),
  requested_at timestamptz not null default now(),
  source_id uuid references public.device_access(user_id) on delete cascade,
  member_id uuid references public.team_members(id) on delete cascade,
  linked_at timestamptz,
  ready_at timestamptz,
  check ((source_id is null) = (member_id is null)),
  check (target_id <> source_id)
);
create unique index if not exists windows_one_per_browser on public.windows_links(source_id) where source_id is not null;

create table if not exists public.windows_tickets (
  id uuid primary key,
  target_id uuid not null references public.windows_links(target_id) on delete cascade,
  object_key text not null unique,
  category_id bigint not null,
  category_name text not null,
  filename text not null,
  file_size bigint not null,
  expires_at timestamptz not null default now() + interval '30 minutes',
  published_id bigint
);
create index if not exists windows_ticket_target on public.windows_tickets(target_id,expires_at);

-- Keep only event references. Never put private object URLs or local paths in notifications.
create table if not exists public.windows_file_events (
  seq bigint generated always as identity primary key,
  file_id bigint not null references public.files(id) on delete cascade,
  version_no integer not null,
  actor_id uuid references public.team_members(id) on delete set null,
  happened_at timestamptz not null default clock_timestamp()
);
create index if not exists windows_events_file on public.windows_file_events(file_id);
create index if not exists windows_events_time on public.windows_file_events(happened_at);
alter table public.windows_links enable row level security;
alter table public.windows_tickets enable row level security;
alter table public.windows_file_events enable row level security;
revoke all on public.windows_links, public.windows_tickets, public.windows_file_events from public, anon, authenticated;

create or replace function public.windows_source()
returns uuid language sql stable security definer set search_path = '' as $$
  select w.source_id from public.windows_links w
  join public.device_access a on a.user_id=w.source_id and a.status='approved'
  join public.team_member_devices d on d.user_id=a.user_id and d.member_id=w.member_id and not d.is_kiosk
  where w.target_id=auth.uid() and (w.ready_at is not null or w.linked_at>=now()-interval '5 minutes')
    and not exists (select 1 from public.device_access t where t.user_id=w.target_id)
    and not exists (select 1 from public.kiosk_pair_requests k where k.used_at is not null
      and k.target_user_id in (w.source_id,w.target_id));
$$;

-- Revocation is permanent until the user explicitly pairs again, even after a re-approval.
create or replace function public.forget_windows_link()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name='team_member_devices' then
    if tg_op='DELETE' or old.member_id is distinct from new.member_id or new.is_kiosk then
      delete from public.windows_links where source_id=old.user_id;
    end if;
  else
    delete from public.windows_links where target_id=new.user_id
       or (source_id=new.user_id and new.status<>'approved');
  end if;
  return null;
end;
$$;
drop trigger if exists unlink_windows_device on public.device_access;
create trigger unlink_windows_device after insert or update of status on public.device_access
  for each row execute function public.forget_windows_link();
drop trigger if exists unlink_windows_team on public.team_member_devices;
create trigger unlink_windows_team after delete or update of member_id,is_kiosk on public.team_member_devices
  for each row execute function public.forget_windows_link();

-- The app shows this challenge locally and opens the official portal with a request UUID only.
create or replace function public.windows_start()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare target uuid:=auth.uid(); link public.windows_links;
begin
  if target is null or exists(select 1 from public.device_access where user_id=target)
    or exists(select 1 from public.team_member_devices where user_id=target)
    or exists(select 1 from public.kiosk_pair_requests where target_user_id=target and used_at is not null)
    then raise exception 'New Windows session required' using errcode='42501'; end if;
  delete from public.windows_links where ready_at is null and coalesce(linked_at,requested_at)<now()-interval '5 minutes';
  insert into public.windows_links(target_id) values(target)
    on conflict (target_id) do update set request_id=excluded.request_id, challenge=excluded.challenge, requested_at=now()
      where windows_links.linked_at is null
    returning * into link;
  if not found then raise exception 'Already connected'; end if;
  return jsonb_build_object('request',link.request_id,'code',link.challenge);
end;
$$;

create or replace function public.windows_status(p_request uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare existing public.windows_links; code text;
begin
  if not public.is_approved_human_device() or public.current_team_member_id() is null then
    raise exception 'Approved browser required' using errcode='42501'; end if;
  select * into existing from public.windows_links where source_id=auth.uid();
  if p_request is not null then
    select challenge into code from public.windows_links where request_id=p_request and source_id is null
      and requested_at>=now()-interval '5 minutes' and target_id<>auth.uid();
  end if;
  return jsonb_build_object('connected',existing.ready_at is not null, 'pending',existing.linked_at is not null and existing.ready_at is null and existing.linked_at>=now()-interval '5 minutes',
    'challenge',code);
end;
$$;

create or replace function public.windows_confirm(p_request uuid,p_challenge text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare source uuid:=auth.uid(); target uuid; member uuid;
begin
  perform 1 from public.device_access where user_id=source and status='approved' for update;
  member:=public.current_team_member_id();
  if not found or not public.is_approved_human_device() or member is null then
    raise exception 'Approved browser required' using errcode='42501'; end if;
  select target_id into target from public.windows_links where request_id=p_request and challenge=p_challenge
    and source_id is null and requested_at>=now()-interval '5 minutes' and target_id<>source for update;
  if not found or exists(select 1 from public.device_access where user_id=target)
    or exists(select 1 from public.team_member_devices where user_id=target)
    then raise exception '연결 요청이 만료되었거나 사용되었습니다.' using errcode='22023'; end if;
  if exists(select 1 from public.windows_links where source_id=source and ready_at is not null) then
    raise exception '기존 연결을 먼저 해제해 주세요.' using errcode='22023'; end if;
  delete from public.windows_links where source_id=source and ready_at is null;
  update public.windows_links set source_id=source,member_id=member,linked_at=now() where target_id=target;
  return true;
end;
$$;

create or replace function public.windows_unlink()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  delete from public.windows_links where target_id=auth.uid() or source_id=auth.uid();
  return true;
end;
$$;

-- Keep the actor in the existing activity history even though the helper has no device profile.
create or replace function public.windows_upload_actor()
returns trigger language plpgsql security definer set search_path = '' as $$
declare uploader text;
begin
  select m.display_name into uploader from public.windows_links w
  join public.team_members m on m.id=w.member_id
  where w.target_id=new.actor_user_id and w.source_id=public.windows_source() and w.ready_at is not null;
  if uploader is not null then new.actor_device_name:=uploader || ' · Windows'; end if;
  return new;
end;
$$;
revoke all on function public.windows_upload_actor() from public, anon, authenticated;
drop trigger if exists identify_windows_upload on public.activity_logs;
create trigger identify_windows_upload before insert on public.activity_logs for each row
  when (new.table_name='files' and new.action='insert' and new.actor_device_name is null)
  execute function public.windows_upload_actor();

create or replace function public.windows_file_uploaded()
returns trigger language plpgsql security definer set search_path = '' as $$
declare actor uuid;
begin
  if tg_op='UPDATE' and new.url is not distinct from old.url then return null; end if;
  actor:=public.current_team_member_id();
  if actor is null then
    select member_id into actor from public.windows_links where target_id=auth.uid() and source_id=public.windows_source();
  end if;
  -- Serialize the small event append so a poll cannot skip a slower concurrent upload.
  perform pg_advisory_xact_lock(262912, 1104);
  delete from public.windows_file_events where happened_at<now()-interval '7 days';
  insert into public.windows_file_events(file_id,version_no,actor_id) values(new.id,new.version_no,actor);
  return null;
end;
$$;
drop trigger if exists emit_windows_upload on public.files;
create trigger emit_windows_upload after insert or update of url on public.files
  for each row execute function public.windows_file_uploaded();

create or replace function public.windows_sync(p_after bigint default null, p_ready boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare source uuid:=public.windows_source(); link public.windows_links;
  high bigint; categories jsonb; notices jsonb;
begin
  if source is null then
    if exists(select 1 from public.windows_links where target_id=auth.uid() and source_id is null
      and requested_at>=now()-interval '5 minutes') then return jsonb_build_object('state','pending'); end if;
    return jsonb_build_object('state','disconnected');
  end if;
  select * into link from public.windows_links where target_id=auth.uid() and source_id=source for share;
  if not found then return jsonb_build_object('state','disconnected'); end if;
  if p_ready and link.ready_at is null then
    update public.windows_links set ready_at=now() where target_id=link.target_id;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by order_index,id),'[]') into categories
    from public.categories where nullif(btrim(name),'') is not null;
  select coalesce(max(seq),0) into high from public.windows_file_events;
  notices:='[]';
  if (p_ready or link.ready_at is not null) and p_after is not null and p_after>=0 and p_after<high then
    select coalesce(jsonb_agg(jsonb_build_object('seq',q.seq,'id',q.file_id,'category_id',q.category_id,
      'category',q.category,'name',q.name,'actor',q.actor,'version',q.version_no) order by q.seq),'[]') into notices
    from (
      select e.seq,e.file_id,e.version_no,c.id as category_id,f.category,f.name,coalesce(m.display_name,'팀원') as actor
      from public.windows_file_events e join public.files f on f.id=e.file_id and f.version_no=e.version_no
      left join public.team_members m on m.id=e.actor_id
      left join lateral (select id from public.categories where name=f.category order by id limit 1) c on true
      where e.seq>p_after and e.seq<=high and e.actor_id is distinct from link.member_id
        and e.happened_at>=greatest(link.linked_at,now()-interval '24 hours')
      order by e.seq limit 50
    ) q;
    if jsonb_array_length(notices)=50 then high:=(notices->49->>'seq')::bigint; end if;
  end if;
  return jsonb_build_object('state','connected','folders',categories,'cursor',high,'events',notices);
end;
$$;

-- Reserve one object and the exact existing category. No grants to read the document library.
create or replace function public.windows_reserve(p_id uuid,p_category bigint,p_expected text,
  p_name text,p_size bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare source uuid:=public.windows_source(); folder text; suffix text; ticket public.windows_tickets;
begin
  if source is null or not exists(select 1 from public.windows_links where target_id=auth.uid() and ready_at is not null) then
    raise exception '다시 연결해 주세요.' using errcode='42501'; end if;
  if p_id is null or p_size is null or p_size not between 1 and 52428800
    or nullif(btrim(p_name),'') is null or char_length(p_name)>255 or p_name~'[[:cntrl:]/\\:]'
    or p_name in ('.','..') or p_name like '~$%' then
    raise exception '파일 이름과 크기를 확인해 주세요.' using errcode='22023'; end if;
  select name into folder from public.categories where id=p_category and name=p_expected for share;
  if not found then raise exception '문서 분류가 변경되었습니다. 분류를 다시 선택해 주세요.' using errcode='22023'; end if;
  suffix:=coalesce(lower(substring(p_name from '\.[A-Za-z0-9]{1,12}$')),'');
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,3401));
  delete from public.windows_tickets where expires_at<now()-interval '24 hours';
  if (select count(*) from public.windows_tickets where target_id=auth.uid() and expires_at>now() and published_id is null)>=50 then
    raise exception '전송 중인 파일이 많습니다. 잠시 후 다시 시도해 주세요.' using errcode='22023'; end if;
  insert into public.windows_tickets(id,target_id,object_key,category_id,category_name,filename,file_size)
    values(p_id,auth.uid(),gen_random_uuid()::text||suffix,p_category,folder,p_name,p_size)
    on conflict(id) do nothing;
  select * into ticket from public.windows_tickets where id=p_id and target_id=auth.uid()
    and category_id=p_category and category_name=p_expected and filename=p_name and file_size=p_size and expires_at>now();
  if not found then raise exception '전송 요청이 만료되었습니다.' using errcode='22023'; end if;
  return jsonb_build_object('key',ticket.object_key,'document',ticket.published_id);
end;
$$;

create or replace function public.windows_can_insert(p_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.windows_tickets t
    where t.target_id=auth.uid() and t.object_key=p_key and t.published_id is null and t.expires_at>now()
      and public.windows_source() is not null);
$$;

-- The original restrictive USING clauses remain unchanged for reads, updates and deletes.
-- A write also needs a permissive policy. That extra policy applies exclusively to INSERT.
drop policy if exists windows_insert_reserved on storage.objects;
create policy windows_insert_reserved on storage.objects for insert to authenticated
  with check(bucket_id='files' and public.windows_can_insert(name));
alter policy device_approval_required_for_files on storage.objects
  with check(bucket_id<>'files' or public.is_device_approved()
    or (bucket_id='files' and public.windows_can_insert(name)));
alter policy human_portal_document_objects on storage.objects
  with check(bucket_id<>'files' or (select public.is_approved_human_device())
    or (bucket_id='files' and public.windows_can_insert(name)));

-- A non-browser reference can only come from windows_finish, with an unspent reservation.
-- public.files RLS, approved-browser registration, version replacement and the private bucket stay in force.
create or replace function public.validate_new_portal_document_reference()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare object_key text;
begin
  if tg_op = 'UPDATE' and new.url is not distinct from old.url then return new; end if;
  if not public.is_approved_human_device() then
    if tg_op<>'INSERT' or not public.windows_can_insert(substr(new.url,length('storage://files/')+1)) then
      raise exception '승인된 팀원 기기에서만 문서를 등록할 수 있습니다.' using errcode = '42501';
    end if;
  end if;
  if new.url is null or new.url !~ '^storage://files/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{1,12})?$' then
    raise exception '문서함의 저장 경로를 확인해 주세요.' using errcode = '22023';
  end if;
  object_key := substr(new.url, length('storage://files/') + 1);
  if not exists (select 1 from storage.objects as stored where stored.bucket_id = 'files' and stored.name = object_key) then
    raise exception '파일이 저장되지 않았습니다. 다시 업로드해 주세요.' using errcode = '22023';
  end if;
  return new;
end;
$$;

create or replace function public.windows_finish(p_id uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare ticket public.windows_tickets; result bigint; source uuid:=public.windows_source(); stored_size bigint;
begin
  if source is null then raise exception '연결을 확인해 주세요.' using errcode='42501'; end if;
  perform 1 from public.device_access where user_id=source and status='approved' for share;
  if not found then raise exception '연결을 확인해 주세요.' using errcode='42501'; end if;
  select * into ticket from public.windows_tickets where id=p_id and target_id=auth.uid() for update;
  if not found then raise exception '전송 요청을 확인해 주세요.' using errcode='42501'; end if;
  if ticket.published_id is not null then return ticket.published_id; end if;
  if ticket.expires_at<=now() then raise exception '전송 요청이 만료되었습니다.' using errcode='22023'; end if;
  perform 1 from public.categories where id=ticket.category_id and name=ticket.category_name for share;
  if not found then raise exception '문서 분류가 변경되었습니다. 분류를 다시 선택해 주세요.' using errcode='22023'; end if;
  select (o.metadata->>'size')::bigint into stored_size from storage.objects o
    where o.bucket_id='files' and o.name=ticket.object_key and o.owner_id=ticket.target_id::text;
  if not found then return null; end if;
  if stored_size is distinct from ticket.file_size then raise exception '파일 크기가 일치하지 않습니다.' using errcode='22023'; end if;
  insert into public.files(name,url,size,category)
    values(ticket.filename,'storage://files/'||ticket.object_key,ticket.file_size,ticket.category_name)
    returning id into result;
  update public.windows_tickets set published_id=result where id=ticket.id;
  return result;
end;
$$;

revoke all on function public.windows_source(), public.forget_windows_link(), public.windows_file_uploaded(),
  public.windows_start(), public.windows_confirm(uuid,text), public.windows_status(uuid), public.windows_unlink(),
  public.windows_sync(bigint,boolean), public.windows_reserve(uuid,bigint,text,text,bigint), public.windows_can_insert(text),
  public.windows_finish(uuid) from public, anon, authenticated;
grant execute on function public.windows_start(), public.windows_confirm(uuid,text), public.windows_status(uuid),
  public.windows_unlink(), public.windows_sync(bigint,boolean), public.windows_reserve(uuid,bigint,text,text,bigint),
  public.windows_finish(uuid) to authenticated;
-- The restrictive storage policy is evaluated for all roles. Without a valid session this always returns false.
grant execute on function public.windows_can_insert(text) to authenticated, anon;
notify pgrst, 'reload schema';
commit;
