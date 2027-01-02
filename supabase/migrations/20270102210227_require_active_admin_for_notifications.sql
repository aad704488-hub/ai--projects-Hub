-- Direct calls to the private SECURITY DEFINER implementation must enforce
-- the same active-admin requirement as every other administrative operation.
create or replace function private.admin_send_notification_impl(
  p_target_user_id uuid,
  p_title text,
  p_body text,
  p_category text default 'announcement'
)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_count integer;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and p.account_status = 'active'
  ) then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;

  if length(trim(coalesce(p_title, ''))) not between 1 and 120
     or length(trim(coalesce(p_body, ''))) not between 1 and 1200 then
    raise exception 'Title or message length is invalid' using errcode = '22023';
  end if;

  if p_category not in ('announcement', 'system') then
    raise exception 'Invalid notification category' using errcode = '22023';
  end if;

  if p_target_user_id is null then
    insert into public.user_notifications(user_id, title, body, category, metadata)
    select p.id, trim(p_title), trim(p_body), p_category,
           jsonb_build_object('sent_by', auth.uid(), 'broadcast', true)
    from public.profiles p
    where p.role = 'user' and p.account_status = 'active';
    get diagnostics v_count = row_count;
  else
    if not exists (
      select 1 from public.profiles p
      where p.id = p_target_user_id and p.account_status = 'active'
    ) then
      raise exception 'Target account is unavailable or suspended' using errcode = 'P0002';
    end if;

    insert into public.user_notifications(user_id, title, body, category, metadata)
    values (p_target_user_id, trim(p_title), trim(p_body), p_category,
            jsonb_build_object('sent_by', auth.uid(), 'broadcast', false));
    v_count := 1;
  end if;

  return v_count;
end;
$function$;
