import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  menuSchema,
  orderKeySchema,
  placeOrderSchema,
  markPaidSchema,
  proposeSchema,
  respondSchema,
  setStatusSchema,
  sumLines,
  toCustomerView,
  type OnlineLine,
  type OnlineOrderRow,
  type PublicMenu,
  lookupCustomerSchema,
  normalizePhone,
  posSetFulfillmentSchema,
} from "./online-schemas";
import { generateUUID, nextOrderNo, getD1 } from "@/integrations/d1/client.server";
import { findValidPromo, explainPromoFailure } from "./promo.server";
import { round2 } from "./orders-types";
import { getCurrentUser } from "./auth.server";

// ─── helper: parse JSON safely ────────────────────────────────────────────────
function parseJson<T>(val: unknown): T {
  if (typeof val === "string") return JSON.parse(val) as T;
  return val as T;
}

// ─── helper: row from D1 to OnlineOrderRow ────────────────────────────────────
function rowToOrderRow(row: Record<string, unknown>): OnlineOrderRow {
  return {
    id: row["id"] as string,
    order_no: row["order_no"] as number,
    customer_name: row["customer_name"] as string,
    customer_phone: row["customer_phone"] as string,
    items: parseJson(row["items"]),
    subtotal: Number(row["subtotal"] ?? 0),
    discount: Number(row["discount"] ?? 0),
    promo_code: (row["promo_code"] ?? null) as string | null,
    total: Number(row["total"] ?? 0),
    status: row["status"] as OnlineOrderRow["status"],
    proposed_items: row["proposed_items"] ? parseJson(row["proposed_items"]) : null,
    proposed_total: row["proposed_total"] == null ? null : Number(row["proposed_total"]),
    proposed_note: (row["proposed_note"] ?? null) as string | null,
    proposed_at: (row["proposed_at"] ?? null) as string | null,
    payment_method: (row["payment_method"] ?? null) as OnlineOrderRow["payment_method"],
    paid_amount: row["paid_amount"] == null ? null : Number(row["paid_amount"]),
    paid_at: (row["paid_at"] ?? null) as string | null,
    payment_status: ((row["payment_status"] ?? "unpaid") as OnlineOrderRow["payment_status"]),
    receipt_url: (row["receipt_url"] ?? null) as string | null,
    verified_at: (row["verified_at"] ?? null) as string | null,
    verified_by: (row["verified_by"] ?? null) as string | null,
    reject_note: (row["reject_note"] ?? null) as string | null,
    table_no: (row["table_no"] ?? null) as string | null,
    fulfillment: (row["fulfillment"] ?? null) as OnlineOrderRow["fulfillment"],
    address: (row["address"] ?? null) as string | null,
    location_url: (row["location_url"] ?? null) as string | null,
    delivery_fee: Number(row["delivery_fee"] ?? 0),
    created_at: row["created_at"] as string,
    updated_at: row["updated_at"] as string,
  };
}


/**
 * يرجّع الصنف من المنيو، وبيتعامل مع صيغة "<itemId>-<breadKey>"
 * اللي المنيو الإلكتروني بيبعتها لما العميل يختار نوع الخبز.
 * بنختار أطول تطابق عشان "sl-roast-beef-french" تتقري صح مش "sl-roast".
 */
function resolveMenuItem(
  items: { id: string; available: boolean; name: string; price: number }[],
  lineId: string,
) {
  const exact = items.find((i) => i.id === lineId);
  if (exact) return { item: exact, suffix: "" };
  let best: (typeof items)[number] | undefined;
  for (const it of items) {
    if (lineId.startsWith(`${it.id}-`) && (!best || it.id.length > best.id.length)) best = it;
  }
  if (!best) return { item: undefined, suffix: "" };
  return { item: best, suffix: lineId.slice(best.id.length) };
}

/** رسوم التوصيل الحالية (ج.م) من الإعدادات */
async function readDeliveryFee(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'delivery_fee'").first<{ value: string }>();
  const n = row ? Number(row.value) : 50;
  return Number.isFinite(n) ? round2(Math.max(0, n)) : 0;
}

/** آخر عنوان حفظه الرقم ده — من طلبات التوصيل السابقة (من غير يوزر ولا جدول جديد) */
async function findSavedAddress(db: D1Database, phone: string) {
  const key = normalizePhone(phone);
  if (!key) return null;
  return db
    .prepare(
      `SELECT address, location_url FROM online_orders
        WHERE replace(replace(replace(customer_phone, ' ', ''), '-', ''), '+', '') = ?
          AND address IS NOT NULL
        ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(key)
    .first<{ address: string; location_url: string | null }>();
}

// ─── publishMenu ──────────────────────────────────────────────────────────────
export const publishMenu = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => menuSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();
    await db
      .prepare(
        `INSERT INTO menu_snapshot (id, data, updated_at)
         VALUES ('current', ?, datetime('now'))
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      )
      .bind(JSON.stringify(data))
      .run();
    return { ok: true };
  });

// ─── getPublicMenu ────────────────────────────────────────────────────────────
export const getPublicMenu = createServerFn({ method: "GET" }).handler(async () => {
  const db = await getD1();
  const row = await db
    .prepare(`SELECT data, updated_at FROM menu_snapshot WHERE id = 'current'`)
    .first<{ data: string; updated_at: string }>();

  const parsed = menuSchema.safeParse(row ? parseJson(row.data) : null);
  const feeRow = await db
    .prepare("SELECT value FROM settings WHERE key = 'delivery_fee'")
    .first<{ value: string }>();
  const feeNum = Number(feeRow?.value);
  return {
    menu: parsed.success ? parsed.data : ({ groups: [], items: [] } as PublicMenu),
    updatedAt: row?.updated_at ?? null,
    /** رسوم التوصيل بالجنيه — للعرض في المنيو (الحساب الفعلي بيحصل في placeOrder على السيرفر) */
    deliveryFee: feeRow && Number.isFinite(feeNum) ? feeNum : 50,
  };
});

// ─── placeOrder ───────────────────────────────────────────────────────────────
export const placeOrder = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => placeOrderSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();

    // التحقق من توفر الأصناف وأسعارها من نسخة المنيو المنشورة
    const snap = await db
      .prepare(`SELECT data FROM menu_snapshot WHERE id = 'current'`)
      .first<{ data: string }>();
    const parsedMenu = menuSchema.safeParse(snap ? parseJson(snap.data) : null);
    if (!parsedMenu.success) throw new Error("المنيو مش متاح دلوقتي");

    const resolved = data.lines.map((l) => ({
      line: l,
      ...resolveMenuItem(parsedMenu.data.items, l.itemId),
    }));
    const unavailable = resolved.filter((r) => !r.item?.available);
    if (unavailable.length) {
      throw new Error(
        `الأصناف دي مش متاحة حاليًا: ${unavailable.map((r) => r.line.name).join("، ")}`,
      );
    }
    const lines = resolved.map((r) => ({
      ...r.line,
      // الاسم الجاي من الواجهة بيحمل نوع الخبز، فبنحتفظ بيه
      name: r.line.name || r.item!.name,
      unitPrice: r.item!.price,
    }));

    const isTransfer = data.paymentMethod === "instapay" || data.paymentMethod === "vodafone";
    if (isTransfer && !data.receiptUrl) {
      throw new Error("ارفق صورة التحويل الأول");
    }
    const paymentStatus = isTransfer ? "pending_review" : "cod";

    const subtotal = round2(sumLines(lines));

    // ── كود الخصم: التحقق والحساب على السيرفر (المتصفح ما يقدرش يزوّره)
    let discount = 0;
    let promoCode: string | null = null;
    let promoId: string | null = null;
    if (data.promoCode?.trim()) {
      const promo = await findValidPromo(db, data.promoCode);
      if (!promo) throw new Error(await explainPromoFailure(db, data.promoCode));
      discount = round2(subtotal * (Number(promo.discount_pct) / 100));
      promoCode = promo.code;
      promoId = promo.id;
    }
    // ── التوصيل: العنوان + الرسوم (بتتحسب على السيرفر) ──
    const isDelivery = data.fulfillment === "delivery";
    let address: string | null = null;
    let locationUrl: string | null = null;
    let deliveryFee = 0;
    if (isDelivery) {
      if (data.useSavedAddress) {
        const saved = await findSavedAddress(db, data.phone);
        if (!saved?.address) throw new Error("مفيش عنوان محفوظ للرقم ده — اكتب العنوان");
        address = saved.address;
        locationUrl = saved.location_url ?? null;
      } else {
        address = data.address?.trim() || null;
        locationUrl = data.locationUrl?.trim() || null;
      }
      if (!address) throw new Error("اكتب عنوان التوصيل");
      deliveryFee = await readDeliveryFee(db);
    }
    const total = round2(Math.max(0, subtotal - discount) + deliveryFee);

    const id = generateUUID();
    const token = generateUUID();
    const order_no = await nextOrderNo(db);

    await db
      .prepare(
        `INSERT INTO online_orders
           (id, token, order_no, customer_name, customer_phone, items, subtotal, discount, promo_code, total,
            table_no, payment_method, payment_status, receipt_url, status, created_at, updated_at,
            fulfillment, address, location_url, delivery_fee)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', datetime('now'), datetime('now'),
            ?, ?, ?, ?)`,
      )
      .bind(
        id, token, order_no, data.name, data.phone, JSON.stringify(lines),
        subtotal, discount, promoCode, total, isDelivery ? null : (data.tableNo ?? null),
        data.paymentMethod, paymentStatus, isTransfer ? data.receiptUrl! : null,
        data.fulfillment, address, locationUrl, deliveryFee,
      )
      .run();

    // عدّاد الاستخدام بعد نجاح الحجز
    if (promoId) {
      await db
        .prepare("UPDATE promos SET used_count = used_count + 1 WHERE id = ?")
        .bind(promoId)
        .run();
    }

    return { id, token, orderNo: order_no, subtotal, discount, promoCode, total, deliveryFee };
  });

// ─── getOrderStatus ───────────────────────────────────────────────────────────
export const getOrderStatus = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => orderKeySchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();
    const row = await db
      .prepare(`SELECT * FROM online_orders WHERE id = ? AND token = ?`)
      .bind(data.id, data.token)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return toCustomerView(rowToOrderRow(row) as unknown as Record<string, unknown>);
  });

// ─── respondToProposal ────────────────────────────────────────────────────────
export const respondToProposal = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => respondSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();
    const row = await db
      .prepare(`SELECT * FROM online_orders WHERE id = ? AND token = ?`)
      .bind(data.id, data.token)
      .first<Record<string, unknown>>();

    if (!row || row["status"] !== "awaiting_customer") {
      throw new Error("لا يوجد تعديل بانتظار الموافقة");
    }

    if (data.accept) {
      // الأصناف الجديدة + إعادة حساب المجاميع (الخصم ورسوم التوصيل محفوظين)
      const items = parseJson<OnlineLine[]>(row["proposed_items"]);
      const list = Array.isArray(items) ? items : [];
      const subtotal = round2(sumLines(list));
      const total = round2(Math.max(0, subtotal - Number(row["discount"] ?? 0)) + Number(row["delivery_fee"] ?? 0));
      await db
        .prepare(
          `UPDATE online_orders SET
            items = ?,
            subtotal = ?,
            total = ?,
            status = 'approved',
            proposed_items = NULL,
            proposed_total = NULL,
            proposed_at = NULL,
            updated_at = datetime('now')
          WHERE id = ?`,
        )
        .bind(JSON.stringify(list), subtotal, total, data.id)
        .run();
    } else {
      await db
        .prepare(
          `UPDATE online_orders SET
             status = 'rejected',
             proposed_items = NULL,
             proposed_total = NULL,
             proposed_at = NULL,
             updated_at = datetime('now')
           WHERE id = ?`,
        )
        .bind(data.id)
        .run();
    }

    const updated = await db
      .prepare(`SELECT * FROM online_orders WHERE id = ?`)
      .bind(data.id)
      .first<Record<string, unknown>>();
    if (!updated) throw new Error("فشل تحديث الطلب");
    return toCustomerView(rowToOrderRow(updated) as unknown as Record<string, unknown>);
  });

// ─── posListOrders ────────────────────────────────────────────────────────────
export const posListOrders = createServerFn({ method: "GET" }).handler(async () => {
  const db = await getD1();
  const since = new Date(Date.now() - 24 * 3600 * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  const result = await db
    .prepare(
      `SELECT * FROM online_orders
       WHERE created_at >= ?
       ORDER BY created_at DESC
       LIMIT 100`,
    )
    .bind(since)
    .all<Record<string, unknown>>();
  return (result.results ?? []).map(rowToOrderRow) as OnlineOrderRow[];
});

// ─── posProposeEdit ───────────────────────────────────────────────────────────
export const posProposeEdit = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => proposeSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();
    // الإجمالي المقترح = الأصناف + رسوم التوصيل (لو الطلب توصيل)
    const cur = await db
      .prepare("SELECT delivery_fee FROM online_orders WHERE id = ?")
      .bind(data.id)
      .first<{ delivery_fee: number }>();
    if (!cur) throw new Error("الطلب غير موجود");
    const proposedTotal = round2(sumLines(data.lines) + Number(cur.delivery_fee ?? 0));
    await db
      .prepare(
        `UPDATE online_orders SET
           proposed_items = ?,
           proposed_total = ?,
           proposed_note = ?,
           proposed_at = datetime('now'),
           status = 'awaiting_customer',
           updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(JSON.stringify(data.lines), proposedTotal, data.note ?? null, data.id)
      .run();
    return { ok: true };
  });

// ─── posSetStatus ─────────────────────────────────────────────────────────────
export const posSetStatus = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => setStatusSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();

    if (data.applyProposed) {
      const row = await db
        .prepare(`SELECT proposed_items, proposed_total, discount, delivery_fee FROM online_orders WHERE id = ?`)
        .bind(data.id)
        .first<{
          proposed_items: string | null;
          proposed_total: number | null;
          discount: number;
          delivery_fee: number;
        }>();
      if (row?.proposed_items) {
        const items = parseJson<OnlineLine[]>(row.proposed_items);
        const list = Array.isArray(items) ? items : [];
        const subtotal = round2(sumLines(list));
        const total = round2(Math.max(0, subtotal - Number(row.discount ?? 0)) + Number(row.delivery_fee ?? 0));
        await db
          .prepare(
            `UPDATE online_orders SET
               items = ?,
               subtotal = ?,
               total = ?,
               proposed_items = NULL,
               proposed_total = NULL,
               proposed_at = NULL,
               status = ?,
               updated_at = datetime('now')
             WHERE id = ?`,
          )
          .bind(JSON.stringify(list), subtotal, total, data.status, data.id)
          .run();
      } else {
        await db
          .prepare(`UPDATE online_orders SET status = ?, updated_at = datetime('now') WHERE id = ?`)
          .bind(data.status, data.id)
          .run();
      }
    } else {
      await db
        .prepare(`UPDATE online_orders SET status = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(data.status, data.id)
        .run();
    }

    const updated = await db
      .prepare(`SELECT * FROM online_orders WHERE id = ?`)
      .bind(data.id)
      .first<Record<string, unknown>>();
    if (!updated) throw new Error("الطلب غير موجود");
    return rowToOrderRow(updated);
  });

// ─── posMarkPaid ──────────────────────────────────────────────────────────────
export const posMarkPaid = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => markPaidSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();
    await db
      .prepare(
        `UPDATE online_orders SET
           payment_method = ?,
           paid_amount = ?,
           paid_at = datetime('now'),
           updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(data.method, data.amount, data.id)
      .run();
    const updated = await db
      .prepare(`SELECT * FROM online_orders WHERE id = ?`)
      .bind(data.id)
      .first<Record<string, unknown>>();
    if (!updated) throw new Error("الطلب غير موجود");
    return rowToOrderRow(updated);
  });

// ─── التحقق من الدفع (كاشير / أدمن) ──────────────────────────────────────────
export const verifyPaymentFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const user = await getCurrentUser();
    if (!user) throw new Error("يجب تسجيل الدخول");
    const db = await getD1();
    const row = await db
      .prepare("SELECT payment_status, total FROM online_orders WHERE id = ?")
      .bind(data.id)
      .first<{ payment_status: string; total: number }>();
    if (!row) throw new Error("الطلب غير موجود");
    if (row.payment_status === "verified") return { ok: true, already: true };

    await db
      .prepare(
        `UPDATE online_orders
            SET payment_status = 'verified',
                verified_at = datetime('now'),
                verified_by = ?,
                reject_note = NULL,
                paid_amount = total,
                paid_at = COALESCE(paid_at, datetime('now')),
                updated_at = datetime('now')
          WHERE id = ?`,
      )
      .bind(user.name, data.id)
      .run();
    return { ok: true };
  });

export const rejectReceiptFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), note: z.string().trim().max(200).optional() }))
  .handler(async ({ data }) => {
    const user = await getCurrentUser();
    if (!user) throw new Error("يجب تسجيل الدخول");
    const db = await getD1();
    await db
      .prepare(
        `UPDATE online_orders
            SET payment_status = 'rejected',
                reject_note = ?,
                verified_at = NULL,
                verified_by = NULL,
                paid_amount = NULL,
                paid_at = NULL,
                updated_at = datetime('now')
          WHERE id = ?`,
      )
      .bind(data.note ?? "الإيصال مش واضح", data.id)
      .run();
    return { ok: true };
  });

/** العميل يرفع إيصال تاني بعد الرفض (بالـ token بتاعه) */
export const attachReceiptFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string(),
      token: z.string(),
      receiptUrl: z.string().trim().url().max(500),
    }),
  )
  .handler(async ({ data }) => {
    const db = await getD1();
    const row = await db
      .prepare("SELECT id FROM online_orders WHERE id = ? AND token = ?")
      .bind(data.id, data.token)
      .first();
    if (!row) throw new Error("الطلب غير موجود");

    await db
      .prepare(
        `UPDATE online_orders
            SET receipt_url = ?, payment_status = 'pending_review',
                reject_note = NULL, updated_at = datetime('now')
          WHERE id = ?`,
      )
      .bind(data.receiptUrl, data.id)
      .run();
    return { ok: true };
  });

// ─── lookupCustomer: هل للرقم ده عنوان محفوظ؟ (عام — بيرجع نعم/لا بس، مفيش بيانات) ───
export const lookupCustomerFn = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => lookupCustomerSchema.parse(d))
  .handler(async ({ data }) => {
    const db = await getD1();
    const saved = await findSavedAddress(db, data.phone);
    return { hasSaved: !!saved?.address };
  });

// ─── posSetFulfillment: الكاشير يحوّل طلب لتوصيل (أو يرجّعه استلام) — مثلًا العميل اتصل بعد الطلب ───
export const posSetFulfillmentFn = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => posSetFulfillmentSchema.parse(d))
  .handler(async ({ data }) => {
    const user = await getCurrentUser();
    if (!user) throw new Error("يجب تسجيل الدخول");
    const db = await getD1();
    const row = await db
      .prepare("SELECT customer_phone, paid_at, subtotal, discount FROM online_orders WHERE id = ?")
      .bind(data.id)
      .first<{ customer_phone: string; paid_at: string | null; subtotal: number; discount: number }>();
    if (!row) throw new Error("الطلب غير موجود");
    if (row.paid_at) throw new Error("الطلب مدفوع بالفعل — مينفعش تغيير طريقة الاستلام");

    let fee = 0;
    let address: string | null = null;
    let locationUrl: string | null = null;
    if (data.fulfillment === "delivery") {
      fee = await readDeliveryFee(db);
      address = data.address?.trim() || null;
      locationUrl = data.locationUrl?.trim() || null;
      if (!address) {
        // العميل عنده عنوان محفوظ من طلب سابق؟
        const saved = await findSavedAddress(db, row.customer_phone);
        address = saved?.address ?? null;
        if (!locationUrl) locationUrl = saved?.location_url ?? null;
      }
      if (!address) throw new Error("اكتب عنوان التوصيل");
    }
    const total = round2(Math.max(0, Number(row.subtotal) - Number(row.discount)) + fee);
    const nowIso = new Date().toISOString();

    await db.batch([
      db
        .prepare(
          `UPDATE online_orders
              SET fulfillment = ?, address = ?, location_url = ?, delivery_fee = ?, total = ?,
                  updated_at = datetime('now')
            WHERE id = ?`,
        )
        .bind(data.fulfillment, address, locationUrl, fee, total, data.id),
      // لو الطلب اتحوّل لفاتورة كاشير خلاص (مفتوحة) — نزامن الرسوم عليها
      db
        .prepare(
          `UPDATE orders
              SET delivery_fee = ?,
                  total = ROUND(MAX(0, subtotal - discount) + service + tax + ?, 2),
                  updated_at = ?
            WHERE idempotency_key = ? AND status = 'open'`,
        )
        .bind(fee, fee, nowIso, `online-${data.id}`),
    ]);
    return { ok: true, address, deliveryFee: fee };
  });
