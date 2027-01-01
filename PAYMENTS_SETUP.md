# إعداد الدفع عبر Chargily Pay

هذا التكامل يعمل عبر Supabase Edge Functions ولا يضع مفاتيح الدفع في المتصفح أو مستودع GitHub.

## الحالة الحالية

- `chargily-create-checkout`: ينشئ Checkout للمستخدم المسجل.
- `chargily-webhook`: يتحقق من ترويسة `Signature` باستخدام HMAC-SHA256 ثم يعالج الحدث.
- تفعيل الاشتراك وتغيير حصة المشاريع يتمان داخل معاملة قاعدة بيانات بعد تأكيد الدفع.
- الأحداث المدعومة: `checkout.paid`, `checkout.failed`, `checkout.canceled`, `checkout.expired`.
- وضع التشغيل الافتراضي في الكود هو `test`.
- أسعار الخطط المدفوعة لم تحدد بعد؛ لن يظهر زر دفع فعال قبل تحديد سعر الخطة من لوحة الإدارة.

## متغيرات البيئة المطلوبة

أضف القيم التالية في Supabase Dashboard → Edge Functions → Secrets:

| الاسم | القيمة |
| --- | --- |
| `CHARGILY_SECRET_KEY` | مفتاح API السري من حساب Chargily في وضع الاختبار |
| `CHARGILY_MODE` | `test` |
| `APP_BASE_URL` | أصل الموقع المنشور، دون مسار فرعي أو شرطة أخيرة |
| `APP_ALLOWED_ORIGINS` | اختياري: أصول المواقع المسموح لها باستدعاء وظيفة الدفع، مفصولة بفواصل |

لا تنشئ متغيراً باسم يبدأ بـ `SUPABASE_`؛ هذه بادئة محجوزة لمتغيرات Supabase المدمجة. استخدم مفتاح Supabase السري المدمج داخل Edge Functions فقط.

## عنوان Webhook

سجّل هذا العنوان في لوحة Chargily إذا كانت لوحة حسابك تتطلب إدخاله يدوياً:

`https://idfoizadvxuxfwqfbuby.supabase.co/functions/v1/chargily-webhook`

يجب أن يرسل المزود ترويسة `Signature` وجسم الحدث الأصلي. لا تحوّل جسم الطلب إلى JSON ثم تعيد تسلسله قبل التحقق من التوقيع.

## خطوات اختبار آمنة

1. أكمل إعداد حساب Chargily وفعّل مفاتيح Sandbox.
2. أضف الأسرار أعلاه في Supabase، ولا ترسل المفتاح السري عبر المحادثة أو GitHub.
3. حدّد سعراً تجريبياً لخطة Pro أو Business من لوحة الإدارة.
4. استخدم حساب مستخدم تجريبي لبدء Checkout.
5. أكمل عملية الاختبار من صفحة Chargily Sandbox.
6. تحقق من وصول Webhook، ومن ظهور العملية بحالة مدفوعة، ومن تحديث الخطة والحصة.
7. أعد اختبار الفشل والإلغاء وانتهاء صلاحية Checkout.
8. لا تحوّل `CHARGILY_MODE` إلى `live` قبل اعتماد حساب التاجر واختبار دورة الدفع كاملة.

## ملاحظات أمان

- رابط النجاح ليس إثبات دفع.
- لا يُسمح للعميل بتحديث حالة عملية الدفع أو تفعيل اشتراكه بنفسه.
- يرفض معالج قاعدة البيانات المبلغ غير المطابق، ويمنع معالجة الحدث المكرر.
- لا تضع مفاتيح API أو ملفات `.env` في المستودع.
- لم يتم نشر واجهة الموقع على Netlify ضمن هذا العمل.


## Administrator payment management

The administrator panel includes a payment-management section with status filtering and summary totals. It displays the customer email/name, plan, amount in DZD, provider, payment status, creation date, and confirmed payment date. It does not expose checkout URLs, provider checkout identifiers, signatures, or API secrets.

The frontend calls `public.admin_list_subscription_payments(p_status, p_limit)`. The function:
- Requires a signed-in user whose `profiles.role` is `admin`.
- Accepts only `all`, `pending`, `paid`, `failed`, `canceled`, or `expired`.
- Caps the visible list at 200 rows (the dashboard requests 100).
- Returns aggregate counts and the total amount of confirmed payments across all records.
- Is executable by `authenticated` because the administrator UI calls it; the function enforces the administrator check internally. It is revoked from `anon` and `public`.

The `subscription_payments` table has RLS enabled and a SELECT policy limiting ordinary authenticated users to their own payment rows. The administrator RPC is a separate, guarded path.

Verification performed:
- Confirmed RLS is enabled and the owner-only SELECT policy exists.
- Confirmed anonymous execution is denied.
- Confirmed a non-administrator authenticated identity receives SQLSTATE `42501` (Administrator access required).
- Confirmed the payment table currently contains no transaction rows; no live or test payment was initiated.
