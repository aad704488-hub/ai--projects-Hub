-- Enable secure real-time delivery for each user's own activity history.
-- Realtime payload visibility remains governed by activity_logs RLS policies.
do $$
begin
  if to_regclass('public.activity_logs') is not null
     and exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'activity_logs'
     ) then
    execute 'alter publication supabase_realtime add table public.activity_logs';
  end if;
end;
$$;
