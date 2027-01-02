begin;
alter table public.account_backups add column if not exists snapshot_checksum text;
alter table public.account_backups add column if not exists size_bytes bigint;
update public.account_backups set snapshot_checksum=md5(projects_snapshot::text),size_bytes=pg_column_size(projects_snapshot) where snapshot_checksum is null or size_bytes is null;
alter table public.account_backups alter column snapshot_checksum set not null;
alter table public.account_backups alter column size_bytes set not null;
create table if not exists public.account_backup_events(
 id bigint generated always as identity primary key,user_id uuid not null references auth.users(id) on delete cascade,
 backup_id uuid,event_type text not null check(event_type in('created','verified','restore_succeeded','restore_rejected')),
 outcome text not null check(outcome in('success','warning','failure')),details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());
alter table public.account_backup_events enable row level security;
drop policy if exists "Users read own backup events" on public.account_backup_events;
create policy "Users read own backup events" on public.account_backup_events for select to authenticated using(auth.uid()=user_id and private.account_is_active(auth.uid()));
revoke all privileges on table public.account_backup_events from public,anon,authenticated;
grant select on table public.account_backup_events to authenticated;
create or replace function private.create_account_backup_for_user_impl(p_user_id uuid,p_backup_type text)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_backup_id uuid; v_snapshot jsonb; v_total integer; v_active integer; v_keep integer; v_checksum text; v_size bigint;
begin
 if p_user_id is null or p_backup_type not in('manual','daily','weekly') or not private.account_is_active(p_user_id) then raise exception 'Invalid or inactive backup owner' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at,'version',p.version) order by p.id),'[]'::jsonb),count(*)::integer,count(*) filter(where p.deleted_at is null)::integer
 into v_snapshot,v_total,v_active from public.projects p where p.user_id=p_user_id;
 v_checksum:=md5(v_snapshot::text);v_size:=pg_column_size(v_snapshot);
 insert into public.account_backups(user_id,projects_snapshot,project_count,active_project_count,backup_type,snapshot_checksum,size_bytes)
 values(p_user_id,v_snapshot,v_total,v_active,p_backup_type,v_checksum,v_size) returning id into v_backup_id;
 insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(p_user_id,v_backup_id,'created','success',jsonb_build_object('backup_type',p_backup_type,'project_count',v_total,'size_bytes',v_size));
 v_keep:=case p_backup_type when 'daily' then 14 when 'weekly' then 8 else 10 end;
 delete from public.account_backups b where b.user_id=p_user_id and b.backup_type=p_backup_type and b.id in(select id from public.account_backups where user_id=p_user_id and backup_type=p_backup_type order by created_at desc,id desc offset v_keep);
 return v_backup_id;
end;$function$;
create or replace function private.verify_account_backup_impl(p_backup_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_backup public.account_backups%rowtype;v_valid boolean;v_actual text;v_bytes bigint;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501';end if;
 select * into v_backup from public.account_backups where id=p_backup_id and user_id=auth.uid();
 if not found then raise exception 'Backup not found' using errcode='P0002';end if;
 v_actual:=md5(v_backup.projects_snapshot::text);v_bytes:=pg_column_size(v_backup.projects_snapshot);v_valid:=v_actual=v_backup.snapshot_checksum and v_bytes=v_backup.size_bytes;
 insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(auth.uid(),p_backup_id,'verified',case when v_valid then 'success' else 'failure' end,jsonb_build_object('checksum_valid',v_actual=v_backup.snapshot_checksum,'size_valid',v_bytes=v_backup.size_bytes,'stored_bytes',v_backup.size_bytes,'actual_bytes',v_bytes));
 return jsonb_build_object('backup_id',p_backup_id,'valid',v_valid,'checksum_valid',v_actual=v_backup.snapshot_checksum,'size_valid',v_bytes=v_backup.size_bytes,'project_count',v_backup.project_count,'size_bytes',v_bytes,'created_at',v_backup.created_at);
end;$function$;
create or replace function public.verify_account_backup(p_backup_id uuid)
returns jsonb language plpgsql security invoker set search_path=''
as $function$ begin if auth.uid() is null then raise exception 'Authentication required' using errcode='42501';end if;return private.verify_account_backup_impl(p_backup_id);end;$function$;
revoke all on function private.verify_account_backup_impl(uuid) from public,anon,authenticated;
grant execute on function public.verify_account_backup(uuid) to authenticated;
create or replace function private.restore_account_backup_impl(p_backup_id uuid,p_expected_state_token text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_backup public.account_backups%rowtype;v_current_token text;v_quota integer;v_item jsonb;v_row_id uuid;v_active_count integer;v_restored integer:=0;v_actual_checksum text;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501';end if;
 if p_backup_id is null or p_expected_state_token is null or length(p_expected_state_token)>100 then raise exception 'Invalid restore request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));lock table public.projects in share row exclusive mode;
 select * into v_backup from public.account_backups where id=p_backup_id and user_id=auth.uid() for update;
 if not found then raise exception 'Backup not found' using errcode='P0002';end if;
 v_actual_checksum:=md5(v_backup.projects_snapshot::text);
 if v_actual_checksum is distinct from v_backup.snapshot_checksum or pg_column_size(v_backup.projects_snapshot) is distinct from v_backup.size_bytes then raise exception 'ACCOUNT_BACKUP_CORRUPT: backup integrity validation failed' using errcode='22000';end if;
 select md5(coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at) order by p.id)::text,'[]')) into v_current_token from public.projects p where p.user_id=auth.uid();
 if v_current_token is distinct from p_expected_state_token then raise exception 'ACCOUNT_BACKUP_CONFLICT: cloud data changed after the restore preview' using errcode='40001';end if;
 select count(*) filter(where coalesce(item->>'deleted_at','null')='null')::integer into v_active_count from jsonb_array_elements(v_backup.projects_snapshot) item;
 select q.max_projects into v_quota from public.user_project_quotas q where q.user_id=auth.uid();v_quota:=coalesce(v_quota,10);
 if v_active_count>v_quota then raise exception 'PROJECT_QUOTA_EXCEEDED: backup has more active projects than the current account quota' using errcode='23514';end if;
 update public.projects p set deleted_at=now(),version=p.version+1,updated_at=now() where p.user_id=auth.uid() and p.deleted_at is null and not exists(select 1 from jsonb_array_elements(v_backup.projects_snapshot) item where (item->>'id')::uuid=p.id);
 for v_item in select value from jsonb_array_elements(v_backup.projects_snapshot) loop
  v_row_id:=(v_item->>'id')::uuid;
  if exists(select 1 from public.projects p where p.id=v_row_id and p.user_id<>auth.uid()) then raise exception 'Backup contains a project identifier owned by another account' using errcode='42501';end if;
  insert into public.projects(id,user_id,data,deleted_at,version,updated_at) values(v_row_id,auth.uid(),v_item->'data',nullif(v_item->>'deleted_at','null')::timestamptz,greatest(coalesce((v_item->>'version')::bigint,1),1),now())
  on conflict(id) do update set data=excluded.data,deleted_at=excluded.deleted_at,version=projects.version+1,updated_at=now() where projects.user_id=auth.uid();v_restored:=v_restored+1;
 end loop;
 insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(auth.uid(),p_backup_id,'restore_succeeded','success',jsonb_build_object('restored_rows',v_restored,'active_projects',v_active_count));
 return jsonb_build_object('restored_rows',v_restored,'active_projects',v_active_count,'backup_created_at',v_backup.created_at,'restored_at',now());
end;$function$;
commit;