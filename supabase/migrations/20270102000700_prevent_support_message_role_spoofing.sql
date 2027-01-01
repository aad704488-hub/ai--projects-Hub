-- Prevent authenticated users from presenting support messages as administrator replies.
drop policy if exists support_messages_insert_ticket_owner_or_admin on public.support_ticket_messages;

create policy support_messages_insert_ticket_owner_or_admin
on public.support_ticket_messages
for insert
to authenticated
with check (
  sender_id = (select auth.uid())
  and sender_role = case
    when (select private.support_is_admin()) then 'admin'
    else 'user'
  end
  and exists (
    select 1
    from public.support_tickets t
    where t.id = support_ticket_messages.ticket_id
      and (
        t.user_id = (select auth.uid())
        or (select private.support_is_admin())
      )
      and t.status <> all (array['resolved'::text, 'closed'::text])
  )
);
