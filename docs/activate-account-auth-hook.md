# تفعيل منع تسجيل دخول الحسابات الموقوفة

أُنشئت الدالة `public.enforce_active_account_access(event jsonb)` في Supabase، وتم منح تنفيذها إلى دور `supabase_auth_admin` فقط. لا يمكن لـ `anon` أو `authenticated` تنفيذها مباشرة.

## خطوة التفعيل في لوحة Supabase
1. افتح مشروع Supabase.
2. انتقل إلى **Authentication → Hooks**.
3. أضف **Custom Access Token Hook**.
4. اختر مصدر Postgres function ثم الدالة `public.enforce_active_account_access`.
5. احفظ الإعداد.

بعد تفعيلها، يتحقق Supabase من حالة الحساب قبل إصدار رمز وصول جديد. الحساب الموقوف لن يحصل على رمز وصول جديد، بينما تمنع سياسات RLS الوصول إلى بيانات المشاريع حتى قبل تفعيل الـ Hook.

## ملاحظة
الـ Hook لا يسحب فوراً رموز JWT التي صدرت سابقاً. سياسات RLS المطبقة على جدول المشاريع هي طبقة الحماية الفورية لعمليات قاعدة البيانات. لا تستخدم مفتاح service-role أو secret key في المتصفح.
