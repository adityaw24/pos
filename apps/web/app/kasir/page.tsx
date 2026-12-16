"use client";

import {
  Armchair,
  Banknote,
  ChefHat,
  CircleCheck,
  Clock,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Minus,
  Plus,
  ReceiptText,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  Store,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { useOutletSocket } from "@/hooks/use-outlet-socket";
import { api, ApiError } from "@/lib/api";

type Me = {
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "cashier" | "kitchen";
  outletId: string;
  outlet: { name: string; taxRateBps: number; serviceChargeBps: number } | null;
};

type Category = { id: string; name: string };

type Product = {
  id: string;
  name: string;
  price: number;
  categoryId: string | null;
  trackStock: boolean;
  stock: number;
  imageUrl: string | null;
};

type CheckoutResult = {
  order: {
    id: string;
    invoiceNo: string;
    subtotal: number;
    serviceCharge: number;
    tax: number;
    total: number;
  };
  payment: { cashReceived: number; changeAmount: number };
};

type Shift = {
  id: string;
  openingCash: number;
  expectedCash: number | null;
  closingCash: number | null;
  openedAt: string;
  closedAt: string | null;
};

type ShiftSummary = {
  orderCount: number;
  cashSales: number;
  expectedCash: number;
  difference?: number;
};

type ShiftState = { shift: Shift | null; summary?: ShiftSummary };

type Receipt = {
  order: { invoiceNo: string; total: number };
  payment: { cashReceived: number; changeAmount: number };
};

type QueueOrder = {
  id: string;
  invoiceNo: string;
  status: string;
  paymentStatus: string;
  customerName: string | null;
  note: string | null;
  total: number;
  createdAt: string;
  tableName: string | null;
  items: { name: string; qty: number; lineTotal: number }[];
  // Manual transfer proof waiting for the cashier; proofUrl is a short-lived signed link.
  transferProof: { paymentId: string; proofUrl: string } | null;
};

type QueueAction = { id: string; kind: "pay" | "cancel" };

const KITCHEN_LABEL: Record<string, { text: string; tone: string }> = {
  preparing: { text: "Diproses dapur", tone: "bg-warning-soft text-warning" },
  ready: { text: "Siap diantar", tone: "bg-primary-soft text-primary" },
  served: { text: "Sudah disajikan", tone: "bg-surface-2 text-muted" },
};

const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });
const clockWithZone = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit", timeZoneName: "short" });

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

const formatRupiah = (value: number) => rupiah.format(value);

const QUICK_CASH = [20_000, 50_000, 100_000];
const TOO_MANY_REQUESTS = "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.";
const LOW_STOCK = 5;

export default function KasirPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [activeCategory, setActiveCategory] = useState("all");
  const [cart, setCart] = useState<Record<string, number>>({});
  const [cashInput, setCashInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [realtime, setRealtime] = useState(false);
  const [shiftState, setShiftState] = useState<ShiftState | null>(null);
  const [openingInput, setOpeningInput] = useState("");
  const [closingInput, setClosingInput] = useState("");
  const [shiftPending, setShiftPending] = useState(false);
  const [shiftError, setShiftError] = useState<string | null>(null);
  const [closeDialog, setCloseDialog] = useState(false);
  const [closedResult, setClosedResult] = useState<ShiftState | null>(null);
  const [queue, setQueue] = useState<QueueOrder[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueAction, setQueueAction] = useState<QueueAction | null>(null);
  const [queueInput, setQueueInput] = useState("");
  const [queuePending, setQueuePending] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [queueLoadError, setQueueLoadError] = useState<string | null>(null);
  const canQueue = me !== null && me.role !== "kitchen";

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        router.replace("/login");
        return true;
      }
      return false;
    },
    [router],
  );

  const loadProducts = useCallback(() => {
    api<Product[]>("/api/products")
      .then(setProducts)
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat produk.");
      });
  }, [handleAuthError]);

  const loadShift = useCallback(() => {
    api<ShiftState>("/api/shifts/current")
      .then(setShiftState)
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setShiftError("Gagal memuat status shift.");
      });
  }, [handleAuthError]);

  const loadAll = useCallback(() => {
    api<Me>("/api/me")
      .then(async (meData) => {
        // Kitchen accounts can't use shifts or checkout (the API answers 403), so send them to their screen.
        if (meData.role === "kitchen") {
          router.replace("/dapur");
          return;
        }
        const [categoryData, productData, shiftData] = await Promise.all([
          api<Category[]>("/api/categories"),
          api<Product[]>("/api/products"),
          api<ShiftState>("/api/shifts/current"),
        ]);
        setMe(meData);
        setCategories(categoryData);
        setProducts(productData);
        setShiftState(shiftData);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat data kasir.");
      });
  }, [handleAuthError, router]);

  const loadQueue = useCallback(() => {
    api<{ orders: QueueOrder[] }>("/api/orders/queue")
      .then((data) => {
        setQueue(data.orders);
        setQueueLoadError(null);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setQueueLoadError("Gagal memuat antrean meja.");
      });
  }, [handleAuthError]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (canQueue) loadQueue();
  }, [canQueue, loadQueue]);

  useOutletSocket({
    enabled: me !== null,
    onEvent: (event) => {
      if (event.type === "connected") setRealtime(true);
      if (event.type === "order.paid" || event.type === "product.updated") loadProducts();
      if (event.type === "category.updated" || event.type === "outlet.updated") loadAll();
      if (event.type === "order.created" || event.type === "order.cancelled") loadProducts();
      if (
        canQueue &&
        (event.type === "order.created" ||
          event.type === "order.paid" ||
          event.type === "order.cancelled" ||
          event.type === "payment.proof" ||
          event.type === "payment.rejected")
      ) {
        loadQueue();
      }
    },
    onReconnect: () => {
      loadAll();
      if (canQueue) loadQueue();
    },
  });

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const visibleProducts =
    activeCategory === "all" ? products : products.filter((p) => p.categoryId === activeCategory);

  const cartLines = Object.entries(cart).flatMap(([id, qty]) => {
    const product = productById.get(id);
    return product ? [{ product, qty }] : [];
  });

  // Estimate only, using the same formula as the server; the server's total is final.
  const subtotal = cartLines.reduce((sum, line) => sum + line.product.price * line.qty, 0);
  const serviceCharge = Math.round((subtotal * (me?.outlet?.serviceChargeBps ?? 0)) / 10_000);
  const tax = Math.round(((subtotal + serviceCharge) * (me?.outlet?.taxRateBps ?? 0)) / 10_000);
  const total = subtotal + serviceCharge + tax;
  const cash = Number(cashInput) || 0;
  const shift = shiftState?.shift ?? null;
  const canPay = shift !== null && cartLines.length > 0 && cash >= total && !pending;
  const counted = Number(closingInput) || 0;
  const expectedCash = shiftState?.summary?.expectedCash ?? 0;
  const itemCount = cartLines.reduce((sum, line) => sum + line.qty, 0);
  const taxPercent = (me?.outlet?.taxRateBps ?? 0) / 100;

  function setQty(product: Product, qty: number) {
    const max = product.trackStock ? product.stock : 999;
    setCart((prev) => {
      const next = { ...prev };
      const clamped = Math.min(qty, max);
      if (clamped <= 0) delete next[product.id];
      else next[product.id] = clamped;
      return next;
    });
  }

  async function handlePay() {
    if (!canPay) return;
    setPending(true);
    setError(null);
    try {
      const result = await api<CheckoutResult>("/api/orders/checkout", {
        method: "POST",
        body: JSON.stringify({
          items: cartLines.map((line) => ({ productId: line.product.id, qty: line.qty })),
          cashReceived: cash,
        }),
      });
      setReceipt(result);
      setCart({});
      setCashInput("");
    } catch (err) {
      if (!handleAuthError(err)) {
        if (err instanceof ApiError && err.status === 429) {
          setError(TOO_MANY_REQUESTS);
        } else if (err instanceof ApiError && err.status === 409 && err.message === "Open a shift first") {
          setError("Shift belum dibuka. Buka shift dulu sebelum menerima pembayaran.");
        } else if (err instanceof ApiError && err.status === 409) {
          setError("Stok tidak mencukupi. Daftar produk sudah diperbarui, cek keranjang.");
        } else {
          setError(err instanceof ApiError ? err.message : "Pembayaran gagal. Coba lagi.");
        }
      }
    } finally {
      setPending(false);
      loadProducts();
      loadShift();
    }
  }

  async function handleOpenShift() {
    setShiftPending(true);
    setShiftError(null);
    try {
      const result = await api<ShiftState>("/api/shifts/open", {
        method: "POST",
        body: JSON.stringify({ openingCash: Number(openingInput) || 0 }),
      });
      setShiftState(result);
      setOpeningInput("");
      setError(null);
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && err.status === 409) loadShift();
      else if (err instanceof ApiError && err.status === 429) setShiftError(TOO_MANY_REQUESTS);
      else setShiftError("Gagal membuka shift. Coba lagi.");
    } finally {
      setShiftPending(false);
    }
  }

  function openCloseDialog() {
    setClosingInput("");
    setClosedResult(null);
    setShiftError(null);
    setCloseDialog(true);
    loadShift();
  }

  function dismissCloseDialog() {
    if (shiftPending) return;
    setCloseDialog(false);
    setClosedResult(null);
  }

  async function handleCloseShift() {
    if (closingInput === "") return;
    setShiftPending(true);
    setShiftError(null);
    try {
      const result = await api<ShiftState>("/api/shifts/close", {
        method: "POST",
        body: JSON.stringify({ closingCash: counted }),
      });
      setClosedResult(result);
      setShiftState({ shift: null });
      setCashInput("");
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && err.status === 409) {
        setShiftError("Shift ini sudah ditutup.");
        loadShift();
      } else if (err instanceof ApiError && err.status === 429) {
        setShiftError(TOO_MANY_REQUESTS);
      } else {
        setShiftError("Gagal menutup shift. Coba lagi.");
      }
    } finally {
      setShiftPending(false);
    }
  }

  function openQueue() {
    setQueueOpen(true);
    setQueueAction(null);
    setQueueError(null);
    loadQueue();
  }

  function dismissQueue() {
    if (queuePending) return;
    setQueueOpen(false);
    setQueueAction(null);
  }

  function startQueueAction(id: string, kind: QueueAction["kind"]) {
    setQueueAction({ id, kind });
    setQueueInput("");
    setQueueError(null);
  }

  async function handleQueuePay(order: QueueOrder) {
    const cashReceived = Number(queueInput) || 0;
    if (queuePending || cashReceived < order.total) return;
    setQueuePending(true);
    setQueueError(null);
    try {
      const result = await api<Receipt>(`/api/orders/${order.id}/pay-cash`, {
        method: "POST",
        body: JSON.stringify({ cashReceived }),
      });
      setReceipt(result);
      setQueueAction(null);
      setQueueOpen(false);
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && err.status === 409 && err.message === "Open a shift first") {
        setQueueError("Shift belum dibuka. Buka shift dulu sebelum menerima pembayaran.");
      } else if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        setQueueAction(null);
        setQueueError("Order ini sudah dibayar atau dibatalkan. Antrean sudah diperbarui.");
      } else if (err instanceof ApiError && err.status === 400) {
        setQueueError("Uang diterima kurang dari total.");
      } else if (err instanceof ApiError && err.status === 429) {
        setQueueError(TOO_MANY_REQUESTS);
      } else {
        setQueueError("Gagal menerima pembayaran. Coba lagi.");
      }
    } finally {
      setQueuePending(false);
      loadQueue();
      loadShift();
    }
  }

  async function handleQueueCancel(order: QueueOrder) {
    const reason = queueInput.trim();
    if (queuePending || !reason) return;
    setQueuePending(true);
    setQueueError(null);
    try {
      await api(`/api/orders/${order.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      setQueueAction(null);
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        setQueueAction(null);
        setQueueError("Order ini sudah dibayar atau dibatalkan. Antrean sudah diperbarui.");
      } else if (err instanceof ApiError && err.status === 400) {
        setQueueError("Isi alasan pembatalan.");
      } else if (err instanceof ApiError && err.status === 429) {
        setQueueError(TOO_MANY_REQUESTS);
      } else {
        setQueueError("Gagal membatalkan order. Coba lagi.");
      }
    } finally {
      setQueuePending(false);
      loadQueue();
      loadProducts();
    }
  }

  async function handleTransferProof(order: QueueOrder, decision: "confirm" | "reject") {
    const proof = order.transferProof;
    if (queuePending || !proof) return;
    const ok = window.confirm(
      decision === "confirm"
        ? `Sudah cek mutasi rekening dan ${formatRupiah(order.total)} benar-benar masuk? Order ${order.invoiceNo} akan ditandai lunas.`
        : `Tolak bukti transfer ${order.invoiceNo}? Customer diminta upload ulang.`,
    );
    if (!ok) return;
    setQueuePending(true);
    setQueueError(null);
    setQueueAction(null);
    try {
      await api(`/api/payments/${proof.paymentId}/${decision}`, { method: "POST" });
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        setQueueError("Bukti ini sudah diproses, atau order sudah dibayar/dibatalkan. Antrean sudah diperbarui.");
      } else {
        setQueueError(
          decision === "confirm" ? "Gagal mengonfirmasi transfer. Coba lagi." : "Gagal menolak bukti. Coba lagi.",
        );
      }
    } finally {
      setQueuePending(false);
      loadQueue();
    }
  }

  async function handleLogout() {
    await api("/api/auth/sign-out", { method: "POST", body: "{}" }).catch(() => null);
    router.replace("/login");
  }

  if (loadError) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-6 text-center shadow-sm">
          <p role="alert" className="text-sm font-medium text-danger">
            {loadError}
          </p>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              loadAll();
            }}
            className="w-full rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
          >
            Coba lagi
          </button>
        </div>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <p className="animate-pulse text-sm text-muted">Memuat kasir...</p>
      </main>
    );
  }

  const canManage = me.role === "owner" || me.role === "admin";

  return (
    <div className="flex min-h-dvh flex-1 flex-col lg:h-dvh">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Store className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight">
              {me.outlet?.name ?? "Kasir"}
            </h1>
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${realtime ? "bg-primary" : "animate-pulse bg-warning"}`}
                title={realtime ? "Realtime terhubung" : "Menghubungkan realtime"}
                aria-hidden="true"
              />
              <span className="sr-only">
                {realtime ? "Realtime terhubung." : "Menghubungkan realtime."}
              </span>
              <span className="truncate">
                {me.name} · <span className="capitalize">{me.role}</span>
              </span>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {shift && (
            <button
              type="button"
              onClick={openCloseDialog}
              aria-label={`Shift sejak ${clockWithZone.format(new Date(shift.openedAt))}. Tutup shift`}
              title={`Shift dibuka ${clockWithZone.format(new Date(shift.openedAt))} (zona waktu perangkat ini)`}
              className="inline-flex items-center gap-2 rounded-xl border border-primary/30 bg-primary-soft px-3 py-2 text-sm font-medium text-primary transition-colors hover:border-primary"
            >
              <Clock className="h-4 w-4" aria-hidden="true" />
              <span className="tabular-nums">
                <span className="hidden sm:inline">Shift sejak </span>
                {clockWithZone.format(new Date(shift.openedAt))}
              </span>
              <span className="hidden lg:inline">· Tutup shift</span>
            </button>
          )}
          {canQueue && (
            <button
              type="button"
              onClick={openQueue}
              aria-label={`Antrean meja, ${queue.length} order belum dibayar`}
              className="relative inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
            >
              <Armchair className="h-4 w-4" aria-hidden="true" />
              <span className="hidden md:inline">Antrean</span>
              {queue.length > 0 && (
                <span
                  className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1 text-[11px] font-bold text-surface shadow-sm tabular-nums"
                  aria-hidden="true"
                >
                  {queue.length}
                </span>
              )}
            </button>
          )}
          <Link
            href="/dapur"
            aria-label="Layar dapur"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
          >
            <ChefHat className="h-4 w-4" aria-hidden="true" />
            <span className="hidden md:inline">Dapur</span>
          </Link>
          <ThemeToggle />
          <Link
            href="/riwayat"
            aria-label="Riwayat transaksi"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
          >
            <ReceiptText className="h-4 w-4" aria-hidden="true" />
            <span className="hidden md:inline">Riwayat</span>
          </Link>
          {canManage && (
            <Link
              href="/kelola"
              aria-label="Kelola produk"
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              <span className="hidden md:inline">Kelola produk</span>
            </Link>
          )}
          <Link
            href="/pengaturan"
            aria-label="Pengaturan"
            title="Pengaturan"
            className="inline-flex items-center rounded-xl border border-border bg-surface px-3 py-2 transition-colors hover:bg-surface-2"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
          </Link>
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Keluar"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-danger-soft hover:text-danger"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span className="hidden md:inline">Keluar</span>
          </button>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="min-h-0 flex-1 space-y-5 p-4 sm:p-6 lg:overflow-y-auto">
          <nav
            className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6"
            aria-label="Kategori"
          >
            {[{ id: "all", name: "Semua" }, ...categories].map((category) => {
              const active = activeCategory === category.id;
              return (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => setActiveCategory(category.id)}
                  aria-pressed={active}
                  className={`shrink-0 whitespace-nowrap rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${
                    active
                      ? "border-transparent bg-primary text-primary-foreground shadow-sm"
                      : "border-border bg-surface text-muted hover:border-primary/40 hover:text-foreground"
                  }`}
                >
                  {category.name}
                </button>
              );
            })}
          </nav>

          {visibleProducts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border p-10 text-center">
              <ShoppingBag className="h-8 w-8 text-muted" aria-hidden="true" />
              <p className="text-sm text-muted">Belum ada produk aktif di kategori ini.</p>
            </div>
          ) : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 sm:gap-4">
              {visibleProducts.map((product) => {
                const inCart = cart[product.id] ?? 0;
                const remaining = product.stock - inCart;
                const soldOut = product.trackStock && remaining <= 0;
                const lowStock = product.trackStock && !soldOut && remaining <= LOW_STOCK;
                return (
                  <li key={product.id}>
                    <button
                      type="button"
                      onClick={() => setQty(product, inCart + 1)}
                      disabled={soldOut}
                      aria-label={`Tambah ${product.name}${inCart > 0 ? `, ${inCart} di keranjang` : ""}`}
                      className={`group relative flex h-full w-full flex-col overflow-hidden rounded-2xl border bg-surface text-left shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:translate-y-0 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 ${
                        inCart > 0
                          ? "border-primary ring-1 ring-primary"
                          : "border-border hover:border-primary/50"
                      }`}
                    >
                      <span className="relative block aspect-[4/3] w-full overflow-hidden bg-surface-2">
                        {product.imageUrl ? (
                          <Image
                            src={product.imageUrl}
                            alt=""
                            width={320}
                            height={240}
                            unoptimized
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <span
                            className="flex h-full items-center justify-center bg-gradient-to-br from-primary-soft to-surface-2 text-4xl font-bold text-primary"
                            aria-hidden="true"
                          >
                            {product.name.charAt(0).toUpperCase()}
                          </span>
                        )}
                        {(soldOut || lowStock) && (
                          <span
                            className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-[11px] font-semibold text-surface shadow-sm ${
                              soldOut ? "bg-danger" : "bg-warning"
                            }`}
                          >
                            {soldOut ? "Habis" : `Sisa ${remaining}`}
                          </span>
                        )}
                        {inCart > 0 && (
                          <span className="absolute right-2 top-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-primary px-2 text-xs font-bold text-primary-foreground shadow-md tabular-nums">
                            {inCart}
                          </span>
                        )}
                      </span>
                      <span className="flex flex-1 flex-col gap-1 p-3">
                        <span className="line-clamp-2 text-sm font-medium leading-snug">
                          {product.name}
                        </span>
                        <span className="mt-auto flex items-end justify-between gap-2">
                          <span className="text-base font-semibold text-primary tabular-nums">
                            {formatRupiah(product.price)}
                          </span>
                          {product.trackStock && !soldOut && !lowStock && (
                            <span className="text-xs text-muted tabular-nums">Stok {remaining}</span>
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside
          id="keranjang"
          aria-label="Keranjang"
          className="flex w-full flex-col border-t border-border bg-surface lg:w-[400px] lg:shrink-0 lg:border-l lg:border-t-0 xl:w-[440px]"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-4 sm:px-6">
            <h2 className="flex items-center gap-2 font-semibold">
              <ShoppingBag className="h-5 w-5 text-primary" aria-hidden="true" />
              Keranjang
            </h2>
            {itemCount > 0 && (
              <span className="rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-semibold text-primary tabular-nums">
                {itemCount} item
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
            {cartLines.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-2">
                  <ShoppingBag className="h-6 w-6 text-muted" aria-hidden="true" />
                </span>
                <p className="text-sm text-muted">Pilih produk untuk mulai transaksi.</p>
              </div>
            ) : (
              <ul className="space-y-2">
                {cartLines.map(({ product, qty }) => (
                  <li
                    key={product.id}
                    className="flex items-center gap-3 rounded-xl border border-border bg-background p-2.5"
                  >
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-2 text-sm font-bold text-primary">
                      {product.imageUrl ? (
                        <Image
                          src={product.imageUrl}
                          alt=""
                          width={44}
                          height={44}
                          unoptimized
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span aria-hidden="true">{product.name.charAt(0).toUpperCase()}</span>
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{product.name}</p>
                      <p className="text-xs text-muted tabular-nums">
                        {formatRupiah(product.price * qty)}
                      </p>
                    </div>
                    <div className="flex items-center rounded-lg border border-border bg-surface">
                      <button
                        type="button"
                        onClick={() => setQty(product, qty - 1)}
                        aria-label={`Kurangi ${product.name}`}
                        className="rounded-l-lg p-1.5 transition-colors hover:bg-surface-2"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="w-7 text-center text-sm font-semibold tabular-nums">{qty}</span>
                      <button
                        type="button"
                        onClick={() => setQty(product, qty + 1)}
                        disabled={product.trackStock && qty >= product.stock}
                        aria-label={`Tambah ${product.name}`}
                        className="rounded-r-lg p-1.5 transition-colors hover:bg-surface-2 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQty(product, 0)}
                      aria-label={`Hapus ${product.name}`}
                      className="rounded-lg p-1.5 text-muted transition-colors hover:bg-danger-soft hover:text-danger"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-4 border-t border-border px-4 pb-24 pt-4 sm:px-6 lg:pb-6">
            <dl className="space-y-1.5 text-sm tabular-nums">
              <div className="flex justify-between text-muted">
                <dt>Subtotal</dt>
                <dd>{formatRupiah(subtotal)}</dd>
              </div>
              {serviceCharge > 0 && (
                <div className="flex justify-between text-muted">
                  <dt>Service</dt>
                  <dd>{formatRupiah(serviceCharge)}</dd>
                </div>
              )}
              <div className="flex justify-between text-muted">
                <dt>Pajak{taxPercent > 0 ? ` (${taxPercent}%)` : ""}</dt>
                <dd>{formatRupiah(tax)}</dd>
              </div>
              <div className="flex items-baseline justify-between pt-1">
                <dt className="font-semibold">Total</dt>
                <dd className="text-2xl font-bold tracking-tight">{formatRupiah(total)}</dd>
              </div>
            </dl>

            {shiftState && !shift ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  handleOpenShift();
                }}
                className="space-y-3 rounded-2xl border border-primary/30 bg-primary-soft/50 p-4"
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
                    <Wallet className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-semibold">Buka shift dulu</p>
                    <p className="text-xs text-muted">
                      Hitung uang modal di laci, lalu buka shift untuk mulai menerima pembayaran.
                    </p>
                  </div>
                </div>
                <label htmlFor="opening-cash" className="block text-sm font-medium">
                  Modal awal di laci
                </label>
                <div className="flex items-center rounded-xl border border-border bg-surface px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
                  <span className="text-sm text-muted" aria-hidden="true">
                    Rp
                  </span>
                  <input
                    id="opening-cash"
                    inputMode="numeric"
                    value={openingInput}
                    onChange={(event) =>
                      setOpeningInput(event.target.value.replace(/\D/g, "").slice(0, 10))
                    }
                    placeholder="0"
                    className="w-full bg-transparent px-2 py-2.5 text-lg font-semibold tabular-nums outline-none"
                  />
                </div>
                {shiftError && (
                  <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                    {shiftError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={shiftPending}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover disabled:opacity-60"
                >
                  {shiftPending ? (
                    <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Clock className="h-5 w-5" aria-hidden="true" />
                  )}
                  Buka shift
                </button>
              </form>
            ) : (
              <>
            <div className="space-y-2">
              <label htmlFor="cash" className="block text-sm font-medium">
                Uang diterima (tunai)
              </label>
              <div className="flex items-center rounded-xl border border-border bg-background px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
                <span className="text-sm text-muted" aria-hidden="true">
                  Rp
                </span>
                <input
                  id="cash"
                  inputMode="numeric"
                  value={cashInput}
                  onChange={(event) =>
                    setCashInput(event.target.value.replace(/\D/g, "").slice(0, 10))
                  }
                  placeholder="0"
                  className="w-full bg-transparent px-2 py-2.5 text-lg font-semibold tabular-nums outline-none"
                />
              </div>
              <div className="grid grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => setCashInput(String(total))}
                  disabled={total === 0}
                  className="rounded-lg border border-primary/40 bg-primary-soft px-2 py-1.5 text-xs font-semibold text-primary transition-colors hover:border-primary disabled:opacity-40"
                >
                  Uang pas
                </button>
                {QUICK_CASH.map((amount) => (
                  <button
                    key={amount}
                    type="button"
                    onClick={() => setCashInput(String(amount))}
                    className="rounded-lg border border-border bg-surface px-2 py-1.5 text-xs font-medium tabular-nums transition-colors hover:border-primary/50 hover:bg-surface-2"
                  >
                    {amount / 1000}rb
                  </button>
                ))}
              </div>
              {cartLines.length > 0 && cash > 0 && (
                <p
                  className={`flex justify-between rounded-lg px-3 py-2 text-sm font-semibold tabular-nums ${
                    cash >= total ? "bg-primary-soft text-primary" : "bg-warning-soft text-warning"
                  }`}
                >
                  <span>{cash >= total ? "Kembalian" : "Kurang"}</span>
                  <span>{formatRupiah(Math.abs(cash - total))}</span>
                </p>
              )}
            </div>

            {error && (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                {error}
              </p>
            )}

            <button
              type="button"
              onClick={handlePay}
              disabled={!canPay}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3.5 text-base font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
            >
              <Banknote className="h-5 w-5" aria-hidden="true" />
              {pending ? "Memproses..." : `Bayar ${formatRupiah(total)}`}
            </button>
              </>
            )}
          </div>
        </aside>
      </main>

      {cartLines.length > 0 && (
        <a
          href="#keranjang"
          className="fixed inset-x-4 bottom-4 z-30 flex items-center justify-between rounded-2xl bg-primary px-5 py-3.5 text-primary-foreground shadow-xl shadow-primary/30 lg:hidden"
        >
          <span className="flex items-center gap-2 text-sm font-semibold">
            <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            {itemCount} item
          </span>
          <span className="text-base font-bold tabular-nums">{formatRupiah(total)}</span>
        </a>
      )}

      {closeDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="close-shift-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") dismissCloseDialog();
          }}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm space-y-5 rounded-3xl border border-border bg-surface p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="close-shift-title" className="flex items-center gap-2 text-lg font-semibold">
                <LockKeyhole className="h-5 w-5 text-primary" aria-hidden="true" />
                {closedResult ? "Shift ditutup" : "Tutup shift"}
              </h2>
              <button
                type="button"
                onClick={dismissCloseDialog}
                disabled={shiftPending}
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:opacity-40"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {(() => {
              const summary = closedResult?.summary ?? shiftState?.summary;
              const openingCash = (closedResult?.shift ?? shift)?.openingCash ?? 0;
              const difference = closedResult?.summary?.difference ?? counted - expectedCash;
              const showDifference = closedResult !== null || closingInput !== "";
              return (
                <>
                  <dl className="space-y-1.5 rounded-2xl bg-background p-4 text-sm tabular-nums">
                    <div className="flex justify-between text-muted">
                      <dt>Modal awal</dt>
                      <dd>{formatRupiah(openingCash)}</dd>
                    </div>
                    <div className="flex justify-between text-muted">
                      <dt>Penjualan tunai ({summary?.orderCount ?? 0} order)</dt>
                      <dd>{formatRupiah(summary?.cashSales ?? 0)}</dd>
                    </div>
                    <div className="flex items-baseline justify-between border-t border-border pt-2">
                      <dt className="font-semibold">Seharusnya di laci</dt>
                      <dd className="text-xl font-bold">{formatRupiah(summary?.expectedCash ?? 0)}</dd>
                    </div>
                    {closedResult?.shift?.closingCash != null && (
                      <div className="flex justify-between">
                        <dt>Hasil hitung</dt>
                        <dd className="font-semibold">{formatRupiah(closedResult.shift.closingCash)}</dd>
                      </div>
                    )}
                  </dl>

                  {!closedResult && (
                    <div className="space-y-2">
                      <label htmlFor="closing-cash" className="block text-sm font-medium">
                        Uang di laci (hasil hitung)
                      </label>
                      <div className="flex items-center rounded-xl border border-border bg-background px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
                        <span className="text-sm text-muted" aria-hidden="true">
                          Rp
                        </span>
                        <input
                          id="closing-cash"
                          inputMode="numeric"
                          autoFocus
                          value={closingInput}
                          onChange={(event) =>
                            setClosingInput(event.target.value.replace(/\D/g, "").slice(0, 10))
                          }
                          placeholder="0"
                          className="w-full bg-transparent px-2 py-2.5 text-lg font-semibold tabular-nums outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {showDifference && (
                    <p
                      className={`flex justify-between rounded-lg px-3 py-2 text-sm font-semibold tabular-nums ${
                        difference === 0 ? "bg-primary-soft text-primary" : "bg-warning-soft text-warning"
                      }`}
                    >
                      <span>{difference === 0 ? "Pas" : difference > 0 ? "Lebih" : "Kurang"}</span>
                      <span>{formatRupiah(Math.abs(difference))}</span>
                    </p>
                  )}
                </>
              );
            })()}

            {shiftError && (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                {shiftError}
              </p>
            )}

            {closedResult ? (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={dismissCloseDialog}
                  autoFocus
                  className="w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover"
                >
                  Selesai
                </button>
                {closedResult.shift && (
                  <Link
                    href={`/riwayat?shift=${closedResult.shift.id}`}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-border px-4 py-2.5 text-sm font-medium transition-colors hover:bg-surface-2"
                  >
                    <ReceiptText className="h-4 w-4" aria-hidden="true" />
                    Lihat transaksi shift ini
                  </Link>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={handleCloseShift}
                disabled={shiftPending || closingInput === ""}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
              >
                {shiftPending && <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />}
                Tutup shift
              </button>
            )}
          </div>
        </div>
      )}

      {queueOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="queue-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") dismissQueue();
          }}
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-3xl border border-border bg-surface shadow-2xl sm:rounded-3xl">
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div>
                <h2 id="queue-title" className="flex items-center gap-2 text-lg font-semibold">
                  <Armchair className="h-5 w-5 text-primary" aria-hidden="true" />
                  Antrean meja
                </h2>
                <p className="text-xs text-muted">Order dari QR meja yang belum dibayar.</p>
              </div>
              <button
                type="button"
                onClick={dismissQueue}
                disabled={queuePending}
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:opacity-40"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
              {!shift && (
                <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
                  Buka shift dulu untuk menerima pembayaran tunai.
                </p>
              )}
              {(queueError ?? queueLoadError) && (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {queueError ?? queueLoadError}
                </p>
              )}

              {queue.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-10 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-2">
                    <CircleCheck className="h-6 w-6 text-muted" aria-hidden="true" />
                  </span>
                  <p className="text-sm text-muted">Tidak ada order meja yang belum dibayar.</p>
                </div>
              ) : (
                <ul className="space-y-3">
                  {queue.map((order) => {
                    const kitchen = KITCHEN_LABEL[order.status] ?? {
                      text: order.status,
                      tone: "bg-surface-2 text-muted",
                    };
                    const action = queueAction?.id === order.id ? queueAction.kind : null;
                    const queueCash = Number(queueInput) || 0;
                    return (
                      <li key={order.id} className="space-y-3 rounded-2xl border border-border bg-background p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="flex items-center gap-2 font-semibold">
                              <span className="shrink-0 rounded-md bg-primary-soft px-2 py-0.5 text-xs text-primary">
                                {order.tableName ?? "Meja"}
                              </span>
                              <span className="truncate">{order.customerName ?? "Tanpa nama"}</span>
                            </p>
                            <p className="mt-1 text-xs text-muted tabular-nums">
                              {clock.format(new Date(order.createdAt))} ·{" "}
                              <span className="font-mono">{order.invoiceNo}</span>
                            </p>
                          </div>
                          <div className="shrink-0 space-y-1 text-right">
                            <p className="text-lg font-bold tabular-nums">{formatRupiah(order.total)}</p>
                            <span
                              className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${kitchen.tone}`}
                            >
                              {kitchen.text}
                            </span>
                          </div>
                        </div>

                        <ul className="space-y-0.5 text-sm text-muted">
                          {order.items.map((item, index) => (
                            <li key={index} className="flex justify-between gap-2">
                              <span className="truncate">
                                {item.qty}× {item.name}
                              </span>
                              <span className="shrink-0 tabular-nums">{formatRupiah(item.lineTotal)}</span>
                            </li>
                          ))}
                        </ul>

                        {order.note && (
                          <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs">Catatan: {order.note}</p>
                        )}

                        {order.transferProof && (
                          <div className="space-y-3 rounded-xl border border-warning/40 bg-warning-soft/40 p-3">
                            <div className="flex items-start gap-3">
                              <a
                                href={order.transferProof.proofUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Buka bukti transfer ${order.invoiceNo} di tab baru`}
                                className="block h-20 w-16 shrink-0 overflow-hidden rounded-lg border border-border bg-surface"
                              >
                                <Image
                                  src={order.transferProof.proofUrl}
                                  alt=""
                                  width={64}
                                  height={80}
                                  unoptimized
                                  className="h-full w-full object-cover"
                                />
                              </a>
                              <div className="min-w-0 space-y-1">
                                <p className="text-sm font-semibold text-warning">Bukti transfer menunggu cek</p>
                                <p className="text-xs text-muted">
                                  Bukti bisa dipalsukan. Konfirmasi hanya setelah {formatRupiah(order.total)} terlihat
                                  di mutasi rekening outlet.
                                </p>
                              </div>
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => handleTransferProof(order, "reject")}
                                disabled={queuePending}
                                className="rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium text-muted transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                              >
                                Tolak
                              </button>
                              <button
                                type="button"
                                onClick={() => handleTransferProof(order, "confirm")}
                                disabled={queuePending}
                                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-40"
                              >
                                {queuePending ? (
                                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <CircleCheck className="h-4 w-4" aria-hidden="true" />
                                )}
                                Konfirmasi transfer
                              </button>
                            </div>
                          </div>
                        )}

                        {action === "pay" ? (
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              handleQueuePay(order);
                            }}
                            className="space-y-2 border-t border-border pt-3"
                          >
                            <label htmlFor={`queue-cash-${order.id}`} className="block text-sm font-medium">
                              Uang diterima (tunai)
                            </label>
                            <div className="flex items-center rounded-xl border border-border bg-surface px-3 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
                              <span className="text-sm text-muted" aria-hidden="true">
                                Rp
                              </span>
                              <input
                                id={`queue-cash-${order.id}`}
                                inputMode="numeric"
                                autoFocus
                                value={queueInput}
                                onChange={(event) =>
                                  setQueueInput(event.target.value.replace(/\D/g, "").slice(0, 10))
                                }
                                placeholder="0"
                                className="w-full bg-transparent px-2 py-2.5 text-lg font-semibold tabular-nums outline-none"
                              />
                            </div>
                            <div className="grid grid-cols-4 gap-2">
                              <button
                                type="button"
                                onClick={() => setQueueInput(String(order.total))}
                                className="rounded-lg border border-primary/40 bg-primary-soft px-2 py-1.5 text-xs font-semibold text-primary transition-colors hover:border-primary"
                              >
                                Uang pas
                              </button>
                              {QUICK_CASH.map((amount) => (
                                <button
                                  key={amount}
                                  type="button"
                                  onClick={() => setQueueInput(String(amount))}
                                  className="rounded-lg border border-border bg-surface px-2 py-1.5 text-xs font-medium tabular-nums transition-colors hover:border-primary/50 hover:bg-surface-2"
                                >
                                  {amount / 1000}rb
                                </button>
                              ))}
                            </div>
                            {queueCash > 0 && (
                              <p
                                className={`flex justify-between rounded-lg px-3 py-2 text-sm font-semibold tabular-nums ${
                                  queueCash >= order.total
                                    ? "bg-primary-soft text-primary"
                                    : "bg-warning-soft text-warning"
                                }`}
                              >
                                <span>{queueCash >= order.total ? "Kembalian" : "Kurang"}</span>
                                <span>{formatRupiah(Math.abs(queueCash - order.total))}</span>
                              </p>
                            )}
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setQueueAction(null)}
                                disabled={queuePending}
                                className="rounded-xl border border-border px-4 py-2.5 text-sm font-medium transition-colors hover:bg-surface-2 disabled:opacity-40"
                              >
                                Batal
                              </button>
                              <button
                                type="submit"
                                disabled={queuePending || queueCash < order.total}
                                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                              >
                                {queuePending ? (
                                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <Banknote className="h-4 w-4" aria-hidden="true" />
                                )}
                                Terima {formatRupiah(order.total)}
                              </button>
                            </div>
                          </form>
                        ) : action === "cancel" ? (
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              handleQueueCancel(order);
                            }}
                            className="space-y-2 border-t border-border pt-3"
                          >
                            <label htmlFor={`queue-reason-${order.id}`} className="block text-sm font-medium">
                              Alasan pembatalan
                            </label>
                            <input
                              id={`queue-reason-${order.id}`}
                              autoFocus
                              maxLength={200}
                              value={queueInput}
                              onChange={(event) => setQueueInput(event.target.value)}
                              placeholder="Misal: customer batal pesan"
                              className="w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-sm outline-none focus:border-danger focus:ring-2 focus:ring-danger/20"
                            />
                            <p className="text-xs text-muted">
                              Stok menu dikembalikan. Order yang dibatalkan tidak bisa dipulihkan.
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => setQueueAction(null)}
                                disabled={queuePending}
                                className="rounded-xl border border-border px-4 py-2.5 text-sm font-medium transition-colors hover:bg-surface-2 disabled:opacity-40"
                              >
                                Kembali
                              </button>
                              <button
                                type="submit"
                                disabled={queuePending || queueInput.trim() === ""}
                                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-danger px-4 py-2.5 text-sm font-semibold text-surface transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {queuePending && (
                                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                                )}
                                Batalkan order
                              </button>
                            </div>
                          </form>
                        ) : (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => startQueueAction(order.id, "cancel")}
                              disabled={queuePending}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-2.5 text-sm font-medium text-muted transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                              Batalkan
                            </button>
                            <button
                              type="button"
                              onClick={() => startQueueAction(order.id, "pay")}
                              disabled={!shift || queuePending}
                              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                            >
                              <Banknote className="h-4 w-4" aria-hidden="true" />
                              Terima tunai
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {receipt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-title"
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm space-y-5 rounded-3xl border border-border bg-surface p-6 text-center shadow-2xl">
            <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-primary-soft">
              <CircleCheck className="h-9 w-9 text-primary" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <h2 id="receipt-title" className="text-lg font-semibold">
                Pembayaran berhasil
              </h2>
              <p className="inline-block rounded-md bg-surface-2 px-2 py-0.5 font-mono text-xs text-muted">
                {receipt.order.invoiceNo}
              </p>
            </div>
            <dl className="space-y-1.5 rounded-2xl bg-background p-4 text-sm tabular-nums">
              <div className="flex justify-between text-muted">
                <dt>Total</dt>
                <dd>{formatRupiah(receipt.order.total)}</dd>
              </div>
              <div className="flex justify-between text-muted">
                <dt>Tunai</dt>
                <dd>{formatRupiah(receipt.payment.cashReceived)}</dd>
              </div>
              <div className="flex items-baseline justify-between border-t border-border pt-2">
                <dt className="font-semibold">Kembalian</dt>
                <dd className="text-3xl font-bold text-primary">
                  {formatRupiah(receipt.payment.changeAmount)}
                </dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => setReceipt(null)}
              autoFocus
              className="w-full rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover"
            >
              Transaksi baru
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
