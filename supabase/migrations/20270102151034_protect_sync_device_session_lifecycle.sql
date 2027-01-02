-- Make device-session identity immutable and prevent a terminated session from
-- being reactivated or modified by a client that still holds an old token.

begin;

create or replace function private.guard_sync_device_session_immutability()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if new.user_id is distinct from old.user_id
     or new.session_id is distinct from old.session_id
     or new.first_seen_at is distinct from old.first_seen_at then
    raise exception 'Sync device session identity fields are immutable';
  end if;

  if old.ended_at is not null and new.ended_at is distinct from old.ended_at then
    raise exception 'An ended sync device session cannot be reactivated';
  end if;

  if old.ended_at is not null and new.last_seen_at is distinct from old.last_seen_at then
    raise exception 'An ended sync device session cannot be updated';
  end if;

  if new.last_seen_at < old.last_seen_at then
    raise exception 'Sync device session heartbeat cannot move backwards';
  end if;

  return new;
end;
$function$;

revoke all on function private.guard_sync_device_session_immutability() from public, anon, authenticated;

drop trigger if exists guard_sync_device_session_immutability on public.sync_device_sessions;
create trigger guard_sync_device_session_immutability
before update on public.sync_device_sessions
for each row execute function private.guard_sync_device_session_immutability();

commit;
