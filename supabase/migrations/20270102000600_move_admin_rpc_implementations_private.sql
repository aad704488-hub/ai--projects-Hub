-- Move privileged admin RPC implementations out of the exposed public schema.
-- Keep the public RPC names and signatures stable for the existing supabase-js client.
-- The private implementations retain SECURITY DEFINER and their in-body active-admin checks.
-- Public wrappers are SECURITY INVOKER and only forward to the corresponding private function.

begin;

do $migration$
declare
  f record;
  v_call_args text;
  v_select text;
  v_ddl text;
begin
  for f in
    select p.oid,
           p.proname,
           p.pronargs,
           pg_get_function_arguments(p.oid) as full_args,
           pg_get_function_result(p.oid) as result_type,
           p.proretset
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proname like 'admin_%'
      and p.proname not like '%_impl'
    order by p.proname
  loop
    if exists (
      select 1
      from pg_proc x
      join pg_namespace xn on xn.oid = x.pronamespace
      where xn.nspname = 'private'
        and x.proname = f.proname
        and x.pronargs = f.pronargs
        and pg_get_function_identity_arguments(x.oid) =
            pg_get_function_identity_arguments(f.oid)
    ) then
      raise exception 'Target function already exists in private: %', f.proname;
    end if;

    select string_agg('$' || g.i::text, ', ' order by g.i)
      into v_call_args
    from generate_series(1, f.pronargs) as g(i);

    if f.proretset then
      v_select := format(
        'select * from private.%I(%s)',
        f.proname,
        coalesce(v_call_args, '')
      );
    else
      v_select := format(
        'select private.%I(%s)',
        f.proname,
        coalesce(v_call_args, '')
      );
    end if;

    execute format('alter function %s set schema private', f.oid::regprocedure);

    v_ddl := format(
      'create function public.%I(%s) returns %s language sql security invoker set search_path to '''' as %L',
      f.proname,
      f.full_args,
      f.result_type,
      v_select
    );
    execute v_ddl;

    execute format(
      'revoke all on function private.%I(%s) from public, anon',
      f.proname,
      (
        select pg_get_function_identity_arguments(x.oid)
        from pg_proc x
        join pg_namespace xn on xn.oid = x.pronamespace
        where xn.nspname = 'private' and x.proname = f.proname
        order by x.oid desc
        limit 1
      )
    );
    execute format(
      'grant execute on function private.%I(%s) to authenticated, service_role',
      f.proname,
      (
        select pg_get_function_identity_arguments(x.oid)
        from pg_proc x
        join pg_namespace xn on xn.oid = x.pronamespace
        where xn.nspname = 'private' and x.proname = f.proname
        order by x.oid desc
        limit 1
      )
    );

    execute format(
      'revoke all on function public.%I(%s) from public, anon',
      f.proname,
      (
        select pg_get_function_identity_arguments(x.oid)
        from pg_proc x
        join pg_namespace xn on xn.oid = x.pronamespace
        where xn.nspname = 'public' and x.proname = f.proname
        order by x.oid desc
        limit 1
      )
    );
    execute format(
      'grant execute on function public.%I(%s) to authenticated, service_role',
      f.proname,
      (
        select pg_get_function_identity_arguments(x.oid)
        from pg_proc x
        join pg_namespace xn on xn.oid = x.pronamespace
        where xn.nspname = 'public' and x.proname = f.proname
        order by x.oid desc
        limit 1
      )
    );
  end loop;
end
$migration$;

grant usage on schema private to authenticated;

commit;
