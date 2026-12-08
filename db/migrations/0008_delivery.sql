-- ============================================================================
-- 0008: التوصيل (Delivery) — طلبات المنيو الإلكتروني
--
-- إضافي بالكامل: أعمدة جديدة فقط + سطر إعدادات واحد.
-- الكود القديم يشتغل معاه عادي (كل القيم الجديدة ليها default).
-- ============================================================================

-- طريقة الاستلام: 'pickup' | 'delivery'  (NULL = طلب قديم قبل الميزة)
ALTER TABLE online_orders ADD COLUMN fulfillment TEXT;
ALTER TABLE online_orders ADD COLUMN address      TEXT;   -- عنوان التوصيل
ALTER TABLE online_orders ADD COLUMN location_url TEXT;   -- لينك خرائط جوجل (اختياري)
ALTER TABLE online_orders ADD COLUMN delivery_fee REAL NOT NULL DEFAULT 0;

-- رسوم التوصيل على فاتورة الكاشير (عشان الدفاتر تطابق اللي العميل دفعه)
ALTER TABLE orders ADD COLUMN delivery_fee REAL NOT NULL DEFAULT 0;

-- قيمة الرسوم بالجنيه — بتتغير من الإعدادات من غير نشر
INSERT OR IGNORE INTO settings (key, value) VALUES ('delivery_fee', '50');
