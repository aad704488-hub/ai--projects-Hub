# AI Projects Hub

لوحة عربية متجاوبة لإدارة المشاريع الرقمية، مبنية باستخدام HTML وCSS وJavaScript.

## المزايا
- إدارة المشاريع: الإضافة والتعديل والحذف والتصنيف والحالة والأولوية ونسبة الإنجاز.
- المهام الفرعية، المواعيد النهائية، التنبيهات، والروابط.
- البحث والتصفية والتقارير والإحصائيات.
- نسخ احتياطي JSON بالاستيراد والتصدير.
- تخزين محلي في المتصفح.
- مزامنة المشاريع يدوياً وتلقائياً عند عودة الاتصال، مع تحديثات فورية عبر Supabase Realtime بين جلسات المستخدم نفسه.
- تعارضات الإصدارات تُعرض للمستخدم للاختيار بين النسخة المحلية والسحابية بدلاً من الكتابة فوق تعديل أحدث بصمت.
- بث تغييرات المشاريع مفعّل في `supabase_realtime` مع بقاء RLS وسياسات ملكية الصفوف هي حدّ الوصول.
- واجهة تسجيل دخول وإنشاء حساب عبر Supabase.
- إعدادات الحساب: الاسم الظاهر، تحديث البريد، تغيير كلمة المرور، وطلب رابط الاستعادة.
- ملف شخصي لكل مستخدم مع دور افتراضي وصلاحيات محمية في قاعدة البيانات.
- مرفقات خاصة لكل مشروع عبر Supabase Storage، بروابط مؤقتة وحد أقصى 10 MB للملف.
- لوحة إدارة حسابات محمية بإجراءات RPC داخل قاعدة البيانات، لعرض المستخدمين وتعديل أدوارهم.
- سجل إداري لأنشطة المشاريع عبر الحسابات، مع تصفية حسب نوع العملية وتصدير CSV.
- واجهة عربية RTL متجاوبة.

## فحص سلامة الملفات قبل الاختبار

- يتضمن المستودع فحصاً آلياً دون أي مكتبات خارجية للتحقق من سلامة صياغة JavaScript، وعدم تكرار معرّفات HTML، ووجود عناصر الواجهة الأساسية، وإعداد Supabase غير المميز، وملفات الترحيل الأمنية.
- من مجلد المشروع شغّل: `node scripts/smoke-check.mjs`.
- يُشغّل GitHub Actions الفحص تلقائياً عند كل push أو pull request، ويمكن تشغيله يدوياً من تبويب Actions عبر `workflow_dispatch`.
- هذا الفحص ساكن ولا يغني عن اختبار تسجيل الدخول والمزامنة والمرفقات بين جلستين حقيقيتين.

## إعداد Supabase
1. أنشئ مشروع Supabase.
2. افتح SQL Editor ونفّذ الملف `supabase/schema.sql` كاملاً.
3. حدّث `supabase-config.js` بعنوان Project URL ومفتاح Publishable للمشروع نفسه.
4. اختبر إنشاء حساب جديد، تأكيد البريد إذا كان مطلوباً، تسجيل الدخول، وحفظ مشروع.
5. اختبر إعدادات الحساب.
6. بعد إنشاء حسابك وتأكيده، عيّنه مديراً يدوياً من SQL Editor باستخدام تعليمات `SUPABASE_SETUP.md`.
7. أعد تنفيذ `supabase/schema.sql` المحدّث لتفعيل وظائف إدارة المستخدمين ومرفقات Storage.
8. سجّل الدخول، ثم استخدم زر 📎 في بطاقة المشروع لإدارة مرفقاته.

**الأمان:** أدوار المستخدمين لا يمكن تعديلها من الواجهة. الدور الافتراضي هو `user`. ترقية حساب إلى `admin` تتطلب إجراءً يدوياً موثوقاً من مسؤول قاعدة البيانات. لا تضع مفاتيح `secret` أو `service_role` في ملفات الواجهة أو GitHub.

## التشغيل والنشر
افتح `index.html` في متصفح حديث. التخزين المحلي يعمل دون إعداد Supabase. الموقع غير منشور؛ لا تنفّذ نشر Netlify إلا بعد اكتمال الاختبارات والموافقة.

## التقنية
HTML5 · CSS3 · Vanilla JavaScript · Local Storage · Supabase JS v2

## التحديث الفوري لسجل النشاط

- يُحدّث سجل نشاط الحساب تلقائياً عند تسجيل عملية جديدة، مع إعادة تحميل مجمّعة قصيرة لتفادي تكرار الطلبات.
- اشتراك Realtime مقيّد بمعرّف المستخدم الحالي، وتبقى سياسات RLS في `activity_logs` مسؤولة عن عزل البيانات.
- لتفعيل البث في قاعدة بيانات قائمة، نفّذ الترحيل `supabase/migrations/20270102040000_enable_account_activity_realtime.sql` من SQL Editor بعد التأكد من وجود جدول `public.activity_logs` وسياسة القراءة الخاصة بمالك السجل.
- عند تعذّر الاتصال الفوري يظل زر تحديث السجل والتصدير CSV متاحين.

## مركز الإشعارات

- مركز إشعارات خاص بكل مستخدم مع عداد غير المقروء وتحديث فوري عبر Supabase Realtime.
- إشعارات تلقائية لتغييرات حالة الحساب والاشتراك وحصة المشاريع.
- يستطيع المدير إرسال إعلان لحساب محدد أو لجميع المستخدمين النشطين.
- تفاصيل التنفيذ والأمان: `docs/notification-center.md`.
- يلزم اختبار حساب مستخدم وحساب مدير قبل التشغيل العام.

## نظام الدعم الفني والتذاكر

- إنشاء تذكرة وتصنيفها وتحديد أولويتها ومتابعة الردود.
- لوحة المدير لعرض التذاكر وتصفيتها والرد وتغيير الحالة والأولوية.
- إشعارات للمستخدم عند رد الإدارة أو تغيير الحالة.
- سياسات RLS لعزل بيانات التذاكر والرسائل بين المستخدمين.
- التفاصيل: `docs/support-tickets.md`.

## مركز الأمان والجلسات

- المستخدم يستطيع عرض جلساته المسجلة وإنهاء الجلسات الأخرى مع إبقاء الجلسة الحالية.
- المدير يستطيع مراجعة سجلات الجلسات وأحداث Auth المحفوظة.
- البيانات الحساسة تُقرأ عبر دوال قاعدة بيانات محمية؛ لا تُعرض مفاتيح أو رموز الجلسات.
- لتسجيل أحداث Auth في قاعدة البيانات: Authentication → Audit Logs → تفعيل Write audit logs to the database.
- تُحتسب أحداث الفشل الصريحة فقط ضمن أحدث 100 حدث Auth؛ لا يُستنتج فشل تسجيل الدخول من مجرد وجود حدث login.
- التفاصيل: `docs/security-sessions.md`.

## المصادقة الثنائية (MFA)

- إعداد اختياري لعامل TOTP باستخدام تطبيق مصادقة، مع QR ومفتاح إعداد يدوي وتأكيد الرمز.
- عرض مستوى AAL للجلسة والعوامل المسجلة، وإزالة العامل بعد تحقق إضافي.
- لوحة المدير تعرض حالة عوامل MFA من دون قراءة أسرار TOTP أو مفاتيح QR.
- عند تسجيل الدخول، تُطلب خطوة TOTP للحسابات التي لديها عامل موثّق. لم يُفرض AAL2 بعد على RPC/RLS؛ راجع خطة الإطلاق الآمن في `docs/mfa-security.md`.
- TOTP متاح مجاناً في مشاريع Supabase وفق دليل Supabase الرسمي.
- التفاصيل: `docs/mfa-security.md`.

## مراجعة أمان وأداء قاعدة البيانات

- إضافة فهارس لأعمدة المفاتيح الخارجية التي كشفها Supabase Performance Advisor.
- تم التحقق من وجود الفهارس التسعة، واختفاء تنبيه المفاتيح الخارجية غير المفهرسة.
- نقل تنفيذ دوال الإدارة الـ13 ذات الامتيازات إلى مخطط `private`، مع إبقاء أسماء RPC العامة ومعاملاتها متوافقة مع التطبيق.
- أصبحت واجهات RPC العامة `SECURITY INVOKER`، بينما بقيت التطبيقات الداخلية محمية بفحوص المدير النشط و`search_path` ثابت.
- اختفت تحذيرات `authenticated_security_definer_function_executable` الـ13 من Security Advisor بعد النقل.
- بقي تنبيه حماية كلمات المرور المسرّبة بحاجة إلى تفعيل يدوي من إعدادات Supabase Auth.
- التفاصيل وخطة المعالجة: `docs/database-security-performance-review.md`.

## تحصين صلاحيات الإدارة

- جميع دوال الإدارة الـ13 تشترط أن يكون الحساب مديراً ونشطاً.
- منع تخفيض رتبة آخر مدير نشط، مع فحص آمن للحسابات الموقوفة.
- منع تنفيذ دوال الإدارة بواسطة `anon` و`PUBLIC`، مع إبقاء استدعاء المدير المسجل ضرورياً للوحة التحكم.
- Migration الأساسي: `supabase/migrations/20270102000500_harden_admin_rpc_authorization.sql`.
- Migration نقل التنفيذ إلى المخطط الخاص: `supabase/migrations/20270102000600_move_admin_rpc_implementations_private.sql`.
- التفاصيل ونتائج التحقق: `docs/database-security-performance-review.md`.

## النسخ السحابية السابقة للمشاريع

- تحفظ قاعدة البيانات لقطة تلقائية من بيانات المشروع السابقة قبل كل تعديل سحابي أو نقل إلى سلة المحذوفات أو استعادة.
- تحتفظ المنصة بآخر 20 لقطة لكل مستخدم ولكل مشروع، وتحذف الأقدم تلقائياً عند تجاوز الحد.
- جدول `public.project_backups` محمي بـRLS؛ يستطيع المستخدم النشط قراءة نسخ مشاريعه فقط، ولا يملك العميل صلاحية إدراج النسخ أو تعديلها أو حذفها مباشرة.
- تُلتقط النسخ بواسطة trigger داخل قاعدة البيانات، لذلك لا تعتمد على بقاء المتصفح مفتوحاً أثناء عملية التحديث.
- Migration إنشاء النسخ: `supabase/migrations/20270102010000_add_project_version_backups.sql`.
- Migration تحصين صلاحيات الجدول: `supabase/migrations/20270102012000_lock_down_project_backup_access.sql`.
- تتوفر داخل بطاقة المشروع أيقونة «النسخ السابقة» لعرض النسخ ومعاينتها واستعادة نسخة محددة بعد تأكيد المستخدم.
- الاستعادة مشروطة بمطابقة إصدار صف المشروع الحالي؛ إذا وقع تعديل متزامن تُرفض العملية بدلاً من الكتابة فوقه. تحفظ قاعدة البيانات الحالة الحالية تلقائياً قبل الاستعادة.


## مركز مساحة الملفات السحابية

- يعرض إعدادات الحساب ملخصاً لعدد الملفات وحجمها الإجمالي المحفوظ في بيانات المشاريع.
- الحد التطبيقي الحالي 100 MB لكل حساب، مع حد 10 MB للملف و10 ملفات للمشروع.
- تبقى الملفات في bucket خاص `project-attachments`، وتُفتح بروابط موقعة قصيرة الصلاحية؛ لا تُنشأ روابط عامة.
- يستطيع المستخدم إدارة مرفقات كل مشروع من زر 📎: إضافة ملفات أو فتحها أو إزالتها. يُحدّث الملخص بعد حفظ التغييرات.
- هذا الحد تنظيمي داخل واجهة التطبيق وليس قياساً لاستهلاك التخزين الفعلي على مستوى مشروع Supabase.


## سلة مرفقات المشاريع

- إزالة المرفق من نافذة المشروع تنقله إلى سلة الملفات بدلاً من حذفه مباشرة من Supabase Storage.
- يمكن استعادة الملف إلى المشروع الأصلي أو حذفه نهائياً بعد تأكيد صريح.
- سجلات السلة معزولة بسياسات RLS لكل مستخدم، ومسارات التخزين مقيدة بمعرّف الحساب والمشروع.
- الملفات في السلة تظل محتسبة ضمن حد 100 MB حتى الحذف النهائي.
- لا توجد حالياً عملية حذف تلقائي بعد مدة؛ الحذف النهائي يدوي حتى لا تُفقد ملفات المستخدم دون علمه.


### Account activity center

- The account activity panel loads up to 500 recent project events and supports filtering by event type and searching by project name.
- The currently filtered results can be exported as a UTF-8 CSV file for local recordkeeping.
- The activity feed uses the existing owner-scoped `activity_logs` table; no additional activity table or database permissions were introduced.


### Administrative security hardening

- `admin_account_events` now has an explicit RLS SELECT policy for active administrators only.
- Direct table access is revoked from `anon`; authenticated users receive SELECT only, with RLS enforcing administrator role and active account status. Writes remain reserved for trusted server-side functions.
- The administrative account-event listing and account-status changes continue to use guarded SECURITY DEFINER functions.
- Supabase Auth leaked-password protection remains a dashboard-level setting and must be enabled in Authentication security settings; it was not changed by this migration.


### Administrative cloud activity monitor

- The administrator dashboard includes aggregate cloud-activity indicators: active accounts, active and deleted cloud projects, project updates in the last 24 hours, accounts with updates in the last 15 minutes, and accounts whose active projects have not changed for 24 hours.
- The report intentionally excludes project payloads, project names, email addresses, and per-user rows.
- The RPC implementation lives in the non-exposed `private` schema, checks that the caller is an active administrator, and exposes only a guarded `public.admin_sync_health_overview()` wrapper.
- “Recent update” metrics are based on server-side `projects.updated_at`; they indicate cloud row activity, not proof that a particular device is currently online.


### Account-wide cloud backups

- Authenticated users can create full account snapshots from the cloud; snapshots include active and soft-deleted project rows.
- Each account retains up to 10 manual, 14 daily, and 8 weekly snapshots. Users can list only their own snapshots; writes and restores run through guarded RPCs.
- Restore is atomic and checks a server-generated state token immediately before applying changes. If cloud project data changed after the restore preview, the operation aborts rather than overwriting newer work.
- Projects absent from the selected snapshot are moved to the recycle bin; current rows are automatically captured by the existing project-version backup trigger before changes.
- Project attachment metadata and storage paths are preserved in the snapshot. Binary attachment objects remain in the account's private Storage bucket and are not duplicated by this database snapshot.

- Optional daily and weekly schedules are user-controlled. Supabase pg_cron checks opted-in active accounts daily at 02:15 UTC (03:15 Algeria time); weekly snapshots are created on Sundays.
- Retention is 14 daily, 8 weekly, and 10 manual snapshots per account. The scheduler is database-side and does not require publishing the frontend or exposing service-role credentials.

- Each account backup stores a server-generated MD5 integrity fingerprint and measured JSONB size. Before restore, the database recomputes both and rejects a damaged or inconsistent snapshot.
- The account backup center offers an explicit integrity check and a private owner-scoped event history for creation, verification, and restore outcomes. The audit table is read-only to authenticated clients; writes are performed by guarded database functions.

- Account backups support selective one-project recovery. The owner lists projects in a selected snapshot, previews one project, then restores only that row after integrity, optimistic cloud-state, ownership, and active-project quota checks. Other project rows are left untouched.


## سجل قياسات استجابة المزامنة

- يسجل المتصفح زمن الذهاب والإياب عند نجاح استعلام مؤشرات الصحة، ويعرض آخر 10 قياسات ومتوسطها واتجاهها التقريبي.
- يحتفظ السجل بحد أقصى 60 قياساً محلياً في متصفح المدير، ولا يرسل هذه القياسات إلى Supabase أو يشاركها بين الأجهزة والمتصفحات.
- مقارنة الاتجاه وصفية وليست إنذار توافر أو قياساً خالصاً لأداء قاعدة البيانات؛ قد تتأثر بالشبكة والجهاز وحجم الاستجابة.
- لا تُسجل قياسات عند فشل طلب الصحة، ولا تُخزن بيانات الحسابات أو المشاريع ضمن سجل الأداء.
- يستطيع المدير تصدير القياسات المحلية المتاحة إلى CSV لتحليلها خارج التطبيق؛ التصدير لا يرفع الملف إلى الخادم.

## تنبيه البطء المستمر

- يسجل النظام محلياً انتقال الحالة إلى البطء المستمر ثم عودة الأداء، دون إنشاء حدث متكرر في كل تحديث.
- يحتفظ بآخر 30 حدثاً ويتيح عرضها وتصديرها إلى CSV منفصل. يبدأ السجل من وقت تفعيل هذه الميزة ولا يعيد بناء أحداث تاريخية سابقة.

- لا يصدر التنبيه قبل توفر 9 قياسات ناجحة؛ يقارن آخر 3 قياسات بمتوسط القياسات الست السابقة.
- يظهر تحذير فقط إذا كانت القياسات الثلاث الأخيرة مرتفعة كلّها، وكان متوسطها أعلى من الأكبر بين 800 ms و1.75 مرة من خط الأساس.
- هذه عتبات تشغيلية أولية لتقليل الإنذارات الكاذبة، وليست معيار SLA أو تشخيصاً لسبب البطء. يمكن أن تتأثر بالاتصال والجهاز.
- يبقى التحليل محلياً في متصفح المدير ولا يرسل سجل القياسات إلى الخادم.

## قياس استجابة لوحة مراقبة المزامنة

- تعرض لوحة المدير زمن الذهاب والإياب لاستعلام `admin_sync_health_overview` بالمللي ثانية.
- القياس يشمل زمن الشبكة ومعالجة الاستعلام ونقل النتيجة إلى المتصفح؛ ولا يمثل قياساً خالصاً لزمن قاعدة البيانات أو فحصاً عاماً لتوفر Supabase.
- يُعاد القياس عند كل تحديث يدوي أو تلقائي لمؤشرات الصحة، وتظهر حالة واضحة عند فشل الطلب.

## مؤشرات تشخيص اتصال المزامنة

- تعرض واجهة حالة المزامنة عداد محاولات إعادة اتصال Realtime، ومدة الانقطاع الجاري أو الأخير، وزمن آخر فحص اتساق، والوقت المنقضي منذ آخر تغير في حالة الاتصال.
- تُحسب المدد داخل المتصفح باستخدام ساعة الأداء، وتُعرض كتشخيص تشغيلي لا كقياس لخدمة Supabase وحدها.
- المؤشرات مؤقتة ومحلية في الذاكرة؛ لا تُرسل إلى Supabase ولا تتضمن معرفات المستخدمين أو محتوى المشاريع.

## التعافي الذاتي للمزامنة

- يعمل مراقب محلي كل 15 ثانية أثناء اتصال الحساب وظهور الصفحة، ويتوقف عند تسجيل الخروج أو تبديل الحساب.
- يعيد إنشاء مؤقت فحص الاتساق إذا فُقد، مع الاحتفاظ بعدادات الإخفاقات وسجل الحالة السابق.
- يجدول إعادة اتصال Realtime عند غياب القناة وعدم وجود محاولة اتصال مجدولة.
- لا يبدأ فحصاً متزامناً إذا كان فحص سابق جارياً، ولا يعمل أثناء استعادة الأرشيف أو عند عدم الاتصال أو إخفاء الصفحة.
- يسجل إجراء التعافي عند تغير الحالة فقط لتقليل تكرار أحداث السجل.

## تنبيه فشل فحص الاتساق المستمر

- يعرض مركز حالة المزامنة تنبيهاً واضحاً بعد 3 إخفاقات متتالية في فحص الاتساق السحابي.
- يوضح التنبيه أن التعديلات المحلية تبقى محفوظة، ولا ينفذ استبدالاً تلقائياً لبيانات السحابة.
- يختفي التنبيه بعد نجاح فحص الاتساق، وتُعاد تهيئة عدادات الفشل عند بدء مراقبة حساب جديد لمنع انتقال حالة حساب إلى آخر.
- التنبيه محلي داخل واجهة الحساب؛ لا يرسل بريداً أو إشعاراً خارجياً.

## مركز مراقبة المزامنة الذكي

- سجل سحابي خاص بكل حساب لأحداث نجاح المزامنة وفشلها وتعارض الإصدارات وانقطاع الاتصال وعودته.
- تحديث تلقائي عبر Supabase Realtime مع زر تحديث يدوي عند تعذّر البث.
- سياسات RLS تمنع قراءة أحداث حساب آخر أو إدخال أحداث باسم مستخدم آخر؛ ولا تُسجل أسماء المشاريع أو محتوياتها أو بيانات الجهاز.
- يحتفظ التطبيق بآخر 50 حدثاً في العرض، ويحذف الأحداث الأقدم من 100 لكل حساب عند تسجيل حدث جديد.
- حالة الاتصال تعكس اتصال المتصفح فقط، ولا تدّعي أن جهازاً آخر متصل أو نشط.


## نبض الأجهزة والجلسات

- كل تبويب متصفح يحصل على معرّف جلسة عشوائياً محفوظاً في sessionStorage؛ لا نجمع عنوان IP أو User-Agent أو بصمة الجهاز.
- يرسل المتصفح نبضاً كل 30 ثانية أثناء ظهوره واتصاله بالإنترنت، ويعرض الجلسة نشطة إذا وصل نبض خلال آخر 90 ثانية ولم تسجل خروجاً.
- يعرض الحساب آخر 20 جلسة، وتُحذف السجلات الأقدم من 30 يوماً عند وصول نبض جديد.
- تسجيل الخروج يضع علامة انتهاء على الجلسة الحالية. إغلاق المتصفح المفاجئ يظهر كجلسة غير نشطة بعد انتهاء مهلة النبض.
- كل السجلات محمية بسياسات RLS على مستوى الحساب، ولا تُعرض للمديرين كقائمة أجهزة للمستخدمين.


## تقرير تشخيص المزامنة الموحد

- يستطيع المدير إنشاء تقرير JSON محلي يجمع حالة الشبكة وRealtime ومحاولات إعادة الاتصال ومدد الانقطاع وحالة فحص الاتساق وعدد الإخفاقات والتعارضات.
- يتضمن التقرير آخر 10 قياسات استجابة محلية ومتوسطها وحالة تنبيه البطء وسجل انتقالات التنبيه المتاح على هذا المتصفح.
- تصنيف التشخيص يقتصر على المؤشرات الموجودة فعلياً: الشبكة وRealtime وفحص الاتساق والتعارضات المحلية المحفوظة. لا يدّعي التقرير اكتشاف تعارضات غير مسجلة.
- لا يتضمن أسماء المشاريع أو محتوياتها أو نسخها المحلية/السحابية، ولا يضمّن تفاصيل التعارضات. لا تُرفع البيانات إلى Supabase؛ يُنشأ ملف `ai-projects-hub-sync-diagnostics.json` عند طلب المدير فقط.
- السجل المحلي يخص المتصفح والحساب الجاري وقت إنشاء التقرير، وقد لا يحتوي على أحداث الأجهزة أو المتصفحات الأخرى.


## الاتجاه الزمني لأعطال المزامنة

- يحتفظ المتصفح بآخر 30 عينة من المؤشرات المجمّعة التي تصل إلى لوحة المدير: عدد الأحداث والإخفاقات والتعارضات والحسابات ذات المشاريع القديمة.
- تعرض اللوحة فرق العينة الأحدث عن السابقة ونسبة الإخفاق من الأحداث في كل عينة. هذه مقارنة بين لقطات مؤشرات نافذة 24 ساعة وليست سلسلة أحداث لحظية أو مقارنة يومية مستقلة.
- التخزين محلي في المتصفح ولا يحتوي على معرفات حسابات أو أسماء أو محتويات مشاريع، ويُضمّن ملخصه في تقرير التشخيص JSON.
- يبدأ السجل عند تفعيل الميزة، ويقتصر على 30 عينة؛ لذلك لا يمثل تاريخاً سابقاً غير متوفر ولا يُرسل إلى Supabase.


## كشف التدهور التدريجي للمزامنة

- يحلل المتصفح آخر 5 عينات مجمّعة على الأقل: العينتان الأقدم تشكلان خط الأساس، وآخر 3 عينات تختبر استمرار الارتفاع.
- لا يصدر تحذيراً من عينة واحدة؛ يشترط بقاء الإخفاقات أو التعارضات أو الحسابات ذات المشاريع القديمة فوق خط الأساس في العينات الثلاث الأخيرة، مع حد زيادة أدنى، أو ارتفاع نسبة الإخفاق في العينات الثلاث بما لا يقل عن 5 نقاط مئوية و1.5 مرة من خط الأساس.
- تتغير الحالة إلى «تدهور مستمر» عند تحقق شرط واحد على الأقل، وتعود إلى «طبيعي» عند زوال الشروط. يُسجل انتقال الحالة فقط، بحد أقصى 30 انتقالاً محلياً.
- المقاييس مستمدة من لقطات نافذة 24 ساعة وليست أحداثاً مستقلة أو سجلاً يومياً؛ لذلك فالنتيجة إنذار مبكر إرشادي وليست إثباتاً لسبب العطل أو قياس SLA.
- السجل والحسابات المرجعية محلية في متصفح المدير، ولا تُرسل إلى Supabase. لا يحفظ النظام أسماء الحسابات أو المشاريع أو محتوياتها، ويضيف ملخص الحالة وسجل الانتقالات إلى تقرير التشخيص JSON.
