-- Disposable PostgreSQL fixture only. No calls to an external file store.
begin;
set local plpgsql.check_asserts=on;
grant usage on schema storage to authenticated;
alter table storage.objects enable row level security;
insert into public.categories(name,order_index) values('26년 팀회의',2),('26년 정책결정회의',1);
insert into auth.users(id) values('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
set local role authenticated;
do $checks$
declare
  source uuid:='00000000-0000-4000-8000-000000000002';
  colleague uuid:='00000000-0000-4000-8000-000000000003';
  target uuid:='10000000-0000-4000-8000-000000000001';
  target2 uuid:='10000000-0000-4000-8000-000000000002';
  request jsonb; status jsonb; ticket jsonb; events jsonb; other jsonb;
  folder bigint; doc bigint; transfer uuid:=gen_random_uuid(); first_cursor bigint;
  key text:=gen_random_uuid()::text||'.ppt'; second text:=gen_random_uuid()::text||'.ppt';
begin
  assert not has_function_privilege('authenticated','public.approve_kiosk_pair(uuid)','execute');
  assert not has_function_privilege('anon','public.windows_sync(bigint,boolean)','execute');
  assert not has_table_privilege('authenticated','public.windows_links','select');
  perform set_config('request.jwt.claim.sub',target::text,true);
  request:=public.windows_start();
  assert public.windows_sync()->>'state'='pending';
  begin
    perform public.windows_reserve(transfer,1,'26년 팀회의','회의록.pdf',101);
    assert false;
  exception when insufficient_privilege then null; end;
  foreach key in array array['00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000006'] loop
    perform set_config('request.jwt.claim.sub',key,true);
    begin
      perform public.windows_confirm((request->>'request')::uuid,request->>'code');
      assert false;
    exception when insufficient_privilege then null; end;
  end loop;
  key:=gen_random_uuid()::text||'.ppt';
  perform set_config('request.jwt.claim.sub',source::text,true);
  assert public.windows_status((request->>'request')::uuid)->>'challenge'=request->>'code';
  begin
    perform public.windows_confirm((request->>'request')::uuid,'wrong');
    assert false;
  exception when invalid_parameter_value then null; end;
  assert public.document_push_subscribe('https://fcm.googleapis.com/wp/web-1',repeat('x',87),repeat('z',22));
  perform public.windows_confirm((request->>'request')::uuid,request->>'code');
  assert public.windows_status()->>'push'='true';
  assert public.windows_status()->>'pending'='true';
  begin
    perform public.windows_confirm((request->>'request')::uuid,request->>'code');
    assert false;
  exception when invalid_parameter_value then null; end;
  perform set_config('request.jwt.claim.sub',target::text,true);
  status:=public.windows_sync(null,true);
  assert status->>'state'='connected' and status->'folders'->0->>'name'='26년 정책결정회의';
  assert status->'events'='[]'::jsonb;
  first_cursor:=(status->>'cursor')::bigint;
  folder:=(status->'folders'->1->>'id')::bigint;
  assert not public.is_device_approved() and not public.is_approved_human_device();
  assert public.current_team_member_id() is null;
  assert (select count(*)=0 from public.categories);
  assert (select count(*)=0 from public.schedules);
  begin
    insert into public.files(name,url) values('임의', 'storage://files/'||key);
    assert false;
  exception when insufficient_privilege then null; end;
  begin
    perform public.windows_reserve(transfer,folder,'26년 팀회의록','회의록.pdf',101);
    assert false;
  exception when invalid_parameter_value then null; end;
  begin
    perform public.windows_reserve(transfer,folder,'26년 팀회의','C:\Data\회의록.pdf',101);
    assert false;
  exception when invalid_parameter_value then null; end;
  ticket:=public.windows_reserve(transfer,folder,'26년 팀회의','회의록.PDF',101);
  assert ticket->>'key' ~ '^[0-9a-f-]{36}\.pdf$';
  assert ticket=public.windows_reserve(transfer,folder,'26년 팀회의','회의록.PDF',101);
  assert public.windows_finish(transfer) is null;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('files',key,target::text); assert false;
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',target2::text,true);
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('files',ticket->>'key',target2::text);
    assert false;
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',target::text,true);
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('files',ticket->>'key',target::text,'{"size":101}');
  doc:=public.windows_finish(transfer);
  assert doc>0 and public.windows_finish(transfer)=doc;
  assert not public.windows_can_insert(ticket->>'key');
  assert (select count(*)=0 from public.files);
  assert (select count(*)=0 from storage.objects);
  delete from storage.objects where name=ticket->>'key';
  assert not found;
  assert public.windows_sync(first_cursor)->'events'='[]'::jsonb;
  perform set_config('request.jwt.claim.sub',source::text,true);
  assert public.windows_status()->>'connected'='true';
  assert public.windows_status()->>'push'='false';
  begin
    perform public.document_push_subscribe('https://fcm.googleapis.com/wp/web-1',repeat('x',87),repeat('z',22));
    assert false;
  exception when invalid_parameter_value then null; end;
  assert exists(select 1 from public.activity_logs where table_name='files' and record_id=doc::text
    and actor_device_name like '% · Windows' and actor_user_id=target);
  assert (select category='26년 팀회의' and name='회의록.PDF' and size=101 from public.files where id=doc);
  perform set_config('request.jwt.claim.sub',colleague::text,true);
  other:=public.windows_status();
  assert other->>'connected'='false';
  insert into storage.objects(bucket_id,name) values('files',key),('files',second);
  doc:=public.register_uploaded_document('새 보고.ppt','storage://files/'||key,381,'26년 정책결정회의');
  update public.files set document_state='review' where id=doc;
  perform set_config('request.jwt.claim.sub',target::text,true);
  status:=public.windows_sync(first_cursor);
  events:=status->'events';
  assert jsonb_array_length(events)=1 and events->0->>'category'='26년 정책결정회의';
  assert events->0->>'actor'='홍길동' and events->0->>'name'='새 보고.ppt' and not (events->0 ? 'url');
  assert public.windows_sync((status->>'cursor')::bigint)->'events'='[]'::jsonb;
  perform set_config('request.jwt.claim.sub',colleague::text,true);
  update public.files set url='storage://files/'||second where id=doc;
  perform set_config('request.jwt.claim.sub',target::text,true);
  assert public.windows_sync((status->>'cursor')::bigint)->'events'->0->>'version'='2';
  perform set_config('request.jwt.claim.sub',source::text,true);
  update public.categories set name='27년 팀회의' where id=folder;
  perform set_config('request.jwt.claim.sub',target::text,true);
  begin
    perform public.windows_reserve(gen_random_uuid(),folder,'26년 팀회의','다음 회의.pdf',110);
    assert false;
  exception when invalid_parameter_value then null; end;
  transfer:=gen_random_uuid();
  ticket:=public.windows_reserve(transfer,folder,'27년 팀회의','다음 회의.pdf',110);
  assert public.windows_can_insert(ticket->>'key');
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  perform public.set_device_access(source,'blocked',false);
  perform set_config('request.jwt.claim.sub',target::text,true);
  assert not public.windows_can_insert(ticket->>'key');
  assert public.windows_sync()->>'state'='disconnected';
  begin
    perform public.windows_finish(transfer); assert false;
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  perform public.set_device_access(source,'approved',false);
  perform set_config('request.jwt.claim.sub',target::text,true);
  assert public.windows_sync()->>'state'='disconnected';
end;
$checks$;
rollback;
