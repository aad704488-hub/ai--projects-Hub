-- Add indexes for foreign-key columns identified by Supabase Performance Advisor.
-- These indexes improve joins/deletes/updates on referenced rows without changing data or RLS.

create index if not exists admin_account_events_admin_user_id_idx
  on public.admin_account_events (admin_user_id);

create index if not exists admin_account_events_target_user_id_idx
  on public.admin_account_events (target_user_id);

create index if not exists plan_upgrade_requests_requested_plan_slug_idx
  on public.plan_upgrade_requests (requested_plan_slug);

create index if not exists plan_upgrade_requests_reviewed_by_idx
  on public.plan_upgrade_requests (reviewed_by);

create index if not exists plan_upgrade_requests_user_id_idx
  on public.plan_upgrade_requests (user_id);

create index if not exists profiles_account_suspended_by_idx
  on public.profiles (account_suspended_by);

create index if not exists subscription_payments_plan_id_idx
  on public.subscription_payments (plan_id);

create index if not exists support_ticket_messages_sender_id_idx
  on public.support_ticket_messages (sender_id);

create index if not exists user_subscriptions_plan_id_idx
  on public.user_subscriptions (plan_id);
