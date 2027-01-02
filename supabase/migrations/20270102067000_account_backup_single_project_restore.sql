begin;
alter table public.account_backup_events drop constraint if exists account_backup_events_event_type_check;
alter table public.account_backup_events add constraint account_backup_events_event_type_check check(event_type in('created','verified','restore_succeeded','restore_rejected','project_previewed','project_restore_succeeded','project_restore_rejected'));
create or replace function private.list_account_backup_projects_impl(p_backup_id uuid) returns jsonb language plpgsql security definer set search_path='' as $function$
declare v_backup public.account_backups%rowtype;v_checksum text;v_bytes bigint;v_result jsonb;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501';end if;
 select * into v_backup from public.account_backups where id=p_backup_id and user_id=auth.uid();if not found then raise exception 'Backup not found' using errcode='P0002';end if;
 v_checksum:=md5(v_backup.projects_snapshot::text);v_bytes:=pg_column_size(v_backup.projects_snapshot);
 if v_checksum is distinct from v_backup.snapshot_checksum or v_bytes is distinct from v_backup.size_bytes then raise exception 'ACCOUNT_BACKUP_CORRUPT: backup integrity validation failed' using errcode='22000';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',item->>'id','name',coalesce(item->'data'->>'title',item->'data'->>'name',item->'data'->>'projectName',item->'data'->>'project_name','مشروع بدون اسم'),'deleted',coalesce(item->>'deleted_at','null')<>'null','version',coalesce(item->>'version','1')) order by coalesce(item->'data'->>'title',item->'data'->>'name',item->>'id')),'[]'::jsonb) into v_result from jsonb_array_elements(v_backup.projects_snapshot) item;
 insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(auth.uid(),p_backup_id,'project_previewed','success',jsonb_build_object('project_count',jsonb_array_length(v_result)));
 return jsonb_build_object('backup_id',p_backup_id,'projects',v_result,'created_at',v_backup.created_at);
end;$function$;
create or replace function public.list_account_backup_projects(p_backup_id uuid) returns jsonb language plpgsql security invoker set search_path='' as $function$ begin return private.list_account_backup_projects_impl(p_backup_id);end;$function$;
revoke all on function private.list_account_backup_projects_impl(uuid) from public,anon,authenticated;grant execute on function public.list_account_backup_projects(uuid) to authenticated;
create or replace function private.preview_account_backup_project_impl(p_backup_id uuid,p_project_id uuid) returns jsonb language plpgsql security definer set search_path='' as $function$
declare v_backup public.account_backups%rowtype;v_item jsonb;v_token text;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501';end if;
 select * into v_backup from public.account_backups where id=p_backup_id and user_id=auth.uid();if not found then raise exception 'Backup not found' using errcode='P0002';end if;
 if md5(v_backup.projects_snapshot::text) is distinct from v_backup.snapshot_checksum or pg_column_size(v_backup.projects_snapshot) is distinct from v_backup.size_bytes then raise exception 'ACCOUNT_BACKUP_CORRUPT: backup integrity validation failed' using errcode='22000';end if;
 select item into v_item from jsonb_array_elements(v_backup.projects_snapshot) item where (item->>'id')::uuid=p_project_id;if v_item is null then raise exception 'Project not found in selected backup' using errcode='P0002';end if;
 select md5(coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at) order by p.id)::text,'[]')) into v_token from public.projects p where p.user_id=auth.uid();
 insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(auth.uid(),p_backup_id,'project_previewed','success',jsonb_build_object('project_id',p_project_id));
 return jsonb_build_object('backup_id',p_backup_id,'project_id',p_project_id,'project',v_item->'data','snapshot_deleted_at',v_item->>'deleted_at','state_token',v_token,'created_at',v_backup.created_at);
end;$function$;
create or replace function public.preview_account_backup_project(p_backup_id uuid,p_project_id uuid) returns jsonb language plpgsql security invoker set search_path='' as $function$ begin return private.preview_account_backup_project_impl(p_backup_id,p_project_id);end;$function$;
revoke all on function private.preview_account_backup_project_impl(uuid,uuid) from public,anon,authenticated;grant execute on function public.preview_account_backup_project(uuid,uuid) to authenticated;
create or replace function private.restore_account_backup_project_impl(p_backup_id uuid,p_project_id uuid,p_expected_state_token text) returns jsonb language plpgsql security definer set search_path='' as $function$
declare v_backup public.account_backups%rowtype;v_item jsonb;v_token text;v_quota integer;v_active integer;v_current public.projects%rowtype;v_exists boolean:=false;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501';end if;
 if p_backup_id is null or p_project_id is null or p_expected_state_token is null or length(p_expected_state_token)>100 then raise exception 'Invalid project restore request' using errcode='22023';end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));lock table public.projects in share row exclusive mode;
 select * into v_backup from public.account_backups where id=p_backup_id and user_id=auth.uid() for update;if not found then raise exception 'Backup not found' using errcode='P0002';end if;
 if md5(v_backup.projects_snapshot::text) is distinct from v_backup.snapshot_checksum or pg_column_size(v_backup.projects_snapshot) is distinct from v_backup.size_bytes then raise exception 'ACCOUNT_BACKUP_CORRUPT: backup integrity validation failed' using errcode='22000';end if;
 select item into v_item from jsonb_array_elements(v_backup.projects_snapshot) item where (item->>'id')::uuid=p_project_id;if v_item is null then raise exception 'Project not found in selected backup' using errcode='P0002';end if;
 select md5(coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at) order by p.id)::text,'[]')) into v_token from public.projects p where p.user_id=auth.uid();
 if v_token is distinct from p_expected_state_token then insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(auth.uid(),p_backup_id,'project_restore_rejected','warning',jsonb_build_object('reason','cloud_state_changed','project_id',p_project_id));raise exception 'ACCOUNT_BACKUP_CONFLICT: cloud data changed after project preview' using errcode='40001';end if;
 select * into v_current from public.projects where id=p_project_id and user_id=auth.uid() for update;v_exists:=found;
 if exists(select 1 from public.projects p where p.id=p_project_id and p.user_id<>auth.uid()) then raise exception 'Project identifier belongs to another account' using errcode='42501';end if;
 if not v_exists or v_current.deleted_at is not null then
  select count(*)::integer into v_active from public.projects p where p.user_id=auth.uid() and p.deleted_at is null;
  select q.max_projects into v_quota from public.user_project_quotas q where q.user_id=auth.uid();v_quota:=coalesce(v_quota,10);
  if v_active>=v_quota then raise exception 'PROJECT_QUOTA_EXCEEDED: no active project slot is available' using errcode='23514';end if;
 end if;
 insert into public.projects(id,user_id,data,deleted_at,version,updated_at) values(p_project_id,auth.uid(),v_item->'data',null,greatest(coalesce((v_item->>'version')::bigint,1),1),now())
 on conflict(id) do update set data=excluded.data,deleted_at=null,version=projects.version+1,updated_at=now() where projects.user_id=auth.uid();
 insert into public.account_backup_events(user_id,backup_id,event_type,outcome,details) values(auth.uid(),p_backup_id,'project_restore_succeeded','success',jsonb_build_object('project_id',p_project_id,'project_name',coalesce(v_item->'data'->>'title',v_item->'data'->>'name','')));
 return jsonb_build_object('restored_project_id',p_project_id,'restored_project',v_item->'data','restored_at',now());
end;$function$;
create or replace function public.restore_account_backup_project(p_backup_id uuid,p_project_id uuid,p_expected_state_token text) returns jsonb language plpgsql security invoker set search_path='' as $function$ begin return private.restore_account_backup_project_impl(p_backup_id,p_project_id,p_expected_state_token);end;$function$;
revoke all on function private.restore_account_backup_project_impl(uuid,uuid,text) from public,anon,authenticated;grant execute on function public.restore_account_backup_project(uuid,uuid,text) to authenticated;
commit;