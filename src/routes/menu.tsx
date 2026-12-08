import { Fragment, useEffect, useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  CheckCircle2,
  ChefHat,
  Clock,
  CreditCard,
  Minus,
  Plus,
  Printer,
  ShoppingCart,
  X,
} from "lucide-react";
import { toast } from "sonner";

import logo from "@/assets/bulk-bun-logo.jpeg";
import {
  resolveOnlineItemImage,
  SANDWICH_IMAGES_MAP,
} from "@/lib/online-menu-catalog";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  getOrderStatus,
  getPublicMenu,
  placeOrder,
  respondToProposal,
} from "@/lib/online.functions";
import { getActivePromosFn, checkPromoFn } from "@/lib/promo.functions";
import { attachReceiptFn, lookupCustomerFn } from "@/lib/online.functions";
import { uploadToImgBB, shrinkImage } from "@/lib/imgbb";
import {
  ONLINE_PAYMENT_LABEL,
  ONLINE_STATUS_LABEL,
  placeOrderSchema,
  sumLines,
  type CustomerOrderView,
  type OnlineLine,
  type PublicMenu,
  type PublicMenuItem,
} from "@/lib/online-schemas";
import { EGP } from "@/lib/pos-types";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/menu")({
  head: () => ({
    meta: [
      { title: "منيو Bulk Bun | اطلب أونلاين" },
      {
        name: "description",
        content:
          "تصفّح منيو Bulk Bun التفاعلي: ساندويتشات ووجبات صحية بمكوّناتها وأسعارها، واطلب مباشرة من موبايلك.",
      },
      { property: "og:title", content: "منيو Bulk Bun | اطلب أونلاين" },
      {
        property: "og:description",
        content: "منيو تفاعلي بالصور والمكوّنات مع طلب مباشر ومتابعة حالة التجهيز.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: MenuScreen,
});

const STORAGE_KEY = "bulkbun-online-order";
/** بيانات العميل على جهازه (من غير يوزر) — آخر اسم/رقم/عنوان */
const CUSTOMER_KEY = "bulkbun-online-customer";
type SavedCustomer = { name?: string; phone?: string; address?: string; locationUrl?: string };

const BREAD_OPTIONS = [
  { key: "french", label: "خبز فرنسي", shortLabel: "فرنسي", icon: "🥖" },
  { key: "wheat", label: "قمح كامل", shortLabel: "قمح", icon: "🌾" },
  { key: "brown", label: "خبز سن", shortLabel: "سن", icon: "🥪" },
  { key: "tortilla", label: "تورتيلا", shortLabel: "تورتيلا", icon: "🫓" },
];

function MenuScreen() {
  const loadMenu = useServerFn(getPublicMenu);
  const submitOrder = useServerFn(placeOrder);
  const loadStatus = useServerFn(getOrderStatus);
  const respond = useServerFn(respondToProposal);
  const loadPromos = useServerFn(getActivePromosFn);
  const checkPromo = useServerFn(checkPromoFn);
  const reattach = useServerFn(attachReceiptFn);
  const lookupCustomer = useServerFn(lookupCustomerFn);

  const [menu, setMenu] = useState<PublicMenu>({ groups: [], items: [] });
  const [loading, setLoading] = useState(true);
  const [group, setGroup] = useState("all");
  const [cart, setCart] = useState<OnlineLine[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [tableNo, setTableNo] = useState("");
  const [sending, setSending] = useState(false);
  const [ticket, setTicket] = useState<{ id: string; token: string } | null>(null);
  const [order, setOrder] = useState<CustomerOrderView | null>(null);
  const [selectedBreads, setSelectedBreads] = useState<Record<string, string>>({});

  // ── التوصيل ──
  const [fulfillment, setFulfillment] = useState<"pickup" | "delivery">("pickup");
  const [address, setAddress] = useState("");
  const [locationUrl, setLocationUrl] = useState<string | null>(null);
  const [useSavedAddress, setUseSavedAddress] = useState(false);
  const [hasSavedAddress, setHasSavedAddress] = useState(false);
  const [locating, setLocating] = useState(false);
  const [deliveryFee, setDeliveryFee] = useState(50);

  // ── البرومو ──
  const [promos, setPromos] = useState<
    { id: string; discountPct: number; startsAt: string; endsAt: string }[]
  >([]);
  const [serverOffset, setServerOffset] = useState(0);
  const [, setTick] = useState(0);
  const [promoInput, setPromoInput] = useState("");
  const [applied, setApplied] = useState<{ code: string; pct: number } | null>(null);
  const [promoMsg, setPromoMsg] = useState<string | null>(null);

  // عنوان محفوظ برقم التليفون (الميزة ب) — السيرفر بيرجع نعم/لا بس
  useEffect(() => {
    const p = phone.trim();
    if (!/^[0-9+\s-]{8,20}$/.test(p)) {
      setHasSavedAddress(false);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      lookupCustomer({ data: { phone: p } })
        .then((r) => {
          if (alive) setHasSavedAddress(!!r.hasSaved);
        })
        .catch(() => {
          if (alive) setHasSavedAddress(false);
        });
    }, 500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [phone, lookupCustomer]);

  // ── الدفع ──
  const [payMethod, setPayMethod] = useState<"cash" | "instapay" | "vodafone">("cash");
  const [receiptUrl, setReceiptUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const r = await loadMenu({});
      if (!alive) return;
      setMenu(r.menu);
      setDeliveryFee(Number(r.deliveryFee ?? 50));
      setLoading(false);
    };
    void refresh();
    const t = setInterval(() => void refresh(), 15000);
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setTicket(JSON.parse(raw) as { id: string; token: string });
      // بيانات العميل المحفوظة على جهازه (الميزة أ)
      const cust = localStorage.getItem(CUSTOMER_KEY);
      if (cust) {
        const c = JSON.parse(cust) as SavedCustomer;
        if (c.name) setName(c.name);
        if (c.phone) setPhone(c.phone);
        if (c.address) setAddress(c.address);
        if (c.locationUrl) setLocationUrl(c.locationUrl);
      }
    } catch {
      /* ignore */
    }
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [loadMenu]);

  // متابعة حالة الطلب لحظة بلحظة
  useEffect(() => {
    if (!ticket) return;
    let alive = true;
    const tick = async () => {
      const r = await loadStatus({ data: ticket });
      if (!alive) return;
      if (!r) {
        localStorage.removeItem(STORAGE_KEY);
        setTicket(null);
        return;
      }
      setOrder(r);
    };
    void tick();
    const t = setInterval(() => void tick(), 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ticket, loadStatus]);

  const groups = useMemo(() => [...menu.groups].sort((a, b) => a.order - b.order), [menu.groups]);
  const items = useMemo(() => {
    // ترتيب المجموعات زي ما هي معرّفة، وبعدين ترتيب الصنف جوه مجموعته
    const gOrder = new Map(groups.map((g) => [g.id, g.order]));
    return [...menu.items]
      .filter((i) => i.available)
      .filter((i) => (group === "all" ? true : i.groupId === group))
      .sort((a, b) => {
        const ga = gOrder.get(a.groupId) ?? 9999;
        const gb = gOrder.get(b.groupId) ?? 9999;
        if (ga !== gb) return ga - gb;
        if (a.order !== b.order) return a.order - b.order;
        return a.name.localeCompare(b.name, "ar");
      });
  }, [menu.items, groups, group]);

  // لو صنف بقى غير متاح بعد ما العميل ضافه، يتشال من السلة تلقائيًا
  useEffect(() => {
    if (!menu.items.length) return;
    setCart((prev) => {
      const next = prev.filter((l) => {
        // "<itemId>-<breadKey>" — بنختار أطول تطابق مش أول شرطة
        const found =
          menu.items.find((i) => i.id === l.itemId) ??
          menu.items
            .filter((i) => l.itemId.startsWith(`${i.id}-`))
            .sort((a, b) => b.id.length - a.id.length)[0];
        return found?.available;
      });
      if (next.length !== prev.length) toast.error("في صنف بقى غير متاح واتشال من طلبك");
      return next.length === prev.length ? prev : next;
    });
  }, [menu.items]);

  const add = (item: PublicMenuItem, chosenBreadKey?: string) => {
    const isSandwich = Boolean(SANDWICH_IMAGES_MAP[item.id]);
    const breadKey = chosenBreadKey || selectedBreads[item.id] || (isSandwich ? "french" : "");
    const breadOption = BREAD_OPTIONS.find((b) => b.key === breadKey);
    const breadLabel = isSandwich && breadOption ? breadOption.label : "";

    const rawName = item.id === "sl-turkish" ? "تركي مدخن" : item.name;
    const lineName = breadLabel ? `${rawName} (${breadLabel})` : rawName;
    const lineId = breadLabel ? `${item.id}-${breadKey}` : item.id;

    setCart((prev) => {
      const found = prev.find((l) => l.itemId === lineId);
      if (found) return prev.map((l) => (l.itemId === lineId ? { ...l, qty: l.qty + 1 } : l));
      return [...prev, { itemId: lineId, name: lineName, unitPrice: item.price, qty: 1 }];
    });
    toast.success(`تمت إضافة ${lineName}`);
  };

  const setQty = (itemId: string, delta: number) =>
    setCart((prev) =>
      prev
        .map((l) => (l.itemId === itemId ? { ...l, qty: l.qty + delta } : l))
        .filter((l) => l.qty > 0),
    );

  // جيب البروموهات النشطة + فرق ساعة السيرفر
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await loadPromos({});
        if (!alive) return;
        setPromos(r.promos);
        setServerOffset(Date.parse(r.serverNow) - Date.now());
      } catch {
        /* تجاهل */
      }
    };
    void load();
    const t = setInterval(() => void load(), 60000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [loadPromos]);

  // نبضة كل ثانية للعدّاد
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const remainOf = (iso: string) => Date.parse(iso) - (Date.now() + serverOffset);
  const fmtRemain = (ms: number) => {
    const s2 = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s2 / 3600);
    const m = Math.floor((s2 % 3600) / 60);
    const ss = s2 % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}`
      : `${m}:${String(ss).padStart(2, "0")}`;
  };
  const bestPromo = promos.find((p) => remainOf(p.endsAt) > 0);

  const subtotal = sumLines(cart);
  const discountValue = applied
    ? Math.round(subtotal * (applied.pct / 100) * 100) / 100
    : 0;
  const fee = fulfillment === "delivery" ? deliveryFee : 0;
  const total = Math.round((Math.max(0, subtotal - discountValue) + fee) * 100) / 100;
  const count = cart.reduce((s, l) => s + l.qty, 0);

  const TRANSFER_NUMBER = "01022670540";

  const reattachReceipt = async (file: File | undefined) => {
    if (!file || !ticket) return;
    setUploading(true);
    try {
      const url = await uploadToImgBB(await shrinkImage(file));
      await reattach({ data: { id: ticket.id, token: ticket.token, receiptUrl: url } });
      const fresh = await loadStatus({ data: { id: ticket.id, token: ticket.token } });
      setOrder(fresh);
      toast.success("تم إرسال الإيصال للمراجعة");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر إرسال الإيصال");
    } finally {
      setUploading(false);
    }
  };

  const pickReceipt = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const small = await shrinkImage(file);
      const url = await uploadToImgBB(small);
      setReceiptUrl(url);
      toast.success("تم رفع صورة التحويل");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر رفع الصورة");
    } finally {
      setUploading(false);
    }
  };

  const applyPromo = async () => {
    setPromoMsg(null);
    const code = promoInput.trim();
    if (!code) return;
    try {
      const r = await checkPromo({ data: { code } });
      if (!r.ok) {
        setApplied(null);
        setPromoMsg(r.message);
        return;
      }
      setApplied({ code: r.code, pct: r.discountPct });
      setPromoMsg(null);
      toast.success(`تم تطبيق خصم ${r.discountPct}%`);
    } catch (e) {
      setPromoMsg(e instanceof Error ? e.message : "تعذر التحقق من الكود");
    }
  };

  /** مشاركة الموقع — ميزة مجانية في المتصفح بتطلع لينك خرائط جوجل */
  const shareLocation = () => {
    if (!navigator.geolocation) {
      toast.error("متصفحك مش بيدعم مشاركة الموقع — اكتب العنوان");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setLocationUrl(`https://www.google.com/maps?q=${latitude.toFixed(6)},${longitude.toFixed(6)}`);
        setLocating(false);
        toast.success("تم مشاركة الموقع");
      },
      () => {
        setLocating(false);
        toast.error("مقدرناش نجيب الموقع — اكتب العنوان");
      },
      { timeout: 8000, maximumAge: 600000 },
    );
  };

  const checkout = async () => {
    if (fulfillment === "delivery" && !useSavedAddress && !address.trim()) {
      toast.error("اكتب عنوان التوصيل");
      return;
    }
    const parsed = placeOrderSchema.safeParse({
      name,
      phone,
      lines: cart,
      ...(fulfillment === "pickup" && tableNo.trim() ? { tableNo: tableNo.trim() } : {}),
      fulfillment,
      ...(fulfillment === "delivery" && !useSavedAddress && address.trim() ? { address: address.trim() } : {}),
      ...(fulfillment === "delivery" && locationUrl ? { locationUrl } : {}),
      ...(fulfillment === "delivery" && useSavedAddress ? { useSavedAddress: true } : {}),
      ...(applied ? { promoCode: applied.code } : {}),
      paymentMethod: payMethod,
      ...(payMethod !== "cash" && receiptUrl ? { receiptUrl } : {}),
    });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "برجاء مراجعة البيانات");
      return;
    }
    setSending(true);
    try {
      const r = await submitOrder({ data: parsed.data });
      const t = { id: r.id, token: r.token };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(t));
      setTicket(t);
      setCart([]);
      setCartOpen(false);
      setApplied(null);
      setPromoInput("");
      setPromoMsg(null);
      setReceiptUrl(null);
      setPayMethod("cash");
      setFulfillment("pickup");
      setUseSavedAddress(false);
      // نحفظ بيانات العميل على جهازه للمرة الجاية (الميزة أ)
      try {
        localStorage.setItem(
          CUSTOMER_KEY,
          JSON.stringify({
            name,
            phone,
            ...(fulfillment === "delivery" && address.trim() ? { address: address.trim() } : {}),
            ...(fulfillment === "delivery" && locationUrl ? { locationUrl } : {}),
          } satisfies SavedCustomer),
        );
      } catch {
        /* ignore */
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "تعذر إرسال الطلب");
    } finally {
      setSending(false);
    }
  };

  if (order && order.status !== "rejected") {
    return (
      <OrderTracker
        order={order}
        onRespond={async (accept) => {
          if (!ticket) return;
          try {
            const r = await respond({ data: { ...ticket, accept } });
            setOrder(r);
            toast.success(accept ? "تم إرسال موافقتك للكاشير" : "تم إلغاء الطلب");
          } catch (e) {
            toast.error(e instanceof Error ? e.message : "حدث خطأ");
          }
        }}
        onReattach={(f) => void reattachReceipt(f)}
        uploading={uploading}
        onNew={() => {
          localStorage.removeItem(STORAGE_KEY);
          setTicket(null);
          setOrder(null);
        }}
      />
    );
  }

  return (
    <div className="min-h-[100dvh] bg-background pb-28">
      <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-border bg-sidebar/95 px-4 py-3 backdrop-blur">
        <img
          src={logo}
          alt="شعار Bulk Bun"
          width={44}
          height={44}
          className="h-11 w-11 rounded-xl object-cover ring-2 ring-primary/40 shadow-sm"
        />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-black brand-gradient-text tracking-wide">BULK BUN</h1>
          <p className="truncate text-[11px] font-bold text-muted-foreground">
            Healthy Sandwiches & Balanced Meals
          </p>
        </div>
        {order?.status === "rejected" && (
          <span className="rounded-lg bg-destructive/20 px-2.5 py-1 text-[11px] font-bold text-destructive">
            طلبك السابق اتلغى
          </span>
        )}
      </header>

      {promos.length > 0 && (
        <div className="border-b border-primary/25 bg-primary/10 px-4 py-2 text-center">
          {bestPromo ? (
            <p className="text-xs font-black text-primary">
              🎉 خصم {bestPromo.discountPct}% على طلبك — باقي {fmtRemain(remainOf(bestPromo.endsAt))}
            </p>
          ) : (
            <p className="text-xs font-bold text-muted-foreground">العرض ده خلص</p>
          )}
        </div>
      )}

      <div className="sticky top-[68px] z-10 flex gap-2 overflow-x-auto border-b border-border bg-background/95 px-4 py-2.5 backdrop-blur scrollbar-none">
        {[{ id: "all", name: "الكل" }, ...groups].map((g) => (
          <button
            key={g.id}
            onClick={() => setGroup(g.id)}
            className={cn(
              "shrink-0 rounded-full px-4 py-1.5 text-xs sm:text-sm font-extrabold transition-all duration-200 cursor-pointer shadow-sm",
              group === g.id
                ? "bg-primary text-primary-foreground scale-105 shadow-md shadow-primary/20"
                : "bg-secondary/70 text-muted-foreground hover:bg-secondary hover:text-foreground",
            )}
          >
            {g.name}
          </button>
        ))}
      </div>

      <main className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 max-w-7xl mx-auto">
        {loading && (
          <div className="col-span-full py-24 text-center">
            <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent"></div>
            <p className="text-sm font-bold text-muted-foreground">جاري تحميل المنيو اللحظي…</p>
          </div>
        )}
        {!loading && items.length === 0 && (
          <div className="col-span-full py-24 text-center rounded-2xl border border-dashed border-border p-8 bg-card/40">
            <p className="text-base font-bold text-foreground mb-1">المنيو غير متاح حالياً</p>
            <p className="text-xs text-muted-foreground">برجاء مراجعة الكاشير أو المحاولة بعد قليل.</p>
          </div>
        )}
        {items.map((item, idx) => {
          const isSandwich = Boolean(SANDWICH_IMAGES_MAP[item.id]);
          const showHeader =
            group === "all" && (idx === 0 || items[idx - 1]?.groupId !== item.groupId);
          const currentBread = selectedBreads[item.id] || "french";
          const groupName = groups.find((g) => g.id === item.groupId)?.name ?? "";
          const itemImg = resolveOnlineItemImage(item, currentBread, groupName);
          const displayName = item.id === "sl-turkish" ? "تركي مدخن" : item.name;

          return (
            <Fragment key={item.id}>
              {showHeader && (
                <div className="col-span-full mt-2 flex items-center gap-3">
                  <h2 className="text-lg font-black text-foreground">
                    {groups.find((g) => g.id === item.groupId)?.name}
                  </h2>
                  <span className="h-px flex-1 bg-border" />
                  <span className="text-[11px] font-bold text-muted-foreground">
                    {items.filter((x) => x.groupId === item.groupId).length} صنف
                  </span>
                </div>
              )}
            <article
              key={item.id}
              className={cn(
                "group flex flex-col justify-between overflow-hidden rounded-2xl border border-border/80 bg-card shadow-sm hover:shadow-md transition-all duration-300 hover:border-primary/40",
                !item.available && "opacity-60 grayscale",
              )}
            >
              <div>
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted/40">
                  <img
                    src={itemImg}
                    alt={displayName}
                    loading="lazy"
                    width={800}
                    height={600}
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                  />
                  <span className="absolute top-2.5 end-2.5 rounded-full bg-background/90 backdrop-blur-md px-3 py-1 text-sm font-black text-primary shadow-sm border border-border/60">
                    {EGP(item.price)}
                  </span>
                </div>

                <div className="space-y-2.5 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-base font-black text-foreground">{displayName}</h2>
                  </div>

                  {item.desc && (
                    <p className="text-xs leading-relaxed text-muted-foreground line-clamp-2">
                      {item.desc}
                    </p>
                  )}

                  {/* تبديل نوع الخبز التفاعلي للساندوتشات */}
                  {isSandwich && (
                    <div className="pt-1 border-t border-border/40">
                      <p className="text-[11px] font-bold text-muted-foreground mb-1.5 flex items-center justify-between">
                        <span>اختر نوع الخبز:</span>
                        <span className="text-[10px] text-primary font-extrabold">
                          {BREAD_OPTIONS.find((b) => b.key === currentBread)?.label}
                        </span>
                      </p>
                      <div className="grid grid-cols-4 gap-1">
                        {BREAD_OPTIONS.map((b) => {
                          const isActive = currentBread === b.key;
                          return (
                            <button
                              key={b.key}
                              type="button"
                              onClick={() =>
                                setSelectedBreads((prev) => ({ ...prev, [item.id]: b.key }))
                              }
                              className={cn(
                                "flex flex-col items-center justify-center rounded-lg py-1.5 px-1 text-[10px] font-bold transition-all border cursor-pointer",
                                isActive
                                  ? "bg-primary text-primary-foreground border-primary shadow-sm scale-100"
                                  : "bg-secondary/40 text-muted-foreground border-border hover:bg-secondary hover:text-foreground",
                              )}
                            >
                              <span className="text-xs leading-none mb-0.5">{b.icon}</span>
                              <span className="truncate w-full text-center">{b.shortLabel}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {!!item.ingredients?.length && !isSandwich && (
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      <span className="font-bold text-foreground">المكونات: </span>
                      {item.ingredients.join(" • ")}
                    </p>
                  )}
                </div>
              </div>

              <div className="p-3.5 pt-0">
                <Button
                  className="h-10 w-full font-extrabold shadow-sm gap-1.5 transition-all"
                  disabled={!item.available}
                  onClick={() => add(item, currentBread)}
                >
                  {item.available ? (
                    <>
                      <Plus className="h-4 w-4" /> أضف للطلب
                    </>
                  ) : (
                    "غير متاح حاليًا"
                  )}
                </Button>
              </div>
            </article>
            </Fragment>
          );
        })}
      </main>

      {count > 0 && !cartOpen && (
        <button
          onClick={() => setCartOpen(true)}
          className="fixed inset-x-4 bottom-4 z-30 flex items-center justify-between rounded-2xl bg-primary px-5 py-4 text-primary-foreground shadow-lg"
        >
          <span className="flex items-center gap-2 font-extrabold">
            <ShoppingCart className="h-5 w-5" /> {count} صنف
          </span>
          <span className="text-lg font-black">{EGP(total)}</span>
        </button>
      )}

      {cartOpen && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/60">
          <div className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl border-t border-border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-extrabold">طلبك</h2>
              <Button variant="ghost" size="icon" onClick={() => setCartOpen(false)}>
                <X className="h-5 w-5" />
              </Button>
            </div>
            <div className="space-y-2">
              {cart.map((l) => (
                <div
                  key={l.itemId}
                  className="flex items-center gap-3 rounded-xl bg-secondary/50 p-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold">{l.name}</p>
                    <p className="text-[11px] text-muted-foreground">{EGP(l.unitPrice)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="icon"
                      variant="secondary"
                      className="h-8 w-8"
                      onClick={() => setQty(l.itemId, -1)}
                    >
                      <Minus className="h-4 w-4" />
                    </Button>
                    <span className="w-6 text-center font-extrabold">{l.qty}</span>
                    <Button
                      size="icon"
                      variant="secondary"
                      className="h-8 w-8"
                      onClick={() => setQty(l.itemId, 1)}
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                  <span className="w-20 shrink-0 text-end text-sm font-extrabold text-primary">
                    {EGP(l.unitPrice * l.qty)}
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-4 space-y-2">
              <Input
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                placeholder="اسمك"
                className="h-12 bg-background"
              />
              <Input
                value={phone}
                maxLength={20}
                inputMode="tel"
                onChange={(e) => setPhone(e.target.value)}
                placeholder="رقم التليفون"
                className="h-12 bg-background"
              />
              {fulfillment === "pickup" && (
              <Input
                value={tableNo}
                maxLength={10}
                inputMode="numeric"
                onChange={(e) => setTableNo(e.target.value)}
                placeholder="رقم الترابيزة (اختياري — لو قاعد في الصالة)"
                className="h-12 bg-background"
              />
              )}
            </div>

            {/* طريقة الاستلام */}
            <div className="mt-4 space-y-2">
              <p className="text-xs font-bold text-muted-foreground">طريقة الاستلام</p>
              <div className="grid grid-cols-2 gap-2">
                {([
                  { id: "pickup", label: "استلام من المحل" },
                  { id: "delivery", label: `توصيل (+${deliveryFee} ج.م)` },
                ] as const).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFulfillment(f.id);
                      setUseSavedAddress(false);
                    }}
                    className={
                      "h-11 rounded-xl border text-xs font-black transition-all " +
                      (fulfillment === f.id
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background text-muted-foreground")
                    }
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {fulfillment === "delivery" && (
                <div className="space-y-2 rounded-xl border border-border bg-background p-3">
                  {useSavedAddress ? (
                    <div className="flex items-center justify-between rounded-lg bg-primary/10 px-3 py-2 text-xs font-bold text-primary">
                      <span>نوصّل لنفس عنوانك المحفوظ</span>
                      <button
                        type="button"
                        className="font-bold text-destructive"
                        onClick={() => setUseSavedAddress(false)}
                      >
                        تغيير
                      </button>
                    </div>
                  ) : (
                    <Input
                      value={address}
                      maxLength={250}
                      onChange={(e) => {
                        setAddress(e.target.value);
                        setUseSavedAddress(false);
                      }}
                      placeholder="العنوان بالتفصيل (شارع / علامة مميزة قريبة)"
                      className="h-12 bg-background"
                    />
                  )}

                  {hasSavedAddress && !useSavedAddress && !address.trim() && (
                    <button
                      type="button"
                      onClick={() => setUseSavedAddress(true)}
                      className="h-10 w-full rounded-xl bg-primary/10 text-xs font-black text-primary"
                    >
                      نوصّل لنفس عنوانك المحفوظ
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={shareLocation}
                    disabled={locating}
                    className="h-10 w-full rounded-xl bg-secondary text-xs font-black"
                  >
                    {locating
                      ? "بنجيب الموقع…"
                      : locationUrl
                        ? "تم مشاركة الموقع — تحديث"
                        : "مشاركة موقعي (اختياري)"}
                  </button>
                  <p className="text-[11px] text-muted-foreground">هنأكد الطلب على رقمك قبل التوصيل.</p>
                </div>
              )}
            </div>

            <div className="mt-4 space-y-2">
              <p className="text-xs font-bold text-muted-foreground">طريقة الدفع</p>
              <div className="grid grid-cols-3 gap-2">
                {([
                  { id: "cash", label: "عند الاستلام" },
                  { id: "instapay", label: "إنستا باي" },
                  { id: "vodafone", label: "فودافون كاش" },
                ] as const).map((m) => (
                  <button
                    key={m.id}
                    onClick={() => setPayMethod(m.id)}
                    className={
                      "h-11 rounded-xl border text-xs font-black transition-all " +
                      (payMethod === m.id
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background text-muted-foreground")
                    }
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {payMethod !== "cash" && (
                <div className="space-y-2 rounded-xl border border-border bg-background p-3">
                  <p className="text-[11px] font-bold text-muted-foreground">
                    حوّل المبلغ على الرقم ده ثم ارفق صورة التحويل
                  </p>
                  <div className="flex items-center justify-between rounded-lg bg-primary/10 px-3 py-2">
                    <span className="font-black tracking-wider text-primary" dir="ltr">
                      {TRANSFER_NUMBER}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8 text-[11px] font-bold"
                      onClick={() => {
                        void navigator.clipboard?.writeText(TRANSFER_NUMBER);
                        toast.success("تم نسخ الرقم");
                      }}
                    >
                      نسخ
                    </Button>
                  </div>

                  <label className="flex h-11 cursor-pointer items-center justify-center rounded-xl bg-secondary text-xs font-black text-foreground">
                    {uploading ? "جاري الرفع…" : receiptUrl ? "تغيير صورة التحويل" : "ارفق صورة التحويل 📎"}
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => void pickReceipt(e.target.files?.[0])}
                    />
                  </label>

                  {receiptUrl && (
                    <div className="flex items-center gap-2">
                      <img src={receiptUrl} alt="إيصال التحويل" className="h-20 w-20 rounded-lg object-cover" />
                      <span className="text-[11px] font-bold text-primary">تم رفع الإيصال ✅</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-4 space-y-2">
              {applied ? (
                <div className="flex items-center justify-between rounded-xl bg-primary/10 px-3 py-2">
                  <span className="text-sm font-black text-primary">
                    كود {applied.code} — خصم {applied.pct}%
                  </span>
                  <button
                    onClick={() => {
                      setApplied(null);
                      setPromoInput("");
                      setPromoMsg(null);
                    }}
                    className="text-[11px] font-bold text-destructive"
                  >
                    إزالة
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Input
                    value={promoInput}
                    maxLength={24}
                    onChange={(e) => setPromoInput(e.target.value)}
                    placeholder="كود الخصم (اختياري)"
                    className="h-11 bg-background"
                  />
                  <Button
                    variant="secondary"
                    className="h-11 px-4 text-xs font-black"
                    disabled={!promoInput.trim()}
                    onClick={() => void applyPromo()}
                  >
                    تطبيق
                  </Button>
                </div>
              )}
              {promoMsg && <p className="text-[11px] font-bold text-destructive">{promoMsg}</p>}
            </div>

            <div className="mt-4 space-y-1">
              {discountValue > 0 && (
                <>
                  <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
                    <span>قبل الخصم</span>
                    <span className="line-through">{EGP(subtotal)}</span>
                  </div>
                  <div className="flex items-center justify-between px-1 text-xs font-bold text-primary">
                    <span>خصم {applied?.pct}%</span>
                    <span>- {EGP(discountValue)}</span>
                  </div>
                </>
              )}
            </div>

            {fee > 0 && (
              <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
                <span>توصيل</span>
                <span>+ {EGP(fee)}</span>
              </div>
            )}

            <div className="mt-2 flex items-center justify-between rounded-xl bg-primary/15 px-4 py-3">
              <span className="font-extrabold">الإجمالي</span>
              <span className="text-xl font-black text-primary">{EGP(total)}</span>
            </div>

            <Button
              className="mt-3 h-14 w-full text-base font-extrabold"
              disabled={sending || uploading || !cart.length || (payMethod !== "cash" && !receiptUrl)}
              onClick={() => void checkout()}
            >
              {sending ? "جاري الإرسال…" : "إرسال الطلب للكاشير"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function OrderTracker({
  order,
  onRespond,
  onNew,
  onReattach,
  uploading,
}: {
  order: CustomerOrderView;
  onRespond: (accept: boolean) => Promise<void>;
  onReattach: (file: File | undefined) => void;
  uploading: boolean;
  onNew: () => void;
}) {
  const waiting = order.status === "awaiting_customer";
  const lines = waiting ? (order.proposedItems ?? order.items) : order.items;
  const total = waiting ? (order.proposedTotal ?? order.total) : order.total;

  return (
    <div className="min-h-[100dvh] bg-background p-4">
      <div className="mx-auto max-w-md space-y-4">
        <div className="flex flex-col items-center gap-2 rounded-3xl border border-border bg-card p-6 text-center">
          <img
            src={logo}
            alt="شعار Bulk Bun"
            width={64}
            height={64}
            className="h-16 w-16 rounded-2xl object-cover ring-2 ring-primary/40"
          />
          <p className="text-xs text-muted-foreground">رقم طلبك</p>
          <p className="text-5xl font-black text-primary">#{order.orderNo}</p>
          {order.fulfillment === "delivery" && (
            <p className="text-xs font-extrabold text-primary">توصيل إلى: {order.address}</p>
          )}
          {order.tableNo && (
            <p className="text-xs font-extrabold text-primary">ترابيزة {order.tableNo}</p>
          )}
          <div
            className={cn(
              "mt-1 flex items-center gap-2 rounded-full px-4 py-2 text-sm font-extrabold",
              order.status === "preparing"
                ? "bg-primary/20 text-primary"
                : order.status === "ready"
                  ? "bg-primary text-primary-foreground"
                  : "bg-secondary text-foreground",
            )}
          >
            {order.status === "preparing" ? (
              <ChefHat className="h-4 w-4" />
            ) : order.status === "ready" ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : (
              <Clock className="h-4 w-4" />
            )}
            {order.status === "preparing" ? "جاري تجهيز طلبك" : ONLINE_STATUS_LABEL[order.status]}
          </div>
          <p className="text-[11px] text-muted-foreground">
            استلم طلبك من الكاشير برقم الفاتورة ده
          </p>
        </div>

        {waiting && (
          <div className="space-y-3 rounded-2xl border-2 border-primary bg-card p-4">
            <p className="text-sm font-extrabold text-primary">
              الكاشير عدّل على طلبك ومحتاج موافقتك
            </p>
            {order.proposedNote && (
              <p className="rounded-xl bg-secondary/60 p-3 text-sm">{order.proposedNote}</p>
            )}
            <div className="flex gap-2">
              <Button className="h-12 flex-1 font-extrabold" onClick={() => void onRespond(true)}>
                موافق على التعديل
              </Button>
              <Button
                variant="destructive"
                className="h-12 flex-1 font-extrabold"
                onClick={() => void onRespond(false)}
              >
                رفض وإلغاء
              </Button>
            </div>
          </div>
        )}

        {order.paymentStatus === "pending_review" && (
          <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 text-center">
            <p className="text-xs font-black text-amber-400">⏳ بانتظار تأكيد التحويل من الكاشير</p>
          </div>
        )}

        {order.paymentStatus === "rejected" && (
          <div className="space-y-2 rounded-2xl border border-destructive/40 bg-destructive/10 p-3 text-center">
            <p className="text-xs font-black text-destructive">
              الإيصال مرفوض{order.rejectNote ? `: ${order.rejectNote}` : ""}
            </p>
            <label className="flex h-11 cursor-pointer items-center justify-center rounded-xl bg-secondary text-xs font-black">
              {uploading ? "جاري الرفع…" : "ارفع صورة تانية 📎"}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => onReattach(e.target.files?.[0])}
              />
            </label>
          </div>
        )}

        <div
          className={cn(
            "rounded-2xl border p-4 text-center",
            order.paidAt ? "border-primary bg-primary/10" : "border-dashed border-border bg-card",
          )}
        >
          {order.paidAt ? (
            <>
              <p className="flex items-center justify-center gap-2 text-sm font-extrabold text-primary">
                <CreditCard className="h-4 w-4" /> تم الدفع —{" "}
                {ONLINE_PAYMENT_LABEL[order.paymentMethod ?? "cash"]}
              </p>
              <p className="mt-1 text-2xl font-black text-primary">
                {EGP(order.paidAmount ?? order.total)}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {new Date(order.paidAt).toLocaleString("ar-EG")}
              </p>
            </>
          ) : (
            <>
              <p className="flex items-center justify-center gap-2 text-sm font-extrabold">
                <CreditCard className="h-4 w-4" /> الدفع عند الاستلام
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                ادفع للكاشير كاش أو فودافون كاش أو انستا باي أو فيزا، وهيأكد الدفع وتظهرلك فاتورتك
                هنا فورًا.
              </p>
            </>
          )}
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="mb-2 text-sm font-extrabold">
            {order.paidAt ? `فاتورة رقم #${order.orderNo}` : "تفاصيل الطلب"}
          </p>
          <div className="space-y-2">
            {lines.map((l) => (
              <div key={l.itemId} className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate">
                  {l.qty} × {l.name}
                </span>
                <span className="shrink-0 font-bold text-primary">{EGP(l.unitPrice * l.qty)}</span>
              </div>
            ))}
          </div>
          {order.deliveryFee > 0 && (
            <div className="mt-2 flex items-center justify-between px-1 text-xs text-muted-foreground">
              <span>توصيل</span>
              <span className="font-bold">{EGP(order.deliveryFee)}</span>
            </div>
          )}
          <div className="mt-3 flex items-center justify-between rounded-xl bg-primary/15 px-3 py-2">
            <span className="font-extrabold">الإجمالي</span>
            <span className="text-lg font-black text-primary">{EGP(total)}</span>
          </div>
        </div>

        {order.paidAt && (
          <Button
            variant="secondary"
            className="h-12 w-full font-extrabold"
            onClick={() => window.print()}
          >
            <Printer className="h-4 w-4" /> طباعة / حفظ الفاتورة
          </Button>
        )}

        <Button variant="secondary" className="h-12 w-full font-extrabold" onClick={onNew}>
          طلب جديد
        </Button>
      </div>
    </div>
  );
}
