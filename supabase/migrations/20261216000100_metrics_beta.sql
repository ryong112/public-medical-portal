-- Annual department aggregates. No uploaded documents or personal records.
begin;

do $prereq$
begin
  if to_regprocedure('public.is_approved_human_device()') is null
     or to_regprocedure('public.is_device_admin()') is null
     or to_regprocedure('auth.uid()') is null then
    raise exception '기존 문서함의 승인 기기 및 전광판 구분 설정이 먼저 필요합니다.';
  end if;
end;
$prereq$;

create table public.rehab_metrics_beta (
  scope_year integer primary key check (scope_year between 2027 and 2100),
  revision integer not null default 0 check (revision>=0),
  payload jsonb,
  changed_on timestamptz,
  changed_by uuid,
  check ((revision=0 and payload is null) or (revision>0 and payload is not null))
);

alter table public.rehab_metrics_beta enable row level security;
revoke all on table public.rehab_metrics_beta from public, anon, authenticated;

create function public.read_rehab_metrics_beta(p_year integer, p_known integer default -1)
returns jsonb language plpgsql stable security definer set search_path = '' as $read$
declare
  answer jsonb;
begin
  if p_year is null or p_year not between 2027 and 2100 then
    raise exception '실적 연도를 확인하세요.' using errcode='22023';
  end if;
  if auth.uid() is null or public.is_approved_human_device() is not true then
    raise exception '승인된 업무용 기기에서만 조회할 수 있습니다.' using errcode='42501';
  end if;
  select jsonb_build_object('version', revision, 'admin', public.is_device_admin() is true,
                            'unchanged', coalesce(revision=p_known,false),'state',case when revision=p_known then null else payload end)
    into answer
    from public.rehab_metrics_beta where scope_year=p_year;
  return coalesce(answer,jsonb_build_object('version',0,'admin',public.is_device_admin() is true,'state',null));
end;
$read$;

create table public.department_team_metrics_beta (
  scope_year integer not null check (scope_year between 2027 and 2100),
  primary key (scope_year, team),
  team text not null check (team in ('child','ict')),
  revision integer not null default 0 check (revision>=0),
  payload jsonb,
  changed_on timestamptz,
  changed_by uuid,
  check ((revision=0 and payload is null) or (revision>0 and payload is not null))
);
alter table public.department_team_metrics_beta enable row level security;
revoke all on table public.department_team_metrics_beta from public, anon, authenticated;

create function public.read_department_team_metrics_beta(p_year integer, p_team text, p_known integer default -1)
returns jsonb language plpgsql stable security definer set search_path = '' as $read$
declare
  answer jsonb;
begin
  if p_year is null or p_year not between 2027 and 2100 then
    raise exception '실적 연도를 확인하세요.' using errcode='22023';
  end if;
  if auth.uid() is null or public.is_approved_human_device() is not true then
    raise exception '승인된 업무용 기기에서만 조회할 수 있습니다.' using errcode='42501';
  end if;
  if p_team is null or p_team not in ('child','ict') then
    raise exception '조회할 사업을 확인하세요.' using errcode='22023';
  end if;
  select jsonb_build_object('version',revision,'admin',public.is_device_admin() is true,'unchanged', coalesce(revision=p_known,false),'state',case when revision=p_known then null else payload end)
    into answer from public.department_team_metrics_beta where scope_year=p_year and team=p_team;
  return coalesce(answer,jsonb_build_object('version',0,'admin',public.is_device_admin() is true,'state',null));
end;
$read$;

revoke all on function public.read_rehab_metrics_beta(integer,integer) from public, anon, authenticated;
grant execute on function public.read_rehab_metrics_beta(integer,integer) to authenticated;

revoke all on function public.read_department_team_metrics_beta(integer,text,integer) from public, anon, authenticated;
grant execute on function public.read_department_team_metrics_beta(integer,text,integer) to authenticated;

create function public.save_rehab_metrics_beta(p_year integer, p_version integer, p_plan jsonb, p_values jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $save$
declare
  previous public.rehab_metrics_beta%rowtype;
  is_admin boolean;
  changed_month integer;
  old_cells jsonb;
  incoming jsonb;
  blank_pair constant jsonb := '[null,null]'::jsonb;
  nitems integer;
  pname text;
  names_seen text[]:=array[]::text[];
  plan_keys text[] := array['v','year','targets','refs','extra','discovered'];
  metric_keys constant text[] := array['id','name','kind','unit','goal','ref'];
  allowed_extras constant text[] := array[
    'returnActual','returnTotal','visitActual','visitTotal','healthActual','healthTotal','youthActual','youthTotal',
    'training','returnRate','linkRate','linkCounsel','eq','mbi','meeting','roundtable','education','returnEval',
    'assisted','linkEval','linkHome','satisfaction'
  ];
  base_kinds constant jsonb := '{"p0":"people","p1":"people","p2":"people","p3":"people","p4":"people","p5":"people","p6":"people","p7":"people","p8":"family"}';
  extra_kinds constant jsonb := '{"mbi":"points","eq":"growth","meeting":"count","roundtable":"count","training":"count","education":"ratio","assisted":"ratio","satisfaction":"ratio","linkRatio":"ratio","linkHomeRate":"ratio","disReturn":"ratio","homeReturn":"ratio"}';
  plan_sources constant jsonb := '{"linkRatio":"linkRate","linkHomeRate":"linkEval","disReturn":"returnRate","homeReturn":"returnEval"}';
  allowed_kinds jsonb := base_kinds;
  seen_dynamic text[] := array[]::text[];
  label text;
  metric text;
  kind text;
  goal_key text;
  entry jsonb;
  pair jsonb;
  a numeric;
  b numeric;
  i integer;
begin
  if p_year is null or p_year not between 2027 and 2100 then
    raise exception '실적 연도를 확인하세요.' using errcode='22023';
  end if;
  if auth.uid() is null or public.is_approved_human_device() is not true then
    raise exception '승인된 업무용 기기에서만 저장할 수 있습니다.' using errcode='42501';
  end if;
  is_admin := public.is_device_admin() is true;
  if p_version is null or p_version<0 or jsonb_typeof(p_plan) is distinct from 'object'
    or jsonb_typeof(p_values) is distinct from 'object'
    or octet_length(p_plan::text)+octet_length(p_values::text)>196608 then
    raise exception '입력 자료의 형식 또는 크기가 올바르지 않습니다.' using errcode='22023';
  end if;
  insert into public.rehab_metrics_beta (scope_year) values (p_year) on conflict do nothing;
  select * into strict previous from public.rehab_metrics_beta where scope_year=p_year for update;
  if previous.revision<>p_version then
    raise exception '다른 사용자가 먼저 저장했습니다.' using errcode='P4090';
  end if;
  if not is_admin and (previous.payload is null or previous.payload->'plan' is distinct from p_plan) then
    raise exception '최초 등록과 계획서 변경은 관리자 권한이 필요합니다.' using errcode='42501';
  end if;
  nitems:=9;
  if p_plan ? 'programs' then
    plan_keys:=array_append(plan_keys,'programs');
    if jsonb_typeof(p_plan->'programs') is distinct from 'array' or jsonb_array_length(p_plan->'programs')>64 then
      raise exception '등록할 사업 수를 확인하세요.' using errcode='22023';
    end if;
    nitems:=jsonb_array_length(p_plan->'programs');
    allowed_kinds:='{}'::jsonb;
  end if;
  if not (p_plan ?& plan_keys) or p_plan-plan_keys <> '{}'::jsonb
    or p_plan->'v' <> '2'::jsonb or p_plan->'year' is distinct from to_jsonb(p_year)
    or jsonb_typeof(p_plan->'refs')<>'array' or jsonb_array_length(p_plan->'refs')<>nitems
    or jsonb_typeof(p_plan->'targets')<>'array' or jsonb_array_length(p_plan->'targets')<>nitems
    or jsonb_typeof(p_plan->'extra')<>'object' or (p_plan->'extra')-allowed_extras <> '{}'::jsonb
    or jsonb_typeof(p_plan->'discovered')<>'array' or jsonb_array_length(p_plan->'discovered')>32 then
    raise exception '선택 연도의 통합계획서의 사업과 지표 형식을 확인하세요.' using errcode='22023';
  end if;
  if p_plan ? 'programs' then
    for i in 0..nitems-1 loop
      entry:=p_plan->'programs'->i;
      pname:=entry->>'name';
      kind:=entry->>'kind';
      if jsonb_typeof(entry) is distinct from 'object' or not (entry ?& array['name','kind','sector'])
        or entry-array['name','kind','sector']<>'{}'::jsonb
        or jsonb_typeof(entry->'name') is distinct from 'string'
        or jsonb_typeof(entry->'sector') is distinct from 'number' or (entry->>'sector')!~'^[0-5]$'
        or kind is null or kind not in ('people','family') then
        raise exception '사업명, 사업 분야와 단위를 확인하세요.' using errcode='22023';
      end if;
      if pname is null or length(pname) not between 1 and 50
         or pname collate "C" !~ '^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·()_+&.,%/ⅠⅡⅢ-]*$'
         or lower(replace(pname,' ',''))=any(names_seen) or pname in ('계','전체','합계','소계','총계') then
        raise exception '사업명과 중복 여부를 확인하세요.' using errcode='22023';
      end if;
      names_seen:=array_append(names_seen,lower(replace(pname,' ','')));

      pair:=p_plan->'targets'->i;
      if jsonb_typeof(p_plan->'refs'->i) is distinct from 'string'
        or (p_plan->'refs'->>i<>'직접 입력' and (p_plan->'refs'->>i)!~'^[0-9]{1,4}구역 표 [0-9]{1,4} · [0-9]{1,4}행$')
        or jsonb_typeof(pair) is distinct from 'array' or jsonb_array_length(pair)<>2
        or jsonb_typeof(pair->0) not in ('null','number') or jsonb_typeof(pair->1) not in ('null','number')
        or (kind='family' and pair->1<>'null'::jsonb) then
        raise exception '계획서의 목표 출처 또는 입력 단위를 확인하세요.' using errcode='22023';
      end if;
      a:=(pair->>0)::numeric;
      b:=(pair->>1)::numeric;
      if a<=0 or a>=10000000 or a<>trunc(a) or b<=0 or b>=10000000 or b<>trunc(b) or b<a then
        raise exception '실인원과 연인원 목표를 확인하세요.' using errcode='22023';
      end if;
      allowed_kinds:=allowed_kinds || jsonb_build_object('p'||i,kind);
    end loop;
  else
  for i in 0..8 loop
    pair := p_plan->'targets'->i;
    if jsonb_typeof(p_plan->'refs'->i)<>'string'
      or not ((p_plan->'refs'->>i) = '직접 입력' or (p_plan->'refs'->>i) ~ '^[0-9]{1,4}구역 표 [0-9]{1,4} · [0-9]{1,4}행$')
      or jsonb_typeof(pair)<>'array' or jsonb_array_length(pair)<>2
      or jsonb_typeof(pair->0)<>'number'
      or (i in (2,8) and jsonb_typeof(pair->1)<>'null')
      or (i not in (2,8) and jsonb_typeof(pair->1)<>'number') then
      raise exception '계획서의 목표 출처나 단위를 확인하세요.' using errcode='22023';
    end if;
    a := (pair->>0)::numeric;
    b := (pair->>1)::numeric;
    if a<=0 or a>=10000000 or (i=2 and a>1)
      or (i<>2 and (a<>trunc(a) or b<a or b>=10000000 or b<>trunc(b))) then
      raise exception '연간 목표값을 확인하세요.' using errcode='22023';
    end if;
  end loop;
  end if;
  for metric,entry in select key,value from jsonb_each(p_plan->'extra') loop
    if jsonb_typeof(entry)<>'number' or entry::text::numeric not between 0 and 100000000 then
      raise exception '추가 지표의 목표값을 확인하세요.' using errcode='22023';
    end if;
  end loop;
  for metric,kind in select key,value from jsonb_each_text(extra_kinds) loop
    goal_key := coalesce(plan_sources->>metric,metric);
    if (p_plan->'extra'->>goal_key)::numeric>0 then
      allowed_kinds := allowed_kinds || jsonb_build_object(metric,kind);
    end if;
  end loop;
  for entry in select value from jsonb_array_elements(p_plan->'discovered') loop
    if jsonb_typeof(entry)<>'object' or not (entry ?& metric_keys) or entry-metric_keys <> '{}'::jsonb
       or jsonb_typeof(entry->'name')<>'string' or jsonb_typeof(entry->'unit')<>'string'
       or jsonb_typeof(entry->'goal')<>'number' or jsonb_typeof(entry->'id')<>'string'
       or jsonb_typeof(entry->'kind')<>'string' or jsonb_typeof(entry->'ref')<>'string'
       or (entry->>'id')!~'^x[a-f0-9]{8}$' or (entry->>'id')=any(seen_dynamic)
       or ((entry->>'ref') <> '직접 입력' and (entry->>'ref')!~'^[0-9]{1,4}구역 표 [0-9]{1,4} · [0-9]{1,4}행$')
       or length(entry->>'name') not between 1 and 60 or (entry->>'name')~'(^[=+@-]|[[:cntrl:]<>])'
       or (entry->>'unit') collate "C" !~'^[가-힣A-Za-z%]{1,9}$'
       or (entry->>'goal')::numeric<=0 or (entry->>'goal')::numeric>100000000
       or (entry->>'kind') not in ('count','ratio','percent','points','growth','score') then
      raise exception '추가 지표의 이름, 단위, 산출 방식, 목표 출처를 확인하세요.' using errcode='22023';
    end if;
    metric := entry->>'id';
    seen_dynamic := array_append(seen_dynamic,metric);
    label := regexp_replace(entry->>'name','[[:space:]]','','g');
    kind := entry->>'kind';
    if kind='count' and entry->>'unit' in ('회','회기') then
      if label in ('아동그룹놀이치료운영','그룹놀이치료운영') then metric:='playSessions'; end if;
      if label='생존수영교실운영' then metric:='swimSessions'; end if;
    end if;
    if allowed_kinds ? metric then
      raise exception '추가 지표가 중복되었습니다.' using errcode='22023';
    end if;
    allowed_kinds := allowed_kinds || jsonb_build_object(metric,kind);
  end loop;
  if allowed_kinds='{}'::jsonb then
    raise exception '등록할 사업이나 지표가 없습니다.' using errcode='22023';
  end if;
  for metric,entry in select key,value from jsonb_each(p_values) loop
    kind := allowed_kinds->>metric;
    if kind is null or jsonb_typeof(entry)<>'array' or jsonb_array_length(entry)<>12 then
      raise exception '등록된 지표의 12개월 집계만 저장할 수 있습니다.' using errcode='22023';
    end if;
    for i in 0..11 loop
      pair:=entry->i;
      if jsonb_typeof(pair)<>'array' or jsonb_array_length(pair)<>2
        or jsonb_typeof(pair->0) not in ('number','null') or jsonb_typeof(pair->1) not in ('number','null') then
        raise exception '개인정보는 입력할 수 없습니다. 집계 수치 또는 빈칸만 저장하세요.' using errcode='22023';
      end if;
      a:=(pair->>0)::numeric;
      b:=(pair->>1)::numeric;
      if abs(a)>9999999 or abs(b)>9999999 or a<>round(a,4) or b<>round(b,4)
        or (metric='mbi' and (a not between 0 and 100 or b not between 0 and 100))
        or (kind in ('people','family','count','ratio') and (a<0 or b<0 or a<>trunc(a) or b<>trunc(b)))
        or (kind in ('family','count','percent','score') and b is not null)
        or (kind='percent' and a not between 0 and 100)
        or (kind in ('points','growth','ratio') and (a is null)<>(b is null))
        or (kind='ratio' and (b<=0 or a>b)) then
        raise exception '해당 지표의 허용 범위와 분모, 사전·사후 값을 확인하세요.' using errcode='22023';
      end if;
    end loop;
  end loop;
  if not is_admin then
    old_cells:=previous.payload->'values';
    -- Missing keys are treated as 12 empty pairs. Include removed keys in the comparison.
    for metric in select jsonb_object_keys(old_cells || p_values) loop
      for i in 0..11 loop
        if coalesce(old_cells->metric->i,blank_pair) is distinct from coalesce(p_values->metric->i,blank_pair) then
          if changed_month is not null and changed_month<>i then
            raise exception '한 번에 한 달의 실적만 저장할 수 있습니다.' using errcode='42501';
          end if;
          changed_month:=i;
        end if;
      end loop;
    end loop;
  end if;
  incoming:=jsonb_build_object('plan',p_plan,'values',p_values);
  if incoming is distinct from previous.payload then
    update public.rehab_metrics_beta
       set payload=incoming, revision=previous.revision+1, changed_on=clock_timestamp(), changed_by=auth.uid()
     where scope_year=p_year;
    previous.revision:=previous.revision+1;
  end if;
  return jsonb_build_object('unchanged',false,'version',previous.revision,'admin',is_admin,'state',incoming);
end;
$save$;

revoke all on function public.save_rehab_metrics_beta(integer,integer,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.save_rehab_metrics_beta(integer,integer,jsonb,jsonb) to authenticated;
create function public.save_department_team_metrics_beta(p_year integer,
  p_team text, p_version integer, p_plan jsonb, p_values jsonb
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $save$
declare
  previous public.department_team_metrics_beta%rowtype;
  is_admin boolean;
  nitems integer;
  pname text;
  names_seen text[]:=array[]::text[];
  nrows integer;
  ncols integer;
  keys text[]:=array['year','team','targets'];
  r integer; m integer; c integer;
  metric text;
  series jsonb;
  cells jsonb;
  cell jsonb;
  amount numeric;
  changed_month integer;
  incoming jsonb;
  legacy constant jsonb:='[{"group":"고성","name":"고성","active":true},{"group":"정선","name":"정선","active":true},{"group":"정선","name":"남면","active":true},{"group":"철원","name":"철원","active":true},{"group":"횡성","name":"갑천","active":true},{"group":"횡성","name":"강림","active":true},{"group":"횡성","name":"공근","active":true},{"group":"횡성","name":"둔내","active":true},{"group":"횡성","name":"서원","active":true},{"group":"횡성","name":"우천","active":true},{"group":"횡성","name":"청일","active":true},{"group":"횡성","name":"횡성","active":true},{"group":"횡성","name":"안흥","active":true}]'::jsonb;
  regions jsonb;
  prior_regions jsonb;
  item jsonb;
  item_key text;
  seen text[]:=array[]::text[];
  has_active boolean:=false;
  editing_regions boolean:=false;
  empty_pair constant jsonb:='[null,null]'::jsonb;
  empty_series jsonb;
  old_count int;
begin
  if p_year is null or p_year not between 2027 and 2100 then
    raise exception '실적 연도를 확인하세요.' using errcode='22023';
  end if;
  if auth.uid() is null or public.is_approved_human_device() is not true then
    raise exception '승인된 업무용 기기에서만 저장할 수 있습니다.' using errcode='42501';
  end if;
  is_admin:=public.is_device_admin() is true;
  if p_team is null or p_team not in ('child','ict') or p_version is null or p_version<0
     or jsonb_typeof(p_plan) is distinct from 'object' or jsonb_typeof(p_values) is distinct from 'object'
     or octet_length(p_plan::text)+octet_length(p_values::text)>65536 then
    raise exception '사업, 저장 버전, 입력 자료를 확인하세요.' using errcode='22023';
  end if;

  -- A write to one team serializes only with other writes to that same row.
  insert into public.department_team_metrics_beta (scope_year,team) values (p_year,p_team) on conflict do nothing;
  select * into strict previous from public.department_team_metrics_beta where scope_year=p_year and team=p_team for update;
  if previous.revision<>p_version then
    raise exception '같은 사업에서 다른 사용자가 먼저 저장했습니다.' using errcode='P4090';
  end if;
  if p_team='ict' and p_plan ? 'regions' then
    keys:=array_append(keys,'regions');
    regions:=p_plan->'regions';
    if jsonb_typeof(regions) is distinct from 'array' or jsonb_array_length(regions) not between 1 and 64 then
      raise exception '지역 수를 확인하세요.' using errcode='22023';
    end if;
    prior_regions:=coalesce(previous.payload->'plan'->'regions',legacy);
    old_count:=jsonb_array_length(prior_regions);
    editing_regions:=previous.payload->'plan'->'regions' is distinct from regions;
    select jsonb_agg(empty_pair) into empty_series from generate_series(1,12);
    if not is_admin and jsonb_array_length(regions)<old_count then
      raise exception '기존 지역은 삭제할 수 없습니다.' using errcode='42501';
    end if;
  end if;
  if not is_admin and (previous.payload is null or (previous.payload->'plan' is distinct from p_plan and not editing_regions)) then
    raise exception '최초 등록과 연간 목표 변경은 관리자 권한이 필요합니다.' using errcode='42501';
  end if;

  nrows:=case when p_team='child' then 12 else coalesce(jsonb_array_length(regions),13) end;
  if p_team='child' and p_plan ? 'programs' then
    keys:=array_append(keys,'programs');
    if jsonb_typeof(p_plan->'programs') is distinct from 'array' or jsonb_array_length(p_plan->'programs') not between 1 and 64 then
      raise exception '어린이재활 사업 수를 확인하세요.' using errcode='22023';
    end if;
    nrows:=jsonb_array_length(p_plan->'programs');
    for r in 0..nrows-1 loop
      if jsonb_typeof(p_plan->'programs'->r) is distinct from 'string' then
        raise exception '어린이재활 사업명을 확인하세요.' using errcode='22023';
      end if;
      pname:=p_plan->'programs'->>r;
      if pname is null or length(pname) not between 1 and 50
         or pname collate "C" !~ '^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·()_+&.,%/ⅠⅡⅢ-]*$'
         or lower(replace(pname,' ',''))=any(names_seen) or pname in ('계','전체','합계','소계','총계') then
        raise exception '사업명과 중복 여부를 확인하세요.' using errcode='22023';
      end if;
      names_seen:=array_append(names_seen,lower(replace(pname,' ','')));
    end loop;
  end if;
  ncols:=case when p_team='child' then 3 else 2 end;
  if not (p_plan ?& keys) or p_plan-keys <> '{}'::jsonb
     or p_plan->'year' is distinct from to_jsonb(p_year) or p_plan->'team' is distinct from to_jsonb(p_team)
     or jsonb_typeof(p_plan->'targets') is distinct from 'array' then
    raise exception '해당 사업의 선택 연도의 목표 형식을 확인하세요.' using errcode='22023';
  end if;
  if jsonb_array_length(p_plan->'targets')<>nrows or (select count(*) from jsonb_object_keys(p_values))<>nrows then
    raise exception '사업별 목표와 실적 항목 수를 확인하세요.' using errcode='22023';
  end if;

  for r in 0..nrows-1 loop
    metric:='r'||r::text;
    series:=p_values->metric;
    if jsonb_typeof(series) is distinct from 'array' or jsonb_array_length(series)<>12 then
      raise exception '모든 실적 항목에 12개월의 입력 칸이 필요합니다.' using errcode='22023';
    end if;
    if regions is not null then
      item:=regions->r;
      if jsonb_typeof(item) is distinct from 'object' or not(item ?& array['group','name','active'])
         or item-array['group','name','active'] <> '{}'::jsonb
         or jsonb_typeof(item->'active') is distinct from 'boolean'
         or jsonb_typeof(item->'name') is distinct from 'string'
         or jsonb_typeof(item->'group') is distinct from 'string'
         or (item->>'group') collate "C" !~ '^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·()_-]{0,15}$'
         or (item->>'name') collate "C" !~ '^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ·()_-]{0,29}$'
         or (item->>'group') ~ '군$| $|  ' or (item->>'name') ~ ' $|  '
         or (item->>'group') in ('전체','소계','합계','총계') or (item->>'name') in ('전체','소계','합계','총계') then
        raise exception '시·군과 세부 지역 형식을 확인하세요.' using errcode='22023';
      end if;
      has_active:=has_active or (item->>'active')::boolean;
      item_key:=lower(replace((item->>'group')||'|'||(item->>'name'),' ',''));
      if item_key=any(seen) then raise exception '중복된 지역입니다.' using errcode='22023'; end if;
      seen:=array_append(seen,item_key);
      if not is_admin then
        if editing_regions then
          -- Registry edits may append empty slots, never delete, alter or move saved numbers.
          if series is distinct from (case when r<old_count then previous.payload->'values'->metric else empty_series end)
            or p_plan->'targets'->r is distinct from (case when r<old_count then previous.payload->'plan'->'targets'->r else empty_pair end)
            or (r<old_count and (series<>empty_series or p_plan->'targets'->r<>empty_pair)
                and (prior_regions->r)-'active' is distinct from item-'active') then
            raise exception '지역 변경 시 기존 목표, 실적과 기록이 있는 지역명은 유지해야 합니다.' using errcode='42501';
          end if;
        elsif item->'active'='false'::jsonb and series is distinct from previous.payload->'values'->metric then
          raise exception '종료한 지역을 다시 사용으로 변경하세요.' using errcode='42501';
        end if;
      end if;
    end if;
    -- The first pass checks the annual targets. The other twelve check monthly entries.
    for m in -1..11 loop
      cells:=case when m=-1 then p_plan->'targets'->r else series->m end;
      if jsonb_typeof(cells) is distinct from 'array' or jsonb_array_length(cells)<>ncols then
        raise exception '사업별 입력 열의 수를 확인하세요.' using errcode='22023';
      end if;
      for c in 0..ncols-1 loop
        cell:=cells->c;
        if cell='null'::jsonb then continue; end if;
        if jsonb_typeof(cell) is distinct from 'number' then
          raise exception '집계 수치와 빈칸만 저장할 수 있습니다.' using errcode='22023';
        end if;
        amount:=cell::text::numeric;
        if amount<>trunc(amount) or amount>9999999 or amount<0 or (m=-1 and amount=0) then
          raise exception '연간 목표는 양의 정수, 월별 실적은 0 이상의 정수로 입력하세요.' using errcode='22023';
        end if;
      end loop;
      if not is_admin and not editing_regions and m>=0 and previous.payload->'values'->metric->m is distinct from cells then
        if changed_month is not null and changed_month<>m then
          raise exception '한 번에 한 달의 실적만 저장할 수 있습니다.' using errcode='42501';
        end if;
        changed_month:=m;
      end if;
    end loop;
  end loop;
  if regions is not null and not has_active then
    raise exception '사용할 지역을 한 곳 이상 선택하세요.' using errcode='22023';
  end if;
  incoming:=jsonb_build_object('plan',p_plan,'values',p_values);
  if incoming is distinct from previous.payload then
    update public.department_team_metrics_beta
       set payload=incoming,revision=previous.revision+1,changed_on=clock_timestamp(),changed_by=auth.uid()
     where scope_year=p_year and team=p_team;
    previous.revision:=previous.revision+1;
  end if;
  return jsonb_build_object('unchanged',false,'version',previous.revision,'admin',is_admin,'state',incoming);
end;
$save$;

revoke all on function public.save_department_team_metrics_beta(integer,text,integer,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.save_department_team_metrics_beta(integer,text,integer,jsonb,jsonb) to authenticated;
commit;
