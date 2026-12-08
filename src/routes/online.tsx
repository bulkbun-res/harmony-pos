import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { verifyPaymentFn, rejectReceiptFn } from "@/lib/online.functions";
import {
  Ban,
  ChefHat,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Minus,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  UploadCloud,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";

import { AuthGuard } from "@/components/AuthGuard";
import { PosHeader } from "@/components/pos/PosHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePos } from "@/lib/pos-store";
import { useMenuPublisher } from "@/lib/use-online-orders";
import {
  posListOrders,
  posMarkPaid,
  posProposeEdit,
  posSetStatus,
  posSetFulfillmentFn,
} from "@/lib/online.functions";
import { PUBLIC_MENU_URL } from "@/lib/public-url";
import {
  ONLINE_PAYMENT_LABEL,
  ONLINE_STATUS_LABEL,
  ONLINE_PAYMENT_STATUS_LABEL,
  sumLines,
  type OnlinePaymentMethod,
  type OnlineLine,
  type OnlineOrderRow,
} from "@/lib/online-schemas";
import { printReceipt } from "@/lib/print-receipt";
import {
  EGP,
  PAYMENT_METHODS,
  type CartLine,
  type Order,
  type PaymentMethod,
} from "@/lib/pos-types";

import { cn } from "@/lib/utils";

export const Route = createFileRoute("/online")({
  head: () => ({
    meta: [
      { title: "طلبات المنيو الأونلاين | Bulk Bun POS" },
      {
        name: "description",
        content: "استقبال طلبات العملاء من منيو الـQR، تعديلها، الموافقة عليها وتجهيزها.",
      },
      { property: "og:title", content: "طلبات المنيو الأونلاين | Bulk Bun POS" },
      {
        property: "og:description",
        content: "لوحة الكاشير لطلبات المنيو الأونلاين مع كود QR للمنيو.",
      },
    ],
  }),
  component: () => (
    <AuthGuard>
      <OnlineScreen />
    </AuthGuard>
  ),
});

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

const fmt = (t: string) =>
  new Date(t).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });

/** بيحول أسطر طلب المنيو لأسطر فاتورة كاشير — وبيحل "<itemId>-<breadKey>" للصنف الأساسي */
function toPosLines(items: OnlineLine[], posItems: { id: string; name: string }[]) {
  return items.map((l) => {
    if (posItems.some((i) => i.id === l.itemId)) return { itemId: l.itemId, qty: l.qty };
    const base = posItems
      .filter((i) => l.itemId.startsWith(`${i.id}-`))
      .sort((a, b) => b.id.length - a.id.length)[0];
    if (!base) return { itemId: l.itemId, qty: l.qty };
    const label = l.name.replace(base.name, "").replace(/[()]/g, "").trim();
    return { itemId: base.id, qty: l.qty, ...(label ? { note: `خبز: ${label}` } : {}) };
  });
}

/** ملاحظة الفاتورة: عنوان التوصيل (بيتحفظ في counter_orders.note) */
function orderNote(o: OnlineOrderRow): string | undefined {
  if (o.fulfillment !== "delivery" || !o.address) return undefined;
  return `توصيل: ${o.address}${o.location_url ? ` — ${o.location_url}` : ""}`.slice(0, 300);
}

/** لينك واتساب لرقم مصري */
function waLink(phone: string) {
  const p = phone.replace(/[\s-]/g, "");
  const intl = p.startsWith("+") ? p : p.startsWith("20") ? `+${p}` : p.startsWith("01") && p.length === 11 ? `+20${p}` : p;
  return `https://wa.me/${intl}`;
}

function OnlineScreen() {
  const { state, saveOrder } = usePos();
  const list = useServerFn(posListOrders);
  const setStatus = useServerFn(posSetStatus);
  const markPaid = useServerFn(posMarkPaid);
  const verifyServer = useServerFn(verifyPaymentFn);
  const rejectServer = useServerFn(rejectReceiptFn);
  const propose = useServerFn(posProposeEdit);
  const setFulfillmentServer = useServerFn(posSetFulfillmentFn);
  const { publish, publishing, lastPublished } = useMenuPublisher();

  const [orders, setOrders] = useState<OnlineOrderRow[]>([]);
  const [qr, setQr] = useState("");
  const menuUrl = PUBLIC_MENU_URL;
  const [editing, setEditing] = useState<OnlineOrderRow | null>(null);
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    try {
      setOrders(await list({}));
    } catch {
      /* تجاهل أخطاء الشبكة المؤقتة */
    }
  }, [list]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      void refresh();
      setNow(Date.now());
    }, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    void import("qrcode")
      .then(({ default: QRCode }) =>
        QRCode.toDataURL(PUBLIC_MENU_URL, {
          width: 420,
          margin: 1,
          color: { dark: "#0b1a12", light: "#ffffff" },
        }),
      )
      .then(setQr)
      .catch((e) => console.error("Error generating QR:", e));
  }, []);

  // الطلب يفضل في القائمة النشطة لحد ما يتدفع فعلاً (حتى لو اتسلّم)
  const active = orders.filter(
    (o) => o.status !== "rejected" && !(o.status === "ready" && o.paid_at),
  );
  const archived = orders.filter(
    (o) => o.status === "rejected" || (o.status === "ready" && o.paid_at),
  );

  /** يحوّل الطلب لفاتورة POS مفتوحة (idempotent — مش هيتكرر) */
  const prepare = async (o: OnlineOrderRow, useProposed = false) => {
    const lines = useProposed ? (o.proposed_items ?? o.items) : o.items;
    await saveOrder({
      channel: "counter",
      lines: toPosLines(lines, state.items),
      idempotencyKey: `online-${o.id}`,
      customerName: `${o.customer_name} — ${o.customer_phone}`,
      ...(o.discount > 0 ? { discount: o.discount } : {}),
      ...(o.delivery_fee > 0 ? { deliveryFee: o.delivery_fee } : {}),
      ...(orderNote(o) ? { note: orderNote(o) } : {}),
    });
    await setStatus({ data: { id: o.id, status: "preparing", applyProposed: useProposed } });
    toast.success(`جاري تجهيز الطلب #${o.order_no} — اتخصم من المخزن`);
    void refresh();
  };

  /** إجمالي الفاتورة النهائي للطلب الأونلاين */
  const invoiceTotal = (o: OnlineOrderRow) => {
    const subtotal = o.subtotal || sumLines(o.items);
    const discount = o.discount || 0;
    return { subtotal, discount, service: 0, tax: 0, total: o.total || Math.max(0, subtotal - discount) };
  };

  /** تأكيد الدفع — بيسدد الفاتورة المفتوحة المرتبطة بالطلب */
  const confirmPayment = async (o: OnlineOrderRow, method: PaymentMethod) => {
    const t = invoiceTotal(o);
    await markPaid({ data: { id: o.id, method: method as OnlinePaymentMethod, amount: t.total } });
    const saved = await saveOrder({
      channel: "counter",
      lines: toPosLines(o.items, state.items),
      idempotencyKey: `online-${o.id}`,
      payNow: method,
      customerName: `${o.customer_name} — ${o.customer_phone}`,
      ...(o.discount > 0 ? { discount: o.discount } : {}),
      ...(o.delivery_fee > 0 ? { deliveryFee: o.delivery_fee } : {}),
      ...(orderNote(o) ? { note: orderNote(o) } : {}),
    });
    toast.success(
      `تم تأكيد الدفع (${ONLINE_PAYMENT_LABEL[method as OnlinePaymentMethod]}) — ${EGP(saved.total)}`,
    );
    printReceipt(saved, {
      title: `طلب أونلاين #${o.order_no}`,
      customer: o.customer_name,
      phone: o.customer_phone,
      ...(o.fulfillment === "delivery" && o.address ? { address: `توصيل إلى: ${o.address}` } : {}),
    });
    void refresh();
  };

  /** التحقق من تحويل: يدفع الفاتورة الأول (عشان تتحصّل) وبعدين يعلّم الحالة */
  const verifyTransfer = async (o: OnlineOrderRow) => {
    const method: PaymentMethod = o.payment_method === "instapay" ? "instapay" : "vodafone";
    try {
      await confirmPayment(o, method);
      await verifyServer({ data: { id: o.id } });
      toast.success(`تم التحقق — ${EGP(o.total)} اتسجلت في التحصيلات`);
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر التحقق");
    }
  };

  const rejectReceipt = async (o: OnlineOrderRow) => {
    const note = window.prompt("سبب رفض الإيصال؟", "الصورة مش واضحة");
    if (note === null) return;
    try {
      await rejectServer({ data: { id: o.id, note: note.trim() || "الإيصال مش واضح" } });
      toast.success("تم رفض الإيصال — العميل يقدر يرفع تاني");
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر الرفض");
    }
  };

  /** طباعة فاتورة الطلب الأونلاين (نسخة للعرض فقط) */
  /** الكاشير يغيّر طريقة الاستلام (العميل اتصل مثلًا) */
  const setFulfillment = async (o: OnlineOrderRow, f: "pickup" | "delivery") => {
    const typed = f === "delivery" ? window.prompt("عنوان التوصيل؟ (سيبه فاضي لو للعميل عنوان محفوظ)", "") : null;
    if (f === "delivery" && typed === null) return;
    try {
      const r = await setFulfillmentServer({
        data: {
          id: o.id,
          fulfillment: f,
          ...(f === "delivery" && typed?.trim() ? { address: typed.trim() } : {}),
        },
      });
      toast.success(f === "delivery" ? `توصيل — ${r.address ?? ""} (+${r.deliveryFee} ج.م)` : "بقى استلام من المحل");
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر التعديل");
    }
  };

  const printOnline = async (o: OnlineOrderRow) => {
  const t = invoiceTotal(o);
  const order: Order = {
    id: `online-${o.id}`,
    channel: "counter",
    orderNo: o.order_no,
    status: "paid",
    subtotal: t.subtotal,
    discount: 0,
    serviceRate: 0,
    service: 0,
    taxRate: 0,
    tax: 0,
    deliveryFee: o.delivery_fee,
    total: o.paid_amount ?? t.total,
    paymentMethod: (o.payment_method ?? "cash") as PaymentMethod,
    paidAt: o.paid_at ?? null,
    shiftId: null,
    userName: null,
    createdAt: o.created_at,
    updatedAt: o.created_at,
    tableId: null,
    tableName: null,
    guests: null,
    openedAt: null,
    closedAt: null,
    externalRef: String(o.order_no),
    idempotencyKey: `online-${o.id}`,
    lines: o.items.map((l, i) => ({
      id: `${o.id}-${i}`,
      itemId: l.itemId,
      name: l.name,
      basePrice: l.unitPrice,
      unitPrice: l.unitPrice,
      qty: l.qty,
      lineTotal: l.unitPrice * l.qty,
      kind: "item" as const,
      parentLineId: null,
      modifiers: [],
      modifierNames: [],
      note: null,
      voided: false,
    })),
  };
  // ورقة التوصيل: العنوان + QR بيفتح الموقع على تليفون السايق
  let qr: string | undefined;
  if (o.fulfillment === "delivery" && o.location_url) {
    try {
      const { default: QRCode } = await import("qrcode");
      qr = await QRCode.toDataURL(o.location_url, { width: 240, margin: 1 });
    } catch {
      qr = undefined;
    }
  }
  if (
    !printReceipt(order, {
      title: `طلب أونلاين #${o.order_no}`,
      customer: o.customer_name,
      phone: o.customer_phone,
      ...(o.fulfillment === "delivery" && o.address ? { address: `توصيل إلى: ${o.address}` } : {}),
      ...(qr ? { qrDataUrl: qr } : {}),
    })
  )
    toast.error("اسمح بالنوافذ المنبثقة للطباعة");
  };


  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-background">
      <PosHeader />

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 lg:flex-row">
        <main className="min-w-0 flex-1 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-extrabold">طلبات المنيو الأونلاين</h1>
            <span className="rounded-lg bg-primary/15 px-2 py-1 text-xs font-extrabold text-primary">
              {active.length} طلب نشط
            </span>
            <Button
              variant="secondary"
              size="sm"
              className="ms-auto"
              onClick={() => void refresh()}
            >
              <RefreshCw className="h-4 w-4" /> تحديث
            </Button>
          </div>

          {active.length === 0 && (
            <p className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
              مفيش طلبات جديدة من المنيو دلوقتي.
            </p>
          )}

          {active.map((o) => {
            const waiting = o.status === "awaiting_customer";
            const since = o.proposed_at ? now - new Date(o.proposed_at).getTime() : 0;
            const remaining = Math.max(0, APPROVAL_TIMEOUT_MS - since);
            const canForce = waiting && remaining === 0;
            const lines = waiting ? (o.proposed_items ?? o.items) : o.items;
            return (
              <article key={o.id} className="rounded-2xl border-2 border-border bg-card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-black text-primary">#{o.order_no}</span>
                  <span className="text-sm font-bold">{o.customer_name}</span>
                  <a
                    href={`tel:${o.customer_phone}`}
                    className="text-sm font-bold text-muted-foreground underline"
                  >
                    {o.customer_phone}
                  </a>
                  {o.discount > 0 && (
                    <span className="rounded-lg bg-emerald-500/15 px-2 py-0.5 text-[11px] font-black text-emerald-400">
                      خصم {o.promo_code ?? ""}
                    </span>
                  )}
                  {o.fulfillment === "delivery" && (
                    <span className="rounded-lg bg-amber-500/15 px-2 py-0.5 text-[11px] font-black text-amber-400">
                      توصيل {o.delivery_fee > 0 ? `+${o.delivery_fee}` : ""}
                    </span>
                  )}
                  {o.table_no && (
                    <span className="rounded-lg bg-primary/15 px-2 py-0.5 text-[11px] font-black text-primary">
                      ترابيزة {o.table_no}
                    </span>
                  )}
                  <span className="text-[11px] text-muted-foreground">{fmt(o.created_at)}</span>
                  <span
                    className={cn(
                      "ms-auto rounded-lg px-2 py-1 text-[11px] font-extrabold",
                      o.status === "new"
                        ? "bg-primary text-primary-foreground"
                        : o.status === "approved"
                          ? "bg-primary/20 text-primary"
                          : "bg-secondary text-muted-foreground",
                    )}
                  >
                    {ONLINE_STATUS_LABEL[o.status]}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "rounded-lg px-2 py-1 text-[11px] font-black",
                      o.payment_status === "verified"
                        ? "bg-emerald-500/20 text-emerald-400"
                        : o.payment_status === "pending_review"
                          ? "bg-amber-500/20 text-amber-400"
                          : o.payment_status === "rejected"
                            ? "bg-destructive/20 text-destructive"
                            : "bg-secondary text-muted-foreground",
                    )}
                  >
                    {ONLINE_PAYMENT_STATUS_LABEL[o.payment_status]}
                  </span>
                  {o.payment_method && o.payment_method !== "cash" && (
                    <span className="text-[11px] font-bold text-muted-foreground">
                      {ONLINE_PAYMENT_LABEL[o.payment_method]}
                    </span>
                  )}
                  {o.receipt_url && (
                    <a
                      href={o.receipt_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-black text-primary underline"
                    >
                      عرض إيصال التحويل
                    </a>
                  )}
                </div>

                {o.fulfillment === "delivery" && o.address && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs">
                    <span className="font-extrabold">{o.address}</span>
                    {o.location_url && (
                      <a href={o.location_url} target="_blank" rel="noreferrer" className="font-black text-primary underline">
                        الخريطة
                      </a>
                    )}
                    <a href={waLink(o.customer_phone)} target="_blank" rel="noreferrer" className="font-black text-primary underline">
                      واتساب
                    </a>
                  </div>
                )}
                {o.payment_status === "rejected" && o.reject_note && (
                  <p className="mt-1 text-[11px] font-bold text-destructive">
                    سبب الرفض: {o.reject_note}
                  </p>
                )}

                <div className="mt-3 space-y-1 text-sm">
                  {lines.map((l, i) => (
                    <div key={`${l.itemId}-${i}`} className="flex justify-between gap-2">
                      <span className="truncate">
                        {l.qty} × {l.name}
                      </span>
                      <span className="shrink-0 font-bold">{EGP(l.unitPrice * l.qty)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between border-t border-border pt-1 font-extrabold">
                    <span>الإجمالي (قبل الخدمة والضريبة)</span>
                    <span className="text-primary">{EGP(sumLines(lines))}</span>
                  </div>
                  {o.delivery_fee > 0 && (
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>توصيل</span>
                      <span className="font-bold">{EGP(o.delivery_fee)}</span>
                    </div>
                  )}
                </div>

                {waiting && (
                  <p className="mt-2 rounded-xl bg-secondary/60 p-2 text-xs">
                    <Clock className="me-1 inline h-3.5 w-3.5" />
                    في انتظار موافقة العميل
                    {remaining > 0
                      ? ` — متبقي ${Math.ceil(remaining / 1000)} ثانية قبل ما تقدر تجهّز بدون موافقة`
                      : " — عدّى 5 دقايق، تقدر تجهّز بدون موافقة أو تكلّم العميل"}
                    {o.proposed_note ? ` — ملاحظة: ${o.proposed_note}` : ""}
                  </p>
                )}

                <div className="mt-3 rounded-xl border border-border bg-secondary/40 p-3">
                  {o.paid_at ? (
                    <p className="text-xs font-extrabold text-primary">
                      مدفوع — {ONLINE_PAYMENT_LABEL[o.payment_method ?? "cash"]} ·{" "}
                      {EGP(Number(o.paid_amount ?? 0))} · {fmt(o.paid_at)}
                    </p>
                  ) : (
                    <>
                      <p className="mb-2 flex items-center justify-between gap-2 text-xs font-bold text-muted-foreground">
                        <span>
                          <Wallet className="me-1 inline h-3.5 w-3.5" /> تأكيد الدفع
                        </span>
                        <span className="font-extrabold text-foreground">
                          المطلوب: {EGP(invoiceTotal(o).total)}
                        </span>
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {PAYMENT_METHODS.map((m) => (
                          <Button
                            key={m.id}
                            variant="secondary"
                            className="h-9 text-xs font-extrabold"
                            onClick={() => void confirmPayment(o, m.id)}
                          >
                            {m.label}
                          </Button>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  {o.payment_status === "pending_review" && (
                    <>
                      <Button
                        className="h-11 bg-emerald-600 font-extrabold text-white hover:bg-emerald-700"
                        onClick={() => void verifyTransfer(o)}
                      >
                        <CheckCircle2 className="h-4 w-4" /> تم التحقق
                      </Button>
                      <Button
                        variant="destructive"
                        className="h-11"
                        onClick={() => void rejectReceipt(o)}
                      >
                        رفض الإيصال
                      </Button>
                    </>
                  )}
                  {(o.status === "new" || o.status === "approved") && (
                    <Button className="h-11 font-extrabold" onClick={() => void prepare(o)}>
                      <ChefHat className="h-4 w-4" /> تجهيز
                    </Button>
                  )}
                  {waiting && (
                    <Button
                      className="h-11 font-extrabold"
                      disabled={!canForce}
                      onClick={() => void prepare(o, true)}
                    >
                      <ChefHat className="h-4 w-4" /> تجهيز بالتعديل بدون موافقة
                    </Button>
                  )}
                  {o.status === "preparing" && (
                    <Button
                      className="h-11 font-extrabold"
                      onClick={async () => {
                        await setStatus({ data: { id: o.id, status: "ready" } });
                        void refresh();
                      }}
                    >
                      <CheckCircle2 className="h-4 w-4" /> جاهز للاستلام
                    </Button>
                  )}
                  {o.status !== "preparing" && o.status !== "ready" && (
                    <Button variant="secondary" className="h-11" onClick={() => setEditing(o)}>
                      <Pencil className="h-4 w-4" /> تعديل الطلب
                    </Button>
                  )}
                  {!o.paid_at &&
                    (o.status === "new" || o.status === "approved" || o.status === "preparing") &&
                    (o.fulfillment === "delivery" ? (
                      <Button variant="secondary" className="h-11" onClick={() => void setFulfillment(o, "pickup")}>
                        رجّع استلام من المحل
                      </Button>
                    ) : (
                      <Button variant="secondary" className="h-11" onClick={() => void setFulfillment(o, "delivery")}>
                        توصيل
                      </Button>
                    ))}
                  <Button variant="secondary" className="h-11" onClick={() => void printOnline(o)}>
                    <Printer className="h-4 w-4" /> طباعة الفاتورة
                  </Button>
                  {o.status !== "ready" && (
                    <Button
                      variant="destructive"
                      className="h-11"
                      onClick={async () => {
                        await setStatus({ data: { id: o.id, status: "rejected" } });
                        toast.success(`تم رفض الطلب #${o.order_no}`);
                        void refresh();
                      }}
                    >
                      <Ban className="h-4 w-4" /> رفض
                    </Button>
                  )}
                </div>
              </article>
            );
          })}

          {archived.length > 0 && (
            <section className="rounded-2xl border border-border bg-card p-4">
              <h2 className="mb-2 text-sm font-extrabold text-muted-foreground">
                طلبات منتهية اليوم
              </h2>
              <div className="space-y-1 text-sm">
                {archived.map((o) => (
                  <div key={o.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      #{o.order_no} — {o.customer_name}
                      {o.table_no ? ` — ترابيزة ${o.table_no}` : ""}
                    </span>
                    <span
                      className={cn(
                        "ms-auto shrink-0 text-xs font-bold",
                        o.status === "ready" ? "text-primary" : "text-destructive",
                      )}
                    >
                      {o.paid_at
                        ? `مدفوع — ${ONLINE_PAYMENT_LABEL[o.payment_method ?? "cash"]}`
                        : ONLINE_STATUS_LABEL[o.status]}
                    </span>
                    {o.paid_at && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 shrink-0 px-2"
                        onClick={() => void printOnline(o)}
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </main>

        <aside className="w-full shrink-0 space-y-3 lg:w-[20rem]">
          <div className="rounded-2xl border border-border bg-card p-4 text-center">
            <h2 className="text-sm font-extrabold">كود QR للمنيو</h2>
            <p className="mb-3 text-[11px] text-muted-foreground">
              اطبعه وحطه على الطاولات — العميل يمسحه ويطلب من موبايله
            </p>
            {qr && (
              <img
                src={qr}
                alt="كود QR لمنيو Bulk Bun"
                width={420}
                height={420}
                className="mx-auto h-auto w-full max-w-[15rem] rounded-xl bg-white p-2"
              />
            )}
            <p className="mt-2 break-all text-[11px] font-mono text-muted-foreground bg-secondary/50 p-1.5 rounded-lg border border-border/50">{menuUrl}</p>
            <div className="mt-3 flex flex-col gap-2">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  className="h-9 text-xs font-bold gap-1.5 cursor-pointer"
                  onClick={() => {
                    navigator.clipboard.writeText(menuUrl);
                    toast.success("تم نسخ رابط المنيو بنجاح!");
                  }}
                >
                  <Copy className="h-3.5 w-3.5" /> نسخ الرابط
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  className="h-9 text-xs font-bold gap-1.5 cursor-pointer"
                  asChild
                >
                  <a href={menuUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" /> فتح المنيو
                  </a>
                </Button>
              </div>

              {qr && (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  className="h-9 text-xs font-bold gap-1.5 cursor-pointer"
                  onClick={() => {
                    const a = document.createElement("a");
                    a.href = qr;
                    a.download = "bulkbun-menu-qr.png";
                    a.click();
                    toast.success("تم بدء تنزيل كود الـ QR");
                  }}
                >
                  <Download className="h-3.5 w-3.5" /> تنزيل صورة الـ QR للطباعة
                </Button>
              )}

              <Button
                className="h-11 font-extrabold cursor-pointer"
                disabled={publishing}
                onClick={() => void publish(true)}
              >
                <UploadCloud className="h-4 w-4" />
                {publishing ? "جاري النشر…" : "نشر وتحديث المنيو للعملاء"}
              </Button>
              <Button variant="secondary" className="h-10 cursor-pointer" onClick={() => window.print()}>
                طباعة الكود
              </Button>
            </div>
            {lastPublished && (
              <p className="mt-2 text-[10px] text-muted-foreground">
                آخر نشر: {new Date(lastPublished).toLocaleTimeString("ar-EG")}
              </p>
            )}
          </div>
        </aside>
      </div>

      <EditOrderDialog
        order={editing}
        onClose={() => setEditing(null)}
        onSave={async (lines, note) => {
          if (!editing) return;
          await propose({ data: { id: editing.id, lines, ...(note ? { note } : {}) } });
          toast.success("تم إرسال التعديل للعميل وننتظر موافقته");
          setEditing(null);
          void refresh();
        }}
      />
    </div>
  );
}

function EditOrderDialog({
  order,
  onClose,
  onSave,
}: {
  order: OnlineOrderRow | null;
  onClose: () => void;
  onSave: (lines: OnlineLine[], note: string) => Promise<void>;
}) {
  const { state } = usePos();
  const [lines, setLines] = useState<OnlineLine[]>([]);
  const [note, setNote] = useState("");

  useEffect(() => {
    setLines(order ? (order.proposed_items ?? order.items) : []);
    setNote(order?.proposed_note ?? "");
  }, [order]);

  const available = useMemo(
    () => state.items.filter((i) => i.available).sort((a, b) => a.order - b.order),
    [state.items],
  );

  const bump = (itemId: string, delta: number) =>
    setLines((prev) =>
      prev
        .map((l) => (l.itemId === itemId ? { ...l, qty: l.qty + delta } : l))
        .filter((l) => l.qty > 0),
    );

  return (
    <Dialog open={!!order} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>تعديل طلب #{order?.order_no}</DialogTitle>
        </DialogHeader>

        <div className="space-y-2">
          {lines.map((l) => (
            <div key={l.itemId} className="flex items-center gap-2 rounded-xl bg-secondary/50 p-2">
              <span className="min-w-0 flex-1 truncate text-sm font-bold">{l.name}</span>
              <Button
                size="icon"
                variant="secondary"
                className="h-8 w-8"
                onClick={() => bump(l.itemId, -1)}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <span className="w-6 text-center font-extrabold">{l.qty}</span>
              <Button
                size="icon"
                variant="secondary"
                className="h-8 w-8"
                onClick={() => bump(l.itemId, 1)}
              >
                <Plus className="h-4 w-4" />
              </Button>
              <span className="w-20 text-end text-sm font-bold text-primary">
                {EGP(l.unitPrice * l.qty)}
              </span>
            </div>
          ))}
          {!lines.length && (
            <p className="text-center text-sm text-muted-foreground">الطلب فاضي — أضف صنف</p>
          )}
        </div>

        <div>
          <p className="mb-1 text-xs font-bold text-muted-foreground">إضافة صنف للطلب</p>
          <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
            {available.map((i) => (
              <button
                key={i.id}
                onClick={() =>
                  setLines((prev) =>
                    prev.some((l) => l.itemId === i.id)
                      ? prev.map((l) => (l.itemId === i.id ? { ...l, qty: l.qty + 1 } : l))
                      : [...prev, { itemId: i.id, name: i.name, unitPrice: i.price, qty: 1 }],
                  )
                }
                className="rounded-lg bg-secondary/60 px-2.5 py-1.5 text-xs font-bold hover:bg-secondary"
              >
                {i.name}
              </button>
            ))}
          </div>
        </div>

        <Input
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
          placeholder="ملاحظة للعميل (سبب التعديل)"
          className="bg-background"
        />

        <div className="flex items-center justify-between rounded-xl bg-primary/15 px-3 py-2">
          <span className="font-extrabold">إجمالي بعد التعديل</span>
          <span className="text-lg font-black text-primary">{EGP(sumLines(lines) + (order?.delivery_fee ?? 0))}</span>
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            إلغاء
          </Button>
          <Button
            className="font-extrabold"
            disabled={!lines.length}
            onClick={() => void onSave(lines, note.trim())}
          >
            إرسال التعديل للعميل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
