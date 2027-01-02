-- Allow authenticated users to create only their own system notifications.
-- A unique per-user dedupe key makes event-to-notification delivery idempotent across devices.
create policy "Users create their own notifications"
on public.user_notifications
for insert
to authenticated
with check (
  user_id = (select auth.uid())
  and (select private.account_is_active((select auth.uid())))
);

create unique index user_notifications_user_dedupe_key_idx
on public.user_notifications (user_id, (metadata ->> 'dedupe_key'))
where metadata ? 'dedupe_key';
