create or replace function private.create_account_backup_for_user_impl(p_user_id uuid,p_backup_type text)
returns uuid language plpgsql security definer set search_path=''
as $function$
declare v_backup_id uuid; v_snapshot jsonb; v_total integer; v_active integer; v_keep integer;
begin
 if p_user_id is null or p_backup_type not in ('manual','daily','weekly') or not private.account_is_active(p_user_id) then raise exception 'Invalid or inactive backup owner' using errcode='42501'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,0));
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