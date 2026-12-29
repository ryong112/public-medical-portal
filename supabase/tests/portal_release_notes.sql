begin;
set local plpgsql.check_asserts=on;
set local role authenticated;
do $$
declare
  me uuid:='00000000-0000-4000-8000-000000000002';
  second_device uuid:='00000000-0000-4000-8000-000000000003';
  blocked uuid:='00000000-0000-4000-8000-000000000005';
  other_member uuid:='00000000-0000-4000-8000-000000000010';
  admin uuid:='00000000-0000-4000-8000-000000000001';
  member uuid;
begin
  assert not has_function_privilege('anon','public.portal_release_status()','execute');
  assert not has_function_privilege('anon','public.dismiss_portal_release(integer)','execute');
  assert not has_table_privilege('authenticated','public.portal_release_reads','select');
  perform set_config('request.jwt.claim.sub',blocked::text,true);
  begin
    perform public.dismiss_portal_release(2026122901); assert false;
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',me::text,true);
  member:=public.current_team_member_id();
  assert public.portal_release_status()->>'last_release'='0';
  assert public.dismiss_portal_release(2026122901);
  assert public.dismiss_portal_release(2026122901);
  assert public.portal_release_status()->>'last_release'='2026122901';
  perform set_config('request.jwt.claim.sub',admin::text,true);
  assert public.portal_release_status()->>'last_release'='0';
  perform public.admin_link_team_member_device(second_device,member);
  perform set_config('request.jwt.claim.sub',second_device::text,true);
  assert public.portal_release_status()->>'last_release'='2026122901';
  assert public.dismiss_portal_release(2026123001);
  perform set_config('request.jwt.claim.sub',me::text,true);
  assert public.dismiss_portal_release(2026122901);
  assert public.portal_release_status()->>'last_release'='2026123001';
  perform set_config('request.jwt.claim.sub',other_member::text,true);
  assert public.portal_release_status()->>'last_release'='0';
end;
$$;
rollback;
