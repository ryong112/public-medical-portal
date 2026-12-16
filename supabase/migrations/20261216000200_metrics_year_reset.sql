-- No data changes at installation. Preserve a revision after clearing the payload
-- so another browser with an old copy cannot write it back after registration.
begin;
set local lock_timeout = '5s';

alter table public.rehab_metrics_beta
  drop constraint rehab_metrics_beta_scope_year_check,
  drop constraint rehab_metrics_beta_check,
  add constraint rehab_metrics_beta_scope_year_check check (scope_year between 2026 and 2100),
  add constraint rehab_metrics_beta_check check (revision>0 or payload is null);
alter table public.department_team_metrics_beta
  drop constraint department_team_metrics_beta_scope_year_check,
  drop constraint department_team_metrics_beta_check,
  add constraint department_team_metrics_beta_scope_year_check check (scope_year between 2026 and 2100),
  add constraint department_team_metrics_beta_check check (revision>0 or payload is null);

-- Widen only the year guard of the four functions installed by 20261216000100.
-- Retain the existing grants, signatures and all validation rules.
do $years$
declare
  fn regprocedure;
  definition text;
begin
  foreach fn in array array[
    'public.read_rehab_metrics_beta(integer,integer)'::regprocedure,
    'public.read_department_team_metrics_beta(integer,text,integer)'::regprocedure,
    'public.save_rehab_metrics_beta(integer,integer,jsonb,jsonb)'::regprocedure,
    'public.save_department_team_metrics_beta(integer,text,integer,jsonb,jsonb)'::regprocedure
  ] loop
    definition:=pg_get_functiondef(fn);
    if strpos(definition,'p_year not between 2027 and 2100')>0 then
      execute replace(definition,'p_year not between 2027 and 2100','p_year not between 2026 and 2100');
    elsif strpos(definition,'p_year not between 2026 and 2100')=0 then
      raise exception 'Check the year guard in %',fn;
    end if;
  end loop;
end;
$years$;

create or replace function public.reset_metrics_beta(
  p_year integer, p_team text, p_all boolean, p_versions jsonb, p_confirmation text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $reset$
declare
  t text;
  targets text[];
  expected text;
  rev integer;
  populated boolean;
  result_revision integer;
  cleared integer:=0;
begin
  if auth.uid() is null or public.is_approved_human_device() is not true
    or public.is_device_admin() is not true then
    raise exception '승인된 관리자 기기에서만 초기화할 수 있습니다.' using errcode='42501';
  end if;
  if p_year is null or p_year not between 2026 and 2100 or p_all is null
    or p_team is null or p_team not in ('public','child','ict')
    or jsonb_typeof(p_versions) is distinct from 'object' then
    raise exception '초기화 범위를 확인하세요.' using errcode='22023';
  end if;
  targets:=case when p_all then array['public','child','ict'] else array[p_team] end;
  expected:=p_year::text || case when p_all then ' 전체 초기화' else ' 초기화' end;
  if p_confirmation is distinct from expected or (p_versions - targets)<>'{}'::jsonb then
    raise exception '초기화 확인 문구 또는 대상이 다릅니다.' using errcode='22023';
  end if;

  -- A fixed order plus per-row locks serializes concurrent saves. A conflict
  -- in any workspace aborts the entire operation, including earlier changes.
  foreach t in array targets loop
    if t='public' then
      insert into public.rehab_metrics_beta(scope_year) values(p_year) on conflict do nothing;
      select revision,payload is not null into strict rev,populated
        from public.rehab_metrics_beta where scope_year=p_year for update;
    else
      insert into public.department_team_metrics_beta(scope_year,team) values(p_year,t) on conflict do nothing;
      select revision,payload is not null into strict rev,populated
        from public.department_team_metrics_beta where scope_year=p_year and team=t for update;
    end if;
    if (p_versions->t) is distinct from to_jsonb(rev) then
      raise exception '백업 후 자료가 변경되었습니다.' using errcode='P4090';
    end if;
    if populated then
      rev:=rev+1;
      if t='public' then
        update public.rehab_metrics_beta
          set payload=null,revision=rev,changed_on=clock_timestamp(),changed_by=null
          where scope_year=p_year;
      else
        update public.department_team_metrics_beta
          set payload=null,revision=rev,changed_on=clock_timestamp(),changed_by=null
          where scope_year=p_year and team=t;
      end if;
      cleared:=cleared+1;
    end if;
    if t=p_team then result_revision:=rev; end if;
  end loop;
  if cleared=0 then raise exception '초기화할 자료가 없습니다.' using errcode='22023'; end if;
  return jsonb_build_object('version',result_revision,'admin',true,'state',null,'unchanged',false);
end;
$reset$;
revoke all on function public.reset_metrics_beta(integer,text,boolean,jsonb,text) from public, anon, authenticated;
grant execute on function public.reset_metrics_beta(integer,text,boolean,jsonb,text) to authenticated;
notify pgrst, 'reload schema';
commit;
