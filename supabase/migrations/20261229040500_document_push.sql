-- The database webhook is sent after commit. It carries only a random, short-lived, single-use delivery ID.
begin;
set local lock_timeout='5s';
create extension if not exists pg_net with schema extensions;
alter table public.windows_file_events add column if not exists delivery uuid;
create unique index if not exists windows_event_pending on public.windows_file_events(delivery) where delivery is not null;

create table if not exists public.document_push_subscriptions (
  source_id uuid primary key references public.device_access(user_id) on delete cascade,
  member_id uuid not null references public.team_members(id) on delete cascade,
  subscription_id uuid not null unique default gen_random_uuid(),
  endpoint text not null,
  client_key text not null,
  client_auth text not null,
  enabled_at timestamptz not null default clock_timestamp()
);
create unique index if not exists unique_push_endpoint on public.document_push_subscriptions(endpoint);
alter table public.document_push_subscriptions enable row level security;
revoke all on public.document_push_subscriptions from public, anon, authenticated;

create or replace function public.windows_status(p_request uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare existing public.windows_links; code text; member uuid:=public.current_team_member_id();
begin
  if not public.is_approved_human_device() or member is null then
    raise exception 'Approved browser required' using errcode='42501'; end if;
  select * into existing from public.windows_links where source_id=auth.uid();
  if p_request is not null then
    select challenge into code from public.windows_links where request_id=p_request and source_id is null
      and requested_at>=now()-interval '5 minutes' and target_id<>auth.uid();
  end if;
  return jsonb_build_object('connected',existing.ready_at is not null,
    'pending',existing.linked_at is not null and existing.ready_at is null and existing.linked_at>=now()-interval '5 minutes',
    'push',exists(select 1 from public.document_push_subscriptions where source_id=auth.uid() and member_id=member),
    'challenge',code);
end;
$$;

create or replace function public.document_push_subscribe(p_endpoint text, p_client_key text, p_client_auth text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare source uuid:=auth.uid(); member uuid;
begin
  perform 1 from public.device_access where user_id=source and status='approved' for update;
  member:=public.current_team_member_id();
  if not found or not public.is_approved_human_device() or member is null then
    raise exception 'Approved browser required' using errcode='42501'; end if;
  if exists(select 1 from public.windows_links where source_id=source and ready_at is not null) then
    raise exception 'Windows app already connected' using errcode='22023'; end if;
  if p_endpoint is null or length(p_endpoint)>2048 or p_endpoint~'[[:cntrl:][:space:]\\#]'
    or p_endpoint !~ '^https://(fcm\.googleapis\.com/(fcm/send|wp)/|[a-z0-9.-]+\.notify\.windows\.com/|([a-z0-9.-]+\.)?push\.services\.mozilla\.com/).+'
    or p_client_key is null or p_client_key !~ '^[a-zA-Z0-9_-]{87}$'
    or p_client_auth is null or p_client_auth !~ '^[a-zA-Z0-9_-]{22}$'
    then raise exception 'Invalid browser subscription' using errcode='22023'; end if;
  insert into public.document_push_subscriptions(source_id,member_id,endpoint,client_key,client_auth)
    values(source,member,p_endpoint,p_client_key,p_client_auth)
    on conflict(source_id) do update set member_id=excluded.member_id,subscription_id=excluded.subscription_id,
      endpoint=excluded.endpoint,client_key=excluded.client_key,client_auth=excluded.client_auth,enabled_at=excluded.enabled_at;
  return true;
end;
$$;

create or replace function public.document_push_unsubscribe()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  delete from public.document_push_subscriptions where source_id=auth.uid();
  return true;
end;
$$;

create or replace function public.forget_document_push()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name='team_member_devices' then
    if tg_op='DELETE' or old.member_id is distinct from new.member_id or new.is_kiosk then
      delete from public.document_push_subscriptions where source_id=old.user_id;
    end if;
  elsif tg_table_name='windows_links' then
    delete from public.document_push_subscriptions where source_id=new.source_id;
  else
    delete from public.document_push_subscriptions where source_id=new.user_id and new.status<>'approved';
  end if;
  return null;
end;
$$;
drop trigger if exists drop_document_push_device on public.device_access;
create trigger drop_document_push_device after update of status on public.device_access
  for each row execute function public.forget_document_push();
drop trigger if exists drop_document_push_member on public.team_member_devices;
create trigger drop_document_push_member after delete or update of member_id,is_kiosk on public.team_member_devices
  for each row execute function public.forget_document_push();
drop trigger if exists replace_document_push on public.windows_links;
create trigger replace_document_push after update of ready_at on public.windows_links
  for each row when (new.ready_at is not null) execute function public.forget_document_push();

-- A notification transport outage must never roll back a document upload.
create or replace function public.queue_document_push()
returns trigger language plpgsql security definer set search_path = '' as $$
declare nonce uuid:=gen_random_uuid();
begin
  if not exists(select 1 from public.document_push_subscriptions where member_id is distinct from new.actor_id)
    then return new; end if;
  perform net.http_post(
    url:='https://gvezykqxlaemoebqwmtw.supabase.co/functions/v1/document-push',
    headers:='{"Content-Type":"application/json"}'::jsonb,
    body:=jsonb_build_object('delivery',nonce),
    timeout_milliseconds:=30000
  );
  new.delivery:=nonce;
  return new;
exception when others then
  raise warning 'Document notification could not be queued (%)',sqlstate;
  return new;
end;
$$;
drop trigger if exists enqueue_document_push on public.windows_file_events;
create trigger enqueue_document_push before insert on public.windows_file_events
  for each row execute function public.queue_document_push();

create or replace function public.claim_document_push(p_delivery uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare event public.windows_file_events; result jsonb;
begin
  update public.windows_file_events set delivery=null where delivery=p_delivery
    and happened_at>=clock_timestamp()-interval '5 minutes' returning * into event;
  if not found then return null; end if;
  select jsonb_build_object(
    'id', f.id::text, 'category', left(coalesce(f.category,'전체 문서'),64),
    'actor',left(coalesce(m.display_name,'팀원'),40),'version',event.version_no,
    'targets',coalesce((select jsonb_agg(jsonb_build_object('id',s.subscription_id,'endpoint',s.endpoint,
      'keys',jsonb_build_object('p256dh',s.client_key,'auth',s.client_auth)))
      from public.document_push_subscriptions s
      join public.device_access a on a.user_id=s.source_id and a.status='approved'
      join public.team_member_devices d on d.user_id=s.source_id and d.member_id=s.member_id and not d.is_kiosk
      where s.member_id is distinct from event.actor_id and s.enabled_at<=event.happened_at and
        not exists(select 1 from public.windows_links where source_id=s.source_id and ready_at is not null)
        and not exists(select 1 from public.kiosk_pair_requests k where k.target_user_id=s.source_id and k.used_at is not null)
      ),'[]'::jsonb)) into result
  from public.files f left join public.team_members m on m.id=event.actor_id
  where f.id=event.file_id and f.version_no=event.version_no;
  return result;
end;
$$;
create or replace function public.retire_document_push(p_expired uuid[])
returns void language sql security definer set search_path = '' as $$
  delete from public.document_push_subscriptions where subscription_id=any(p_expired);
$$;
revoke all on function public.forget_document_push(), public.queue_document_push(), public.claim_document_push(uuid),
  public.retire_document_push(uuid[]), public.document_push_subscribe(text,text,text), public.document_push_unsubscribe()
  from public, anon, authenticated;
grant execute on function public.document_push_subscribe(text,text,text), public.document_push_unsubscribe() to authenticated;
grant execute on function public.claim_document_push(uuid), public.retire_document_push(uuid[]) to service_role;
notify pgrst,'reload schema';
commit;
