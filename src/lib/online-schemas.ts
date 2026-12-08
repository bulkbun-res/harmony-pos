import { z } from "zod";

export const lineSchema = z.object({
  itemId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120),
  unitPrice: z.number().min(0).max(100000),
  qty: z.number().int().min(1).max(99),
});

export type OnlineLine = z.infer<typeof lineSchema>;

export const menuItemSchema = z.object({
  id: z.string().max(64),
  groupId: z.string().max(64),
  name: z.string().max(120),
  price: z.number().min(0).max(100000),
  available: z.boolean(),
  color: z.string().max(24),
  order: z.number(),
  image: z.string().max(2000).optional(),
  desc: z.string().max(400).optional(),
  ingredients: z.array(z.string().max(80)).max(40).optional(),
  modifiers: z
    .array(
      z.object({
        id: z.string().max(64),
        name: z.string().max(120),
        price: z.number().min(0).max(100000),
      }),
    )
    .max(100)
    .optional(),
  recipe: z
    .array(
      z.object({
        ingredientId: z.string().max(64),
        qty: z.number().min(0).max(100000),
      }),
    )
    .max(100)
    .optional(),
});

export const ingredientSchema = z.object({
  id: z.string().max(64),
  name: z.string().max(120),
  unit: z.string().max(24),
  stock: z.number(),
  par: z.number(),
  lowAt: z.number(),
});

export const menuSchema = z.object({
  groups: z
    .array(
      z.object({
        id: z.string().max(64),
        name: z.string().max(80),
        color: z.string().max(24),
        order: z.number(),
      }),
    )
    .max(60),
  items: z.array(menuItemSchema).max(500),
  ingredients: z.array(ingredientSchema).max(500).optional(),
  taxRate: z.number().min(0).max(1).optional(),
  serviceRate: z.number().min(0).max(1).optional(),
});

export type PublicMenu = z.infer<typeof menuSchema>;
export type PublicMenuItem = z.infer<typeof menuItemSchema>;

export const statusSchema = z.enum([
  "new",
  "awaiting_customer",
  "approved",
  "preparing",
  "ready",
  "rejected",
]);

export type OnlineStatus = z.infer<typeof statusSchema>;

export const ONLINE_STATUS_LABEL: Record<OnlineStatus, string> = {
  new: "طلب جديد",
  awaiting_customer: "بانتظار موافقة العميل",
  approved: "العميل وافق على التعديل",
  preparing: "جاري التجهيز",
  ready: "جاهز للاستلام",
  rejected: "ملغي",
};

const CONTACT_MSG = "من فضلك اكتب اسمك ورقم تليفونك لتأكيد الطلب";

export const fulfillmentSchema = z.enum(["pickup", "delivery"]);
export type OnlineFulfillment = z.infer<typeof fulfillmentSchema>;

export const placeOrderSchema = z.object({
  name: z.string().trim().min(2, CONTACT_MSG).max(60, "الاسم طويل جدًا"),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9+\s-]{8,20}$/, CONTACT_MSG),
  lines: z.array(lineSchema).min(1, "اختر صنف واحد على الأقل").max(40),
  /** رقم الترابيزة — اختياري (لطلب الصالة من المنيو) */
  tableNo: z
    .string()
    .trim()
    .max(10, "رقم الترابيزة طويل جدًا")
    .regex(/^[0-9\u0660-\u0669\s-]*$/, "رقم الترابيزة أرقام بس")
    .optional(),
  /** كود خصم — اختياري، والتحقق منه على السيرفر */
  promoCode: z.string().trim().max(24).optional(),
  /** طريقة الدفع — الدفع عند الاستلام أو تحويل */
  paymentMethod: z.enum(["cash", "instapay", "vodafone"]).default("cash"),
  /** رابط صورة التحويل — إجباري مع التحويل */
  receiptUrl: z.string().trim().url("رابط صورة التحويل غير صالح").max(500).optional(),
  /** طريقة الاستلام — استلام من المحل (الافتراضي) أو توصيل */
  fulfillment: fulfillmentSchema.default("pickup"),
  /** عنوان التوصيل — إجباري في حالة التوصيل (أو useSavedAddress) */
  address: z.string().trim().max(250, "العنوان طويل جدًا").optional(),
  /** لينك موقع العميل (خرائط جوجل) — اختياري */
  locationUrl: z.string().trim().url("لينك الموقع غير صالح").max(400).optional(),
  /** العميل اختار "نفس عنواني المحفوظ" */
  useSavedAddress: z.boolean().optional(),
}).superRefine((v, ctx) => {
  if (v.fulfillment === "delivery" && !v.useSavedAddress && !v.address) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["address"], message: "اكتب عنوان التوصيل" });
  }
});

/** بيوحّد رقم التليفون للمطابقة (من غير مسافات وشرطات و+) */
export const normalizePhone = (p: string) => p.replace(/[\s-]/g, "").replace(/^\+/, "");

/** العميل بيسأل: عندي عنوان محفوظ؟ — السيرفر بيرجع نعم/لا بس (مفيش بيانات) */
export const lookupCustomerSchema = z.object({
  phone: z.string().trim().regex(/^[0-9+\s-]{8,20}$/, CONTACT_MSG),
});

/** الكاشير يغيّر طريقة الاستلام (مثلًا العميل اتصل بعد ما طلب) */
export const posSetFulfillmentSchema = z.object({
  id: z.string().uuid(),
  fulfillment: fulfillmentSchema,
  address: z.string().trim().max(250, "العنوان طويل جدًا").optional(),
  locationUrl: z.string().trim().url("لينك الموقع غير صالح").max(400).optional(),
});

export const orderKeySchema = z.object({
  id: z.string().uuid(),
  token: z.string().uuid(),
});

export const respondSchema = orderKeySchema.extend({ accept: z.boolean() });

export const proposeSchema = z.object({
  id: z.string().uuid(),
  lines: z.array(lineSchema).min(1).max(40),
  note: z.string().trim().max(300).optional(),
});

export const paymentMethodSchema = z.enum(["cash", "vodafone", "instapay", "visa"]);
export type OnlinePaymentMethod = z.infer<typeof paymentMethodSchema>;

export const ONLINE_PAYMENT_LABEL: Record<OnlinePaymentMethod, string> = {
  cash: "كاش",
  vodafone: "فودافون كاش",
  instapay: "انستا باي",
  visa: "فيزا / كارت",
};

export const markPaidSchema = z.object({
  id: z.string().uuid(),
  method: paymentMethodSchema,
  amount: z.number().min(0).max(1000000),
});

export const setStatusSchema = z.object({
  id: z.string().uuid(),
  status: statusSchema,
  applyProposed: z.boolean().optional(),
});

/** حالة دفع الطلب الأونلاين — منفصلة عن حالة الطلب نفسه */
export type OnlinePaymentStatus = "unpaid" | "cod" | "pending_review" | "verified" | "rejected";

export const ONLINE_PAYMENT_STATUS_LABEL: Record<OnlinePaymentStatus, string> = {
  unpaid: "غير مدفوع",
  cod: "دفع عند الاستلام",
  pending_review: "بانتظار التحقق",
  verified: "تم التحقق",
  rejected: "إيصال مرفوض",
};

export interface OnlineOrderRow {
  id: string;
  order_no: number;
  customer_name: string;
  customer_phone: string;
  items: OnlineLine[];
  subtotal: number;
  discount: number;
  promo_code: string | null;
  total: number;
  status: OnlineStatus;
  proposed_items: OnlineLine[] | null;
  proposed_total: number | null;
  proposed_note: string | null;
  proposed_at: string | null;
  payment_method: OnlinePaymentMethod | null;
  paid_amount: number | null;
  paid_at: string | null;
  payment_status: OnlinePaymentStatus;
  receipt_url: string | null;
  verified_at: string | null;
  verified_by: string | null;
  reject_note: string | null;
  table_no: string | null;
  /** طريقة الاستلام — NULL = طلب قديم قبل الميزة */
  fulfillment: OnlineFulfillment | null;
  address: string | null;
  location_url: string | null;
  delivery_fee: number;
  created_at: string;
  updated_at: string;
}

export interface CustomerOrderView {
  id: string;
  orderNo: number;
  status: OnlineStatus;
  items: OnlineLine[];
  subtotal: number;
  discount: number;
  promoCode: string | null;
  total: number;
  proposedItems: OnlineLine[] | null;
  proposedTotal: number | null;
  proposedNote: string | null;
  proposedAt: string | null;
  paymentMethod: OnlinePaymentMethod | null;
  paidAmount: number | null;
  paidAt: string | null;
  paymentStatus: OnlinePaymentStatus;
  rejectNote: string | null;
  tableNo: string | null;
  fulfillment: OnlineFulfillment | null;
  address: string | null;
  locationUrl: string | null;
  deliveryFee: number;
  createdAt: string;
}

export const sumLines = (lines: { unitPrice: number; qty: number }[]) =>
  Math.round(lines.reduce((s, l) => s + l.unitPrice * l.qty, 0) * 100) / 100;

/** يقنّع العنوان في واجهة العميل (أول 12 حرف) */
const maskAddress = (a: string | null) => (a && a.length > 12 ? `${a.slice(0, 12)}…` : a);

export const toCustomerView = (row: Record<string, unknown>): CustomerOrderView => ({
  id: row["id"] as string,
  orderNo: row["order_no"] as number,
  status: row["status"] as OnlineStatus,
  items: (row["items"] ?? []) as OnlineLine[],
  subtotal: Number(row["subtotal"] ?? 0),
  discount: Number(row["discount"] ?? 0),
  promoCode: (row["promo_code"] ?? null) as string | null,
  total: Number(row["total"] ?? 0),
  proposedItems: (row["proposed_items"] ?? null) as OnlineLine[] | null,
  proposedTotal: row["proposed_total"] == null ? null : Number(row["proposed_total"]),
  proposedNote: (row["proposed_note"] ?? null) as string | null,
  proposedAt: (row["proposed_at"] ?? null) as string | null,
  paymentMethod: (row["payment_method"] ?? null) as OnlinePaymentMethod | null,
  paidAmount: row["paid_amount"] == null ? null : Number(row["paid_amount"]),
  paidAt: (row["paid_at"] ?? null) as string | null,
  paymentStatus: ((row["payment_status"] ?? "unpaid") as OnlinePaymentStatus),
  rejectNote: (row["reject_note"] ?? null) as string | null,
  tableNo: (row["table_no"] ?? null) as string | null,
  fulfillment: (row["fulfillment"] ?? null) as OnlineFulfillment | null,
  // للعميل: العنوان مقنّع (حمايةً من التخمين برقم تليفون) — الكاشير بيشوفه كامل
  address: maskAddress((row["address"] ?? null) as string | null),
  locationUrl: (row["location_url"] ?? null) as string | null,
  deliveryFee: Number(row["delivery_fee"] ?? 0),
  createdAt: row["created_at"] as string,
});
