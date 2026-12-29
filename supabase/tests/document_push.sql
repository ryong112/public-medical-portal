begin;
set local plpgsql.check_asserts=on;
grant usage on schema storage to authenticated;
alter table storage.objects enable row level security;
set local role authenticated;
do $$
declare
  me uuid:='00000000-0000-4000-8000-000000000002';
  other_user uuid:='00000000-0000-4000-8000-000000000003';
  file_key text:=gen_random_uuid()::text||'.ppt'; doc bigint;
  endpoint text:='https://wns2-par02p.notify.windows.com/w/?token=example';
begin
  assert not has_function_privilege('authenticated','public.claim_document_push(uuid)','execute');
  assert not has_table_privilege('authenticated','public.document_push_subscriptions','select');
  assert not has_table_privilege('authenticated','public.windows_file_events','select');
  assert not has_function_privilege('anon','public.document_push_subscribe(text,text,text)','execute');
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005',true);
  begin
    perform public.document_push_subscribe(endpoint,repeat('x',87),repeat('y',22));
    assert false;
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',me::text,true);
  begin
    perform public.document_push_subscribe('https://not-push.example/a',repeat('x',87),repeat('y',22));
    assert false;
  exception when invalid_parameter_value then null; end;
  assert public.document_push_subscribe(endpoint,repeat('x',87),repeat('y',22));
  assert public.windows_status()->>'push'='true';
  assert public.document_push_unsubscribe();
  assert public.windows_status()->>'push'='false';
  assert public.document_push_subscribe(endpoint,repeat('x',87),repeat('y',22));
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  assert public.document_push_subscribe('https://fcm.googleapis.com/wp/subscriber',repeat('z',87),repeat('k',22));
  insert into public.categories(name,order_index) values('26년 정책결정회의',1);
  insert into storage.objects(bucket_id,name) values('files',file_key);
  doc:=public.register_uploaded_document('보고.ppt','storage://files/'||file_key,381,'26년 정책결정회의');
  update public.files set document_state='review' where id=doc;
  assert doc>0;
end;
$$;
reset role;
do $$
declare nonce uuid; result jsonb; ticket uuid;
begin
  assert (select count(*) from net.captured)=1;
  select (payload->>'delivery')::uuid into nonce from net.captured;
  assert public.claim_document_push(gen_random_uuid()) is null;
  result:=public.claim_document_push(nonce);
  assert result->>'actor'='홍길동' and result->>'category'='26년 정책결정회의';
  assert jsonb_array_length(result->'targets')=1;
  assert result->'targets'->0->>'endpoint' like 'https://wns2%';
  assert not (result ? 'name' or result ? 'url' or result ? 'file');
  assert public.claim_document_push(nonce) is null;
  ticket:=(result->'targets'->0->>'id')::uuid;
  perform public.retire_document_push(array[ticket]);
  assert (select count(*) from public.document_push_subscriptions)=1;
end;
$$;
set local role authenticated;
do $$
declare
  me uuid:='00000000-0000-4000-8000-000000000002';
  other_user uuid:='00000000-0000-4000-8000-000000000003';
  file_key text:=gen_random_uuid()::text||'.pdf';
begin
  perform set_config('request.jwt.claim.sub',me::text,true);
  perform set_config('test.offline','on',true);
  insert into storage.objects(bucket_id,name) values('files',file_key);
  assert public.register_uploaded_document('회의.pdf','storage://files/'||file_key,1024,'26년 정책결정회의')>0;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  perform public.set_device_access(other_user,'blocked',false);
  perform public.set_device_access(other_user,'approved',false);
  perform set_config('request.jwt.claim.sub',other_user::text,true);
  assert public.windows_status()->>'push'='false';
end;
$$;
rollback;
