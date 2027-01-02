-- Opt-in daily and weekly account snapshots powered by Supabase pg_cron.
begin;
create extension if not exists pg_cron with schema pg_catalog;
alter table public.account_backups add column if not exists backup_type text not null default 'manual';
alter table public.account_backups drop constraint if exists account_backups_backup_type_check;
alter table public.account_backups add constraint account_backups_backup_type_check check (backup_type in ('manual','daily','weekly'));
create table if not exists public.account_backup_settings (
 user_id uuid primary key references auth.users(id) on delete cascade,
 daily_enabled boolean not null default false,
 weekly_enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
alter table public.account_backup_settings enable row level security;
drop policy if exists "Users manage own backup settings" on public.account_backup_settings;
create policy "Users manage own backup settings" on public.account_backup_settings for all to authenticated
 using(auth.uid()=user_id and private.account_is_active(auth.uid()))
 with check(auth.uid()=user_id and private.account_is_active(auth.uid()));
revoke all privileges on table public.account_backup_settings from public,anon;
grant select,insert,update on table public.account_backup_settings to authenticated;

create or replace function private.create_account_backup_for_user_impl(p_user_id uuid,p_backup_type text)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_backup_id uuid; v_snapshot jsonb; v_total integer; v_active integer; v_keep integer;
begin
 if p_user_id is null or p_backup_type not in ('manual','daily','weekly') or not private.account_is_active(p_user_id) then raise exception 'Invalid or inactive backup owner' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
 lock table public.projects in share mode;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at,'version',p.version) order by p.id),'[]'::jsonb),
 count(*)::integer,count(*) filter(where p.deleted_at is null)::integer into v_snapshot,v_total,v_active
 from public.projects p where p.user_id=p_user_id;
 insert into public.account_backups(user_id,projects_snapshot,project_count,active_project_count,backup_type)
 values(p_user_id,v_snapshot,v_total,v_active,p_backup_type) returning id into v_backup_id;
 v_keep:=case p_backup_type when 'daily' then 14 when 'weekly' then 8 else 10 end;
 delete from public.account_backups b where b.user_id=p_user_id and b.backup_type=p_backup_type
 and b.id in(select id from public.account_backups where user_id=p_user_id and backup_type=p_backup_type order by created_at desc,id desc offset v_keep);
 return v_backup_id;
end;
$function$;
create or replace function private.create_account_backup_impl()
returns uuid language sql security definer set search_path=''
as $function$ select private.create_account_backup_for_user_impl(auth.uid(),'manual'); $function$;
create or replace function private.run_scheduled_account_backups_impl()
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_setting record; v_daily integer:=0; v_weekly integer:=0; v_failed integer:=0;
begin
 for v_setting in select s.user_id,s.daily_enabled,s.weekly_enabled from public.account_backup_settings s
 where s.daily_enabled or (s.weekly_enabled and extract(isodow from now() at time zone 'UTC')=7) order by s.user_id
 loop
  if not private.account_is_active(v_setting.user_id) then continue; end if;
  begin
   if v_setting.daily_enabled and not exists(select 1 from public.account_backups b where b.user_id=v_setting.user_id and b.backup_type='daily' and b.created_at>=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') then
    perform private.create_account_backup_for_user_impl(v_setting.user_id,'daily'); v_daily:=v_daily+1;
   end if;
   if v_setting.weekly_enabled and extract(isodow from now() at time zone 'UTC')=7 and not exists(select 1 from public.account_backups b where b.user_id=v_setting.user_id and b.backup_type='weekly' and b.created_at>=date_trunc('week',now() at time zone 'UTC') at time zone 'UTC') then
    perform private.create_account_backup_for_user_impl(v_setting.user_id,'weekly'); v_weekly:=v_weekly+1;
   end if;
  exception when others then
   v_failed:=v_failed+1;
   raise warning 'Scheduled account backup failed for user %: %',v_setting.user_id,sqlerrm;
  end;
 end loop;
 return jsonb_build_object('daily_created',v_daily,'weekly_created',v_weekly,'failed_accounts',v_failed,'ran_at',now());
end;
$function$;
revoke all on function private.create_account_backup_for_user_impl(uuid,text) from public,anon,authenticated;
revoke all on function private.run_scheduled_account_backups_impl() from public,anon,authenticated;
grant execute on function private.create_account_backup_for_user_impl(uuid,text) to postgres;
grant execute on function private.run_scheduled_account_backups_impl() to postgres;
grant execute on function private.create_account_backup_impl() to authenticated;
do $block$
declare v_job_id bigint;
begin
 if exists(select 1 from cron.job where jobname='account-backups-daily-weekly') then
  select jobid into v_job_id from cron.job where jobname='account-backups-daily-weekly' limit 1;
  perform cron.unschedule(v_job_id);
 end if;
 perform cron.schedule('account-backups-daily-weekly','15 2 * * *','select private.run_scheduled_account_backups_impl();');
end;
$block$;
comment on table public.account_backup_settings is 'Per-account opt-in preferences for daily and weekly cloud snapshots.';
commit;