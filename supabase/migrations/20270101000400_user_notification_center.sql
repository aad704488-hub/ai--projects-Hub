-- User notification center, admin announcements, and automatic account events.
grant usage on schema private to authenticated;
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 120),
  body text not null check (length(trim(body)) between 1 and 1200),
  category text not null default 'system' check (category in ('account','subscription','quota','announcement','system')),
  metadata jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists user_notifications_user_created_idx on public.user_notifications(user_id,created_at desc);
create index if not exists user_notifications_unread_idx on public.user_notifications(user_id) where read_at is null;

alter table public.user_notifications enable row level security;
revoke all on public.user_notifications from public,anon,authenticated;
grant select,update(read_at) on public.user_notifications to authenticated;

drop policy if exists "Users read their own notifications" on public.user_notifications;
create policy "Users read their own notifications" on public.user_notifications
for select to authenticated
using(user_id=(select auth.uid()) and (select private.account_is_active((select auth.uid()))));

drop policy if exists "Users mark their own notifications read" on public.user_notifications;
create policy "Users mark their own notifications read" on public.user_notifications
for update to authenticated
using(user_id=(select auth.uid()) and (select private.account_is_active((select auth.uid()))))
with check(user_id=(select auth.uid()) and (select private.account_is_active((select auth.uid()))));

create or replace function private.admin_send_notification_impl(
  p_target_user_id uuid,p_title text,p_body text,p_category text default 'announcement'
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_count integer;
begin
  if auth.uid() is null or not exists(
    select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'
  ) then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  if length(trim(coalesce(p_title,''))) not between 1 and 120
     or length(trim(coalesce(p_body,''))) not between 1 and 1200 then
    raise exception 'Title or message length is invalid' using errcode='22023';
  end if;
  if p_category not in ('announcement','system') then
    raise exception 'Invalid notification category' using errcode='22023';
  end if;
  if p_target_user_id is null then
    insert into public.user_notifications(user_id,title,body,category,metadata)
    select p.id,trim(p_title),trim(p_body),p_category,jsonb_build_object('sent_by',auth.uid(),'broadcast',true)
    from public.profiles p where p.role='user' and p.account_status='active';
    get diagnostics v_count=row_count;
  else
    if not exists(select 1 from public.profiles p where p.id=p_target_user_id and p.account_status='active') then
      raise exception 'Target account is unavailable or suspended' using errcode='P0002';
    end if;
    insert into public.user_notifications(user_id,title,body,category,metadata)
    values(p_target_user_id,trim(p_title),trim(p_body),p_category,jsonb_build_object('sent_by',auth.uid(),'broadcast',false));
    v_count:=1;
  end if;
  return v_count;
end;
$$;
revoke all on function private.admin_send_notification_impl(uuid,text,text,text) from public,anon;
grant execute on function private.admin_send_notification_impl(uuid,text,text,text) to authenticated;

create or replace function public.admin_send_notification(
  p_target_user_id uuid,p_title text,p_body text,p_category text default 'announcement'
)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select private.admin_send_notification_impl(p_target_user_id,p_title,p_body,p_category);
$$;
revoke all on function public.admin_send_notification(uuid,text,text,text) from public,anon;
grant execute on function public.admin_send_notification(uuid,text,text,text) to authenticated;

create or replace function private.notify_account_status_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.account_status is distinct from old.account_status then
    insert into public.user_notifications(user_id,title,body,category,metadata)
    values(new.id,
      case when new.account_status='suspended' then 'تم إيقاف الحساب' else 'تمت إعادة تفعيل الحساب' end,
      case when new.account_status='suspended'
        then 'تم تقييد الوصول إلى الحساب. السبب: '||coalesce(new.account_suspension_reason,'لم يحدد سبب إضافي.')
        else 'أعيد تفعيل حسابك ويمكنك استخدام خدمات المنصة.' end,
      'account',jsonb_build_object('status',new.account_status));
  end if;
  return new;
end;
$$;
revoke all on function private.notify_account_status_change() from public,anon,authenticated;
drop trigger if exists notify_account_status_change on public.profiles;
create trigger notify_account_status_change after update of account_status on public.profiles
for each row execute function private.notify_account_status_change();

create or replace function private.notify_quota_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.max_projects is distinct from old.max_projects then
    insert into public.user_notifications(user_id,title,body,category,metadata)
    values(new.user_id,'تم تحديث حصة المشاريع','أصبحت حصتك الجديدة '||new.max_projects::text||' مشروعاً.',
      'quota',jsonb_build_object('max_projects',new.max_projects));
  end if;
  return new;
end;
$$;
revoke all on function private.notify_quota_change() from public,anon,authenticated;
drop trigger if exists notify_quota_change on public.user_project_quotas;
create trigger notify_quota_change after update of max_projects on public.user_project_quotas
for each row execute function private.notify_quota_change();

create or replace function private.notify_subscription_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_plan_name text;
begin
  if tg_op='INSERT' then
    select sp.name into v_plan_name from public.subscription_plans sp where sp.id=new.plan_id;
    if coalesce(v_plan_name,'') not in ('','الخطة المجانية','Free') then
      insert into public.user_notifications(user_id,title,body,category,metadata)
      values(new.user_id,'تم تحديث اشتراكك','تم تعيين خطة '||v_plan_name||' لحسابك. حالة الاشتراك: '||new.status||'.',
        'subscription',jsonb_build_object('status',new.status,'plan_id',new.plan_id,'expires_at',new.expires_at));
    end if;
    return new;
  end if;
  if new.plan_id is distinct from old.plan_id or new.status is distinct from old.status or new.expires_at is distinct from old.expires_at then
    select sp.name into v_plan_name from public.subscription_plans sp where sp.id=new.plan_id;
    insert into public.user_notifications(user_id,title,body,category,metadata)
    values(new.user_id,'تم تحديث اشتراكك',
      'الخطة: '||coalesce(v_plan_name,'غير محددة')||' · الحالة: '||new.status||
      case when new.expires_at is not null then ' · تاريخ الانتهاء: '||to_char(new.expires_at at time zone 'UTC','YYYY-MM-DD') else '' end,
      'subscription',jsonb_build_object('status',new.status,'plan_id',new.plan_id,'expires_at',new.expires_at));
  end if;
  return new;
end;
$$;
revoke all on function private.notify_subscription_change() from public,anon,authenticated;
drop trigger if exists notify_subscription_change on public.user_subscriptions;
create trigger notify_subscription_change after insert or update of plan_id,status,expires_at on public.user_subscriptions
for each row execute function private.notify_subscription_change();

do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime')
     and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='user_notifications') then
    alter publication supabase_realtime add table public.user_notifications;
  end if;
end $$;
