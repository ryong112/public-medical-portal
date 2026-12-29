-- The disposable database never sends HTTP requests.
do $$begin
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end$$;
create schema if not exists net;
create table if not exists net.captured(payload jsonb);
create or replace function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int)
returns bigint language plpgsql as $$
begin
  assert url='https://gvezykqxlaemoebqwmtw.supabase.co/functions/v1/document-push';
  assert headers='{"Content-Type":"application/json"}'::jsonb;
  assert body - 'delivery' = '{}'::jsonb;
  if current_setting('test.offline',true) = 'on' then raise exception 'Simulated outage'; end if;
  insert into net.captured(payload) values(body);
  return 1;
end;
$$;
