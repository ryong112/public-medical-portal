-- For the disposable team_identity_notifications fixture only. Never use this on a hosted project.
-- Requires private_portal_documents_ocr, important_schedule_sharing and portal_daily_work.
begin;
-- The minimal fixture lacks Supabase's standard storage schema grant.
grant usage on schema storage to authenticated;
set local plpgsql.check_asserts=on;
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
select set_config('test.actor',public.current_team_member_id()::text,true);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000003';
select set_config('test.peer',public.current_team_member_id()::text,true);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000010';
select set_config('test.head',public.current_team_member_id()::text,true);
set local request.jwt.claim.sub='00000000-0000-4000-8000-000000000002';
insert into storage.objects(bucket_id,name) values ('files','12345678-1234-1234-1234-000000000001.ppt'),('files','12345678-1234-1234-1234-000000000002.ppt');
set local role authenticated;
do $$
declare actor uuid:=current_setting('test.actor')::uuid; peer uuid:=current_setting('test.peer')::uuid;
  chief uuid:=current_setting('test.head')::uuid; leave_id bigint; meeting_id bigint; file_id bigint; res jsonb;
begin
  assert actor<>peer and peer<>chief;
  insert into public.files(name,category,url,size) values('자료.ppt','팀회의','storage://files/12345678-1234-1234-1234-000000000001.ppt',123)
    returning id into file_id;
  update public.files set document_state='review',version_no=100 where id=file_id;
  assert (select version_no=1 from public.files where id=file_id);
  insert into public.schedules(title,date,start_time,is_notice,owner_member_id,attendee_member_ids,linked_file_ids,materials_due_date,materials_due_time)
    values('팀회의','2027-03-03','14:00',true,actor,array[peer],array[file_id],'2027-03-02','17:00') returning id into meeting_id;
  update public.files set url='storage://files/12345678-1234-1234-1234-000000000002.ppt',document_state='final',size=456 where id=file_id;
  assert (select version_no=2 and size=456 from public.files where id=file_id);
  assert (select d.document_state='review' and d.version_no=1 and d.size=123 from public.document_versions d);
  assert (select linked_file_ids=array[file_id] from public.schedules where id=meeting_id);
  begin
    update public.files set url='storage://files/12345678-1234-1234-1234-000000000003.ppt' where id=file_id;
    raise exception 'nonexistent object accepted' using errcode='XX999';
  exception when invalid_parameter_value then null; end;
  assert (select count(*)=1 from public.document_versions);
  res:=public.read_schedule_brief(meeting_id,1);
  assert (res->>'seen')::int=1 and (res->>'total')::int=4, res::text;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  assert public.read_schedule_brief(meeting_id,1)='{}'::jsonb;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  assert (public.read_schedule_brief(meeting_id,1)->>'seen')::int=2;
  update public.schedules set start_time='15:00',location='본관',date='2027-03-04' where id=meeting_id;
  assert (select materials_due_date='2027-03-03' and brief_revision=2 and
    last_changes @> '[{"label":"시간","before":"14:00","after":"15:00"}]' from public.schedules where id=meeting_id);
  assert public.read_schedule_brief(meeting_id,1)='{"stale":true}'::jsonb;
  assert (public.read_schedule_brief(meeting_id,2)->>'seen')::int=1;
  update public.schedules set materials_done=true where id=meeting_id;
  assert (select brief_revision=2 from public.schedules where id=meeting_id);
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  assert (select count(*)=1 from public.team_notifications where kind='schedule_attendee' and body like '%14:00 → 15:00%' and body not like '%14:00 → 15:00%14:00 → 15:00%' and body like '%본관%');
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  perform public.publish_important_schedule(meeting_id);
  update public.schedules set start_time='16:30' where id=meeting_id;
  assert public.read_schedule_brief(meeting_id,3,1)='{"stale":true}'::jsonb;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  assert (select count(*)=1 from public.team_notifications where kind='important_schedule' and body like '%15:00 → 16:30%');
  assert public.read_schedule_brief(meeting_id,3,2)='{}'::jsonb;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  assert (public.read_schedule_brief(meeting_id,3,2)->>'seen')::int=2;
  insert into public.schedules(title,date,schedule_type,owner_member_id,handoff_member_id,handoff_items,attendee_member_ids)
    values('휴가','2027-03-09','leave',actor,peer,'[{"text":"검토","done":false}]',array[chief]) returning id into leave_id;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  perform public.admin_set_team_member_name(chief,'가상 (과장님)');
  update public.schedules set location='외부' where id=leave_id;
  assert (select chief=any(attendee_member_ids) from public.schedules where id=leave_id);
  begin
    update public.schedules set owner_member_id=chief where id=leave_id;
    raise exception 'head reassigned' using errcode='XX999';
  exception when raise_exception then assert sqlerrm like '담당자%'; end;
  begin
    insert into public.schedules(title,date,owner_member_id) values('제외','2027-03-09',chief);
    raise exception 'head assigned' using errcode='XX999';
  exception when raise_exception then assert sqlerrm like '담당자%'; end;
  begin
    insert into public.schedules(title,date,attendee_member_ids) values('제외','2027-03-09',array[chief]);
    raise exception 'head attending' using errcode='XX999';
  exception when raise_exception then assert sqlerrm like '담당자%'; end;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000010',true);
  assert exists(select 1 from public.schedules where id=meeting_id);
  assert exists(select 1 from public.files);
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  assert (select count(*)=1 from public.team_notifications where kind='schedule_handoff' and body like '%검토%');
  update public.schedules set handoff_items='[{"text":"검토","done":true}]' where id=leave_id;
  assert (select count(*)=1 from public.team_notifications where kind='schedule_handoff');
  update public.schedules set recurrence_status='cancelled' where id=leave_id;
  assert not exists(select 1 from public.team_notifications where kind='schedule_handoff');
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000006',true);
  assert not exists(select 1 from public.document_versions);
  begin
    perform public.read_schedule_brief(meeting_id,3,2);
    raise exception 'kiosk counted' using errcode='XX999';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  delete from public.files where id=file_id;
  assert not exists(select 1 from public.document_versions);
end $$;
rollback;
select 'Portal workflow checks passed';
