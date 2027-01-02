-- Serialize account snapshots/restores against concurrent project writes.
create or replace function private.create_account_backup_impl()
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_backup_id uuid; v_snapshot jsonb; v_total integer; v_active integer;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
 lock table public.projects in share mode;
 select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at,'version',p.version) order by p.id),'[]'::jsonb),
 count(*)::integer,count(*) filter(where p.deleted_at is null)::integer into v_snapshot,v_total,v_active
 from public.projects p where p.user_id=auth.uid();
 insert into public.account_backups(user_id,projects_snapshot,project_count,active_project_count) values(auth.uid(),v_snapshot,v_total,v_active) returning id into v_backup_id;
 delete from public.account_backups b where b.user_id=auth.uid() and b.id in(select id from public.account_backups where user_id=auth.uid() order by created_at desc,id desc offset 10);
 return v_backup_id;
end;
$function$;

create or replace function private.restore_account_backup_impl(p_backup_id uuid,p_expected_state_token text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_backup public.account_backups%rowtype; v_current_token text; v_quota integer; v_item jsonb; v_row_id uuid; v_active_count integer; v_restored integer:=0;
begin
 if auth.uid() is null or not private.account_is_active(auth.uid()) then raise exception 'Active account required' using errcode='42501'; end if;
 if p_backup_id is null or p_expected_state_token is null or length(p_expected_state_token)>100 then raise exception 'Invalid restore request' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
 lock table public.projects in share row exclusive mode;
 select * into v_backup from public.account_backups where id=p_backup_id and user_id=auth.uid() for update;
 if not found then raise exception 'Backup not found' using errcode='P0002'; end if;
 select md5(coalesce(jsonb_agg(jsonb_build_object('id',p.id,'data',p.data,'deleted_at',p.deleted_at) order by p.id)::text,'[]')) into v_current_token from public.projects p where p.user_id=auth.uid();
 if v_current_token is distinct from p_expected_state_token then raise exception 'ACCOUNT_BACKUP_CONFLICT: cloud data changed after the restore preview' using errcode='40001'; end if;
 select count(*) filter(where coalesce(item->>'deleted_at','null')='null')::integer into v_active_count from jsonb_array_elements(v_backup.projects_snapshot) item;
 select q.max_projects into v_quota from public.user_project_quotas q where q.user_id=auth.uid();
 v_quota:=coalesce(v_quota,10);
 if v_active_count>v_quota then raise exception 'PROJECT_QUOTA_EXCEEDED: backup has more active projects than the current account quota' using errcode='23514'; end if;
 for v_item in select value from jsonb_array_elements(v_backup.projects_snapshot)
 loop
   v_row_id:=(v_item->>'id')::uuid;
   if exists(select 1 from public.projects p where p.id=v_row_id and p.user_id<>auth.uid()) then raise exception 'Backup contains a project identifier owned by another account' using errcode='42501'; end if;
   insert into public.projects(id,user_id,data,deleted_at,version,updated_at)
   values(v_row_id,auth.uid(),v_item->'data',nullif(v_item->>'deleted_at','null')::timestamptz,greatest(coalesce((v_item->>'version')::bigint,1),1),now())
   on conflict(id) do update set data=excluded.data,deleted_at=excluded.deleted_at,version=projects.version+1,updated_at=now()
   where projects.user_id=auth.uid();
   v_restored:=v_restored+1;
 end loop;
 update public.projects p set deleted_at=now(),version=p.version+1,updated_at=now()
 where p.user_id=auth.uid() and p.deleted_at is null
 and not exists(select 1 from jsonb_array_elements(v_backup.projects_snapshot) item where (item->>'id')::uuid=p.id);
 return jsonb_build_object('restored_rows',v_restored,'active_projects',v_active_count,'backup_created_at',v_backup.created_at,'restored_at',now());
end;
$function$;

