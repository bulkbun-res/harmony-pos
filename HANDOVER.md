# HANDOVER — BulkBun POS

> **آخر تحديث:** 2026-12-08
> **الغرض:** نقل السياق كامل لأي agent جديد. اقرأ الملف ده الأول قبل أي حاجة.

---

## 0. في 30 ثانية

نظام كاشير (POS) لمطعم ساندوتشات مصري اسمه **Bulk Bun**. شغال على **Cloudflare Workers + D1**،
واجهته **TanStack Start (React 19 + Vite)**. فيه **3 قنوات بيع**: كاشير/تيك أواي، ترابيزات،
وطلبات (Talabat). وفيه **منيو إلكتروني** للعملاء بلينك عام، وكودات خصم، ودفع بتحويل (إنستا/فودافون)
مع رفع إيصال.

**المطعم شغال فعليًا على النظام ده دلوقتي** — كل تعديل بيأثر على شغل حقيقي وفلوس.

| | |
|---|---|
| الإنتاج | `https://bulkbun.bulkbun-res.workers.dev` |
| المنيو للعملاء | `https://bulkbun.bulkbun-res.workers.dev/menu` |
| لينك قصير | `https://is.gd/bulkbun` |
| آخر نشر | نسخة `39dc3a8c` — 2026-12-03 |
| الفرع | `feat/3-channels` (مش `master`) |

---

## 1. البنية التحتية

| | |
|---|---|
| Cloudflare Account | `6500f52866c461377c9add33f958418c` |
| Worker (إنتاج) | `bulkbun` |
| Worker (staging) | `bulkbun-staging` (آخر نشر 2026-09-02 — قديم جدًا) |
| D1 (إنتاج) | `f2b5207f-f98e-42e2-bd3b-c35feda750b0` = `bulkbun-db` |
| D1 (staging) | `1bc12385-f812-4c6e-a9f7-ed27939f2985` = `bulkbun-staging-db` |
| Pages | مشروع `bulkbun` موجود بس **صفر deployments** — ميت، متستخدمهوش |
| R2 | **مش مفعّل** على الحساب (مفيش تخزين صور خاص بينا) |
| Domain | **مفيش أي zone** على الحساب |
| Secrets على الـ Worker | **مفيش** — مفيش env vars خالص |

### المفاتيح — فين؟
كلها في `BBun/bulkbun.txt` (ونسخة في `BBun/bulkbun/bulkbun.txt`):
- Cloudflare API token `cfat_…` (صلاحيات كاملة على كل الموارد)
- GitHub PAT `ghp_…` (صلاحيات كاملة على حساب `bulkbun-res`)
- ImgBB API key `78fd75fc…` — **وموجود hardcoded في الكود** (`settings.tsx` و`imgbb.ts`)
- بيانات R2 (ميتة — R2 مش مفعّل) · إيميل/باسورد outlook

**مهم:** باسورد الأدمن على الإنتاج كان `admin123` (SHA-256 + ملح `bulkbunsalt_<username>`).
اتأكد قبل ما تفترض إنه اتغير.

### حسابات المستخدمين (3)
`admin` (مدير) · `hana omar` (كاشير، نشطة) · `taher m` (كاشير، مجمّدة).
الجلسة: كوكي `bulkbun_session` = `session_token` في جدول `users` (نص صريح، 7 أيام).

---

## 2. الكود والنشر — **اقرأ ده بعناية**

### الريبو
```
github.com/bulkbun-res/harmony-pos   (عام/Public!)
الفرع: feat/3-channels
```
نسخة الشغل على السيرفر: `/home/ubuntu/projects/BulkBun/work/harmony-pos`

**الريبو `bulkbun-res/bulkbun` القديم (React app) اتحذف من GitHub** — الموجود منه محليًا في
`/home/ubuntu/projects/BulkBun/BulkBun/BBun/BulkBun/` وميت تمامًا (الـ D1 بتاعه مش موجود).

### مسار النشر (إجباري — الجهاز ضعيف)
```
1. عدّل الكود → git commit → git push origin feat/3-channels
2. GitHub Actions (.github/workflows/ci.yml) بيعمل:
      npm ci → build → tsc --noEmit → tar .output + .wrangler → artifact "deploy-output"
3. نزّل الـ artifact، فكّه، ثم:
      cd deploy_root && wrangler deploy
```

### ⚠️ الفخ اللي وقعت فيه مرتين
```bash
# غلط — بيرجع أقدم artifact مش أحدث واحد:
curl ".../actions/artifacts?per_page=1"

# صح — رتّب بـ created_at:
python3 -c "
import sys,json
a=[x for x in json.load(sys.stdin)['artifacts'] if x['name']=='deploy-output' and not x['expired']]
a.sort(key=lambda x:x['created_at'], reverse=True); print(a[0]['id'])"
```
**دايمًا اتأكد إن الصور/الملفات الجديدة موجودة في `deploy_root/.output/public/assets/` قبل الـ deploy.**

### أوامر مساعدة
```bash
export CLOUDFLARE_API_TOKEN="cfat_…" CLOUDFLARE_ACCOUNT_ID="6500f52866c461377c9add33f958418c"
wrangler=/home/ubuntu/.npm/_npx/32026684e21afda6/node_modules/.bin/wrangler
npx wrangler d1 execute bulkbun-db --remote --file=db/migrations/XXXX.sql
```

---

## 3. قيود الجهاز (من AGENTS.md — مهمة)

- 954MB RAM + swap، 2 vCPU (≈0.25 نواة)، المتاح فعليًا 250–350MB
- **ممنوع محليًا:** `vite build`, `wrangler dev`, `next build`, docker, playwright, أي watch
- **أي build/test تقيل → GitHub Actions**
- `tsc --noEmit` على المشروع ده **بيعلّق** على الجهاز (جرّبته أكتر من 10 دقايق) — خليه في CI بس

---

## 4. خريطة الكود

```
src/
├── routes/
│   ├── index.tsx        ← شاشة الكاشير (3 قنوات + الترابيزات + الدفع)
│   ├── layout.tsx       ← مصمم شكل المنيو
│   ├── menu.tsx         ← المنيو العام للعملاء (برومو + دفع + إيصال)
│   ├── online.tsx       ← شاشة الكاشير للطلبات الأونلاين (تحقق الدفع)
│   ├── orders.tsx       ← سجل الفواتير
│   ├── settings.tsx     ← الإعدادات (أصناف/مجموعات/قنوات/بروموهات)
│   ├── inventory.tsx    ← المخزن
│   ├── admin.index.tsx  ← لوحة الأدمن (تقارير القنوات)
│   └── __root.tsx, login.tsx, admin.login.tsx
├── lib/
│   ├── orders.functions.ts   ← ★ قلب المنظومة: إنشاء/دفع/ترابيزات/طلبات/تقارير
│   ├── orders-types.ts       ← DTO + Channel + priceLine + round2
│   ├── pos-store.tsx         ← حالة POS (المنيو/المخزن) — localStorage-first
│   ├── pos-types.ts          ← أنواع الواجهة
│   ├── online.functions.ts   ← placeOrder + إدارة أوردرات المنيو + الدفع
│   ├── online-schemas.ts     ← zod schemas + OnlineOrderRow/CustomerOrderView
│   ├── promo.functions.ts    ← إدارة البرومو (أدمن) + getActivePromos + checkPromo
│   ├── promo.server.ts       ← findValidPromo / explainPromoFailure (server-only)
│   ├── shift.functions.ts    ← فتح/تقفيل الوردية (فيه حاجز الترابيزات)
│   ├── admin.functions.ts    ← التقارير + النسخ الاحتياطي
│   ├── auth.server.ts        ← hashPassword / loginUser / getCurrentUser
│   ├── print-receipt.ts      ← طباعة 80mm
│   ├── menu-images.ts        ← مكتبة صور الكاشير (29 صورة، مفاتيح local:)
│   ├── online-menu-catalog.ts← ★ خريطة صور المنيو (SANDWICH_IMAGES_MAP + OTHER_ITEMS_MAP)
│   ├── imgbb.ts              ← رفع الصور + تصغيرها
│   └── dates.ts              ← cairoDateStr / business_date
├── integrations/d1/client.server.ts   ← getD1() + nextOrderNo()
└── assets/
    ├── menu/                     ← 29 صورة الكاشير (jpg/png)
    ├── online-menu/others/       ← صور المنيو الأصلية (webp)
    ├── online-menu/sandwiches/   ← 4 أنواع خبز × 14 ساندويتش (webp)
    ├── online-menu/drink-fixes/  ← صور أضفتها (فيه CREDITS.md بالتراخيص)
    └── online-menu/menu-2026-12/ ← 39 صورة جديدة من صاحب المحل (ديسمبر)
db/migrations/
├── 0001_channels.sql · 0001_backfill.sql · 0001_seed_tables.sql
├── 0002_line_modifiers.sql · 0003_business_date.sql · 0004_idempotency.sql
├── 0005_online_table_no.sql · 0006_promos.sql · 0007_online_payments.sql
```

---

## 5. قاعدة البيانات

### الجداول الحالية وأعدادها (2026-12-08)
```
orders              3032   ← ★ العمود الفقري (كل الفواتير)
order_lines         6182
counter_orders      2777   ← تفاصيل التيك أواي
table_orders         231   ← تفاصيل الترابيزات
talabat_orders        24   ← تفاصيل طلبات
tables                16   (10 نشطة)
talabat_settlements    0
shifts                98
online_orders         32   ← طلبات المنيو
promos                 1   (BULK10)
menu_snapshot          1
settings               3
users                  3
order_counters         1
order_seq              1   (للطلبات الأونلاين من 5001)
sales_orders        2186   ← قديم، مجمّد، للقراءة فقط
sales_order_items   4405   ← قديم، مجمّد
inventory_logs         2   ← ميت فعليًا
employees/attendance/salary_transactions/expenses = 0
```

### `orders` (العمود الفقري)
```sql
id, channel ('counter'|'table'|'talabat'), order_no, status ('open'|'paid'|'cancelled'),
subtotal, discount, service_rate, service, tax_rate, tax, total,
payment_method ('cash'|'visa'|'vodafone'|'instapay'),
paid_at, shift_id, user_id, user_name,
is_legacy (1 = من sales_orders), business_date (توقيت القاهرة),
idempotency_key, created_at, updated_at
```
- `orders_no_new_uq` = UNIQUE على `order_no` **للجديد بس** (`WHERE is_legacy=0`) — القديم فيه 259 تكرار
- `talabat` بيخزن `markup_pct` كـ snapshot على `talabat_orders`

### `online_orders` (طلبات المنيو)
```sql
id, token, order_no (من 5001), customer_name, customer_phone, items (JSON),
subtotal, discount, promo_code, total, table_no,
payment_method, paid_amount, paid_at,
payment_status ('unpaid'|'cod'|'pending_review'|'verified'|'rejected'),
receipt_url (ImgBB), verified_at, verified_by, reject_note,
status ('new'|'awaiting_customer'|'approved'|'preparing'|'ready'|'rejected'),
proposed_items/proposed_total/proposed_note/proposed_at,
created_at, updated_at
```

### `settings`
```
tables_service_pct = 0     ← نسبة خدمة الترابيزات
talabat_markup_pct = 24    ← زيادة أسعار طلبات (اتغيرت من 20 لـ 24)
tax_pct = 0
```

---

## 6. قواعد العمل (مهمة — دي اللي بتحدد الفلوس)

### التسعير
```
طلبات:   unit_price = round2(base × (1 + talabat_markup_pct/100))
ترابيزات: service = round2((subtotal − discount) × tables_service_pct/100)
الكل:     total = subtotal − discount + service + tax
```
- **الأسعار بتتحسب على السيرفر** من `menu_snapshot` — الواجهة بتبعت `itemId + qty + modifierIds` بس
- **مفيش تقريب** غير تنظيف الفلوت لمنزلتين
- الخدمة على الترابيزات **بس**، والزيادة على طلبات **بس** (`orders.functions.ts` → `priceLines`)

### تقفيل الوردية
```sql
نقد متوقع = افتتاحي + Σ(total) WHERE payment_method='cash' AND channel IN ('counter','table')
```
**ممنوع تقفيل الوردية لو فيه أي صف في `table_orders` فيه `closed_at IS NULL`.**
(طلبات مش بتدخل الدرج — بتيجي تحويل.)

### أرقام الفواتير
- كلها من `order_counters` (atomic `UPDATE … RETURNING next_no - 1`)
- القديمة 1001→2885 فيها تكرار · الجديدة من 3001 · الأونلاين من 5001 (جدول `order_seq`)

### التواريخ
`business_date` = تاريخ القاهرة (Africa/Cairo) وقت الإنشاء — عشان المحل بيقفل بعد منتصف الليل.
**متستخدمش `date(created_at)` في التقارير** — استخدم `business_date`.

---

## 7. منظومة الصور — 4 خطوات

### فين بتترفع؟
| المكان | إزاي | العدد الحالي |
|---|---|---|
| **مدموجة في الكود** `src/assets/…` | imports → Vite بيعمل hash → `/assets/x-HASH.jpg` | الأغلب (عبر `online-menu-catalog.ts`) |
| **مكتبة الكاشير** `local:key` | بتتحول لصور `src/assets/menu/` | أصناف كتير لسه `local:` |
| **ImgBB** | رفع من الإعدادات أو من المنيو → الرابط في `menu_snapshot`/`online_orders` | أوردرات + أصناف |

**مفيش R2 ولا تخزين خاص بينا.**

### ترتيب الحل (`resolveOnlineItemImage`)
```
1. SANDWICH_IMAGES_MAP[itemId]        ← ساندويتش بلصورة الخبز التفاعلية
2. OTHER_ITEMS_MAP[itemId]            ← ★ الخريطة اللي بتتحكم في كل حاجة تانية
3. item.image (local: أو http)        ← لو مش في الخريطة
4. categoryFallback(groupId/name)     ← مشروب/مكرونة/سلطة/بطاطس/ساندويتش
```
**عشان تبدّل صورة صنف: ضيف/عدّل مدخله في `OTHER_ITEMS_MAP`** — بيغلب أي `local:` أو ImgBB.

### قواعد التحقق اللي استخدمتها
- **حجم الصورة:** 800×800 مربع، JPEG q82 (≈60–90KB) — المنيو خفيف على الموبايل
- **دايمًا اقرأ الصورة بعينك** (`read` tool) قبل الربط — حصل مرتين إن اسم الملف مضلل
  (ملف اسمه Avocado طلع آيس كوفي، و`Iced Matcha` طلع صفحة كتاب أطفال)
- **افحص اللون السائد** كتحقق آلي (مانجو=أصفر، فراولة=أحمر…)
- التراخيص: صور Commons/Openverse مذكورة في `drink-fixes/CREDITS.md`
  (فيه CC BY / BY-SA محتاجة ذكر مصدر)

---

## 8. البرومو (شغال — ديسمبر)

- الإعدادات → تاب **«البروموهات 🎟️»** (أدمن): كود، %، يبدأ/ينتهي، حد استخدام اختياري
- التحقق والخصم **على السيرفر** (`placeOrder` → `findValidPromo`)
- `getActivePromosFn` (عام) بيرجع **النسبة والمدة بس، مش الكود**
- البانر في المنيو بعدّاد متزامن مع `serverNow` (ساعة الموبايل الغلط مش بتأثر)
- مسموح **أكتر من برومو شغال** — البانر بيوري الأعلى نسبة
- كود واحد لكل أوردر · الخصم على كل الفاتورة
- **BULK10 موجود** (10%) بس **انتهى 2026-11-19** → بيظهر "العرض ده خلص"

---

## 9. الدفع في المنيو (شغال — نوفمبر)

```
العميل يختار: [عند الاستلام] [إنستا باي] [فودافون كاش]
  ├─ عند الاستلام  → payment_status='cod' ، الإرسال فوري
  └─ تحويل        → رقم التحويل 01022670540 + نسخ + صورة إيصال إجبارية
                     → payment_status='pending_review'
```

**عند الكاشير في `/online`:**
- شارة حالة الدفع + «عرض إيصال التحويل» (لينك ImgBB)
- **«تم التحقق»** → `confirmPayment()` (تدفع الفاتورة وتدخل التحصيلات) ثم `verifyPaymentFn`
- **«رفض الإيصال»** → سبب → العميل يقدر يرفع تاني من شاشة المتابعة

**الترتيب مهم:** الدفع الأول بعدين التحقق — عشان لو الفاتورة فشلت تفضل `pending_review` مش `verified` بلا تحصيل.

---

## 10. أرقام حية (2026-12-08)

```
orders 3032 (آخرها #3849) · order_lines 6182 · shifts 98
table_orders 231 · talabat_orders 24 · online_orders 32 (آخرها #5037)
المنيو: 99 صنف في 9 مجموعات، آخر نشر 2026-12-07 22:34
المجموعات: ساندويتشات كبيرة/ميني · مكرونة · سلطات · مشروبات ساخنة
            · عصائر ومشروبات · باكت بطاطس · Healthy Drinks · Dessert
```

---

## 11. مشاكل معروفة / دين تقني

| # | الحالة |
|---|---|
| 1 | **وردية "المدير العام" مفتوحة من 2026-08-30** — ما اتقفلتش. تظهر في التقارير. |
| 2 | `sales_orders` (2186) + `sales_order_items` (4405) مجمّدين — أرشيف. أي كود بيقرا منهم = بيانات قديمة. |
| 3 | **`sync.functions.ts` فيه `syncOrderFn` ميت** — بيكتب في `sales_orders`. متستخدمهوش. |
| 4 | **المخزن ميت** — `inventory_logs` فيه سجلين بس. حركات المخزن في localStorage بس. |
| 5 | `pos-store` **localStorage-first** — المنيو بيتزامن من D1 كل 30 ثانية، بس البيع بيتحفظ على السيرفر. الديزاين القديم (Direct D1) ما اتنفذش كامل. |
| 6 | **التقارير بتستخدم COGS ثابت 35%** — كل أرقام الربح تقديرية. |
| 7 | أوردرات الأونلاين مش بتتحول لفاتورة تلقائي — لازم الكاشير يدوس تجهيز/تحقق. |
| 8 | `bulkbun-staging` مش منشور عليه من 2026-09-02 — مش مطابق للكود الحالي. |
| 9 | **إيصالات التحويل على ImgBB** (قرار صاحب المحل) — لو ImgBB وقع، الصور تختفي. الترقية لـ R2 = تعديل `imgbb.ts` + رفع جديد. |
| 10 | `getActivePromosFn`/`getPublicMenu`/`getTableBoardFn` = **GET** — POST بيرجع 405. |
| 11 | QR المنيو في `/online` لسه بيولّد الرابط الطويل مش `is.gd/bulkbun`. |

### ثغرات أمنية معروفة (لسه مفتوحة)
- **باسورد الأدمن `admin123`** + مفيش rate limiting على الـ login
- تشفير الباسورد SHA-256 + ملح ثابت (مش bcrypt/argon2)
- الكوكي مش `secure`
- `publishMenu` وبعض دوال `/online` **من غير تحقق صلاحيات** — أي حد يعرف الـ serverFn id يقدر ينشر منيو أو يعدّل أوردر
- ImgBB key + الـ tokens في ملفات نصية

---

## 12. كيف تختبر دوال السيرفر (بدون متصفح) — مهم جدًا

الـ server functions بتحتاج body بصيغة **seroval** (`toJSON`)، مش JSON عادي:

```js
import { toJSON } from "seroval";
const body = JSON.stringify(toJSON({ data: { ... } }));
await fetch(`${BASE}/_serverFn/${FN_ID}`, {
  method: "POST",
  headers: {
    "x-tsr-serverFn": "true",
    "content-type": "application/json",
    accept: "application/json, application/x-ndjson",
    origin: BASE,
    cookie: `bulkbun_session=${SESS}`,   // لو محتاج auth
  },
  body,
});
```
- الـ `FN_ID` = هاش 64 حرف، بتلاقيه في الـ worker المنزّل:
  `grep -oE 'id: "[0-9a-f]{64}",\s*name: "اسم الدالة"' _ssr/*.mjs`
- للـ GET: `?payload=<URLEncoded(JSON.stringify(toJSON({data})))| /_serverFn/ID`
- **JSON عادي مش شغال** — بيرجع "Seroval Error (step: 3)" وده مش بج في التطبيق
- للجلسة: اقرا `session_token` من جدول `users` بدل ما تعمل login

### قواعد الاختبار على الإنتاج (المطعم شغال!)
- **متعملش اختبار بيكتب داتا خلال ساعات العمل** إلا لو هتمسحه فورًا
- **أنشئ صف تجريبي → اتحقق → امسحه بـ SQL → أكّد إن العدد رجع**
- خد `d1dump` قبل أي migration

---

## 13. سكربتات جاهزة

```bash
# dump كامل للأدمن (بيستخدم REST API)
python3 /tmp/opencode/d1dump.py <ACCOUNT> <DB> <TOKEN> <OUTDIR>

# باك-أب سابق
/home/ubuntu/backups/BulkBun-BACKUP-20261112_215815/     ← شامل (D1+worker+git) 156MB
/home/ubuntu/backups/BulkBun-PRE-DEPLOY-20261113_035031/
/home/ubuntu/backups/PRE-PROMO-20261119_031302/
```

---

## 14. فخاخ الكود اللي اتعلمتها (متكررهاش)

| الفخ | الصح |
|---|---|
| `str.replace(old, new)` في سكربت python **بيفشل بصمت** لو النص مش مطابق | اطبع تأكيد بعد كل replace (`assert old in s`) |
| مفاتيح مكررة في object literal → **الأخير بيسود** | امسح القديم قبل ما تضيف |
| `exactOptionalPropertyTypes: true` | استخدم `...(x ? {k: x} : {})` مش `k: undefined` |
| `noPropertyAccessFromIndexSignature` | `row["col"]` مش `row.col` |
| `replace` على سطر فيه تعليق → **تكرار التعليقات** | استبدل السطر كامل بـ regex على بداية السطر |
| تعديل `src/routes/*.tsx` بيفشل لو الوسم مش متوازن | عُدّ `<Fragment>` و`</Fragment>` بعد التعديل |
| `per_page=1` في GitHub artifacts | رتّب بـ `created_at desc` |
| `deploy` بأرتيفاكت قديم | اتأكد إن الملفات الجديدة في `.output/public/assets/` |

---

## 15. أول 5 دقايق لأي agent جديد

1. `cd /home/ubuntu/projects/BulkBun/work/harmony-pos` و`git log --oneline -5`
2. اتأكد إن الفرع `feat/3-channels` وإن `git status` نضيف
3. خد `d1dump` لو هتعمل أي migration
4. اقرا `src/lib/orders.functions.ts` (قلب المنظومة) و`src/lib/online.functions.ts`
5. **اسأل صاحب المحل قبل أي تغيير في الإنتاج** — المطعم شغال

---

## 16. تاريخ مختصر

| التاريخ | إيه اللي حصل |
|---|---|
| 2026-09-22 | سناپشوت المشروع (RAR) — نسخة قديمة، 7 كوميتات ورا الإنتاج |
| 2026-09-30 | آخر نشر قبل الشغل ده (من GitHub) |
| 2026-11-12 | باك-أب كامل + فحص أمني كامل (ثغرات موثقة فوق) |
| 2026-11-13 | **إطلاق منظومة القنوات الثلاث** (counter/table/talabat) + ميجريشنات 0001–0005 |
| 2026-11-13 | إصلاحات: تعديل الفاتورة، تكرار الترابيزات، الإضافات، الأزرار الميتة |
| 2026-11-13 | إصلاح المنيو (طلبات الساندوتش كانت بتفشل بسبب `itemId-breadKey`) + رقم الترابيزة |
| 2026-11-17 | صور المشروبات (Wikimedia/Openverse + صور صاحب المحل) |
| 2026-11-19 | **البرومو** (0006) + **الدفع والإيصالات** (0007) |
| 2026-12-03 | 39 صورة جديدة من `New-Data/NEW images.rar` |
| 2026-12-08 | ترتيب منيو "الكل" + عناوين أقسام |

---

**آخر كلمة:** النظام مستقر والبيانات سليمة. أي تعديل = commit + CI + artifact + deploy + تحقق.
ولو حاجة بايظة في الإنتاج، الرجوع بـ `wrangler rollback` (الكود) — والميجريشنات كلها إضافية
فالكود القديم بيشتغل معاها.
