-- Only the latest dismissed version for each human member. No read times, logs or administrator report.
begin;
set local lock_timeout='5s';
create table if not exists public.portal_release_reads (
  member_id uuid primary key references public.team_members(id) on delete cascade,
  release_id integer not null check (release_id between 2026122901 and 2147123199)
);
alter table public.portal_release_reads enable row level security;
revoke all on public.portal_release_reads from public, anon, authenticated;

create or replace function public.portal_release_status()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare member uuid:=public.current_team_member_id(); version integer;
begin
  if member is null or not public.is_approved_human_device() then
    raise exception 'Approved browser required' using errcode='42501'; end if;
  select release_id into version from public.portal_release_reads where member_id=member;
  return public.windows_status() || jsonb_build_object('last_release',coalesce(version,0));
end;
$$;

create or replace function public.dismiss_portal_release(p_release integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare member uuid:=public.current_team_member_id();
begin
  if member is null or not public.is_approved_human_device() then
    raise exception 'Approved browser required' using errcode='42501'; end if;
  if p_release is null or p_release<2026122901 or p_release>2147123199 then
    raise exception 'Invalid release identifier' using errcode='22023'; end if;
  insert into public.portal_release_reads(member_id,release_id) values(member,p_release)
    on conflict(member_id) do update set release_id=excluded.release_id
    where portal_release_reads.release_id<excluded.release_id;
  return true;
end;
$$;
revoke all on function public.portal_release_status(),public.dismiss_portal_release(integer) from public, anon, authenticated;
grant execute on function public.portal_release_status(),public.dismiss_portal_release(integer) to authenticated;
notify pgrst,'reload schema';
commit;
