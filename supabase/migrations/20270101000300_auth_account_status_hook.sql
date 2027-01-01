-- Optional Supabase Auth Custom Access Token Hook.
-- Enable it in Dashboard > Authentication > Hooks after applying this migration.
create or replace function public.enforce_active_account_access(event jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_user_id uuid; v_status text; v_reason text;
begin
  v_user_id := nullif(event->>'user_id','')::uuid;
  select p.account_status,p.account_suspension_reason into v_status,v_reason
  from public.profiles p where p.id=v_user_id;
  if not found or v_status <> 'active' then
    return jsonb_build_object('error',jsonb_build_object('http_code',403,'message','Account access is suspended or unavailable.'));
  end if;
  return jsonb_build_object('claims',event->'claims');
end;
$$;
revoke all on function public.enforce_active_account_access(jsonb) from public, anon, authenticated;
grant execute on function public.enforce_active_account_access(jsonb) to supabase_auth_admin;
