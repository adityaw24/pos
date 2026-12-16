"use client";

import {
  ArrowLeft,
  Armchair,
  CalendarDays,
  ChevronRight,
  Clock,
  LoaderCircle,
  ReceiptText,
  ShoppingBag,
  Store,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, use, useCallback, useEffect, useRef, useState } from "react";
import { browser } from "react-dom";
import { DatePicker } from "@/components/date-picker";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type OrderRow = {
  id: string;
  invoiceNo: string;
  source: "pos" | "table_qr";
  status: string;
  paymentStatus: string;
  total: number;
  cashierName: string | null;
  createdAt: string;
};

type OrderPage = { orders: OrderRow[]; nextCursor: string | null };

type OrderDetail = {
  order: OrderRow & {
    subtotal: number;
    discount: number;
    serviceCharge: number;
    tax: number;
    note: string | null;
    paidAt: string | null;
  };
  items: { productId: string | null; name: string; unitPrice: number; qty: number; lineTotal: number }[];
  payments: {
    method: string;
    status: string;
    amount: number;
    cashReceived: number | null;
    changeAmount: number | null;
    paidAt: string | null;
  }[];
};

const PAGE_SIZE = 50;
const TIME_ZONE = "Asia/Jakarta";

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});
const formatRupiah = (value: number) => rupiah.format(value);

const timeFormat = new Intl.DateTimeFormat("id-ID", {
  hour: "2-digit",
  minute: "2-digit",
});

const dateTimeFormat = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
});

const longDateFormat = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});

// Same calendar day as the API's ?date= filter (WIB), identical on server and client render.
const todayWib = () => new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());

const STATUS_LABEL: Record<string, { text: string; tone: string }> = {
  paid: { text: "Lunas", tone: "bg-primary-soft text-primary" },
  served: { text: "Diantar", tone: "bg-primary-soft text-primary" },
  pending_payment: { text: "Menunggu bayar", tone: "bg-warning-soft text-warning" },
  preparing: { text: "Diproses dapur", tone: "bg-warning-soft text-warning" },
  ready: { text: "Siap diantar", tone: "bg-primary-soft text-primary" },
  cancelled: { text: "Batal", tone: "bg-danger-soft text-danger" },
  expired: { text: "Kedaluwarsa", tone: "bg-surface-2 text-muted" },
};

const METHOD_LABEL: Record<string, string> = {
  cash: "Tunai",
  qris: "QRIS",
  card_manual: "Kartu",
  bank_transfer: "Transfer VA",
  manual_transfer: "Transfer manual",
  xendit_checkout: "Checkout online",
};

// Payments that never brought money in are listed muted, so they aren't read as income.
const PAYMENT_STATUS_LABEL: Record<string, string> = {
  pending: "Menunggu",
  failed: "Ditolak / gagal",
  expired: "Kedaluwarsa",
  refunded: "Dikembalikan",
};

type View = "all" | "pos" | "table_qr" | "unpaid" | "cancelled";

const isUnpaid = (order: Pick<OrderRow, "status" | "paymentStatus">) =>
  order.paymentStatus !== "paid" && order.status !== "cancelled" && order.status !== "paid";

const VIEWS: { id: View; label: string; match: (order: OrderRow) => boolean }[] = [
  { id: "all", label: "Semua", match: () => true },
  { id: "pos", label: "Kasir", match: (order) => order.source === "pos" },
  { id: "table_qr", label: "Meja", match: (order) => order.source === "table_qr" },
  { id: "unpaid", label: "Belum bayar", match: isUnpaid },
  { id: "cancelled", label: "Batal", match: (order) => order.status === "cancelled" },
];

function StatusBadge({ status }: { status: string }) {
  const label = STATUS_LABEL[status] ?? { text: status, tone: "bg-surface-2 text-muted" };
  return (
    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${label.tone}`}>
      {label.text}
    </span>
  );
}

// Table orders go to the kitchen before they're paid, so the kitchen status alone doesn't say "paid".
function UnpaidBadge({ order }: { order: Pick<OrderRow, "status" | "paymentStatus"> }) {
  if (!isUnpaid(order)) return null;
  return (
    <span className="inline-flex rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-semibold text-danger">
      Belum bayar
    </span>
  );
}

export default function RiwayatPage() {
  return (
    <Suspense
      fallback={
        <main className="flex flex-1 items-center justify-center p-6">
          <p className="animate-pulse text-sm text-muted">Memuat riwayat...</p>
        </main>
      }
    >
      <RiwayatContent />
    </Suspense>
  );
}

function RiwayatContent() {
  // "Today" depends on the visit time, so this page can't be prerendered; render it in the browser only.
  use(browser("Riwayat defaults to today's date, which is only known at visit time."));
  const router = useRouter();
  const [date, setDate] = useState(todayWib);
  const [reloadKey, setReloadKey] = useState(0);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const latestDetailId = useRef<string | null>(null);
  const [view, setView] = useState<View>("all");

  // /riwayat?shift=<id> lists one shift (linked from the close-shift dialog); otherwise one day.
  const shiftId = useSearchParams().get("shift");
  const filter = shiftId ? `shiftId=${encodeURIComponent(shiftId)}` : `date=${date}`;
  const [prevFilter, setPrevFilter] = useState(filter);
  if (filter !== prevFilter) {
    setPrevFilter(filter);
    setOrders([]);
    setNextCursor(null);
    setLoadError(null);
    setLoading(true);
  }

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

  useEffect(() => {
    let ignore = false;
    api<OrderPage>(`/api/orders?${filter}&limit=${PAGE_SIZE}`)
      .then((page) => {
        if (ignore) return;
        setOrders(page.orders);
        setNextCursor(page.nextCursor);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (ignore || handleAuthError(err)) return;
        setLoadError("Gagal memuat riwayat transaksi.");
        setLoading(false);
      });
    return () => {
      ignore = true;
    };
  }, [filter, reloadKey, handleAuthError]);

  function changeDate(value: string) {
    if (!value || value === date) return;
    setDate(value);
    setOrders([]);
    setNextCursor(null);
    setLoadError(null);
    setLoading(true);
  }

  function retry() {
    setLoadError(null);
    setLoading(true);
    setReloadKey((key) => key + 1);
  }

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await api<OrderPage>(
        `/api/orders?${filter}&limit=${PAGE_SIZE}&before=${encodeURIComponent(nextCursor)}`,
      );
      setOrders((prev) => [...prev, ...page.orders]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      if (!handleAuthError(err)) setLoadError("Gagal memuat transaksi berikutnya.");
    } finally {
      setLoadingMore(false);
    }
  }

  function openDetail(id: string) {
    latestDetailId.current = id;
    setDetailId(id);
    setDetail(null);
    setDetailError(null);
    api<OrderDetail>(`/api/orders/${id}`)
      .then((data) => {
        if (latestDetailId.current === id) setDetail(data);
      })
      .catch((err: unknown) => {
        if (latestDetailId.current !== id || handleAuthError(err)) return;
        setDetailError("Gagal memuat detail transaksi.");
      });
  }

  function closeDetail() {
    latestDetailId.current = null;
    setDetailId(null);
  }

  const paidOrders = orders.filter((order) => order.paymentStatus === "paid");
  const revenue = paidOrders.reduce((sum, order) => sum + order.total, 0);
  const average = paidOrders.length > 0 ? Math.round(revenue / paidOrders.length) : 0;

  const unpaidOrders = orders.filter(isUnpaid);
  const unpaidTotal = unpaidOrders.reduce((sum, order) => sum + order.total, 0);
  const activeView = VIEWS.find((item) => item.id === view) ?? VIEWS[0];
  const visibleOrders = orders.filter(activeView.match);

  const stats = [
    {
      label: "Transaksi lunas",
      value: String(paidOrders.length),
      hint: `${orders.length} order tercatat`,
      Icon: ShoppingBag,
      tone: "bg-sky-500/15 text-sky-600 dark:text-sky-300",
    },
    {
      label: "Rata-rata",
      value: formatRupiah(average),
      hint: "per transaksi lunas",
      Icon: TrendingUp,
      tone: "bg-warning-soft text-warning",
    },
    {
      label: "Belum dibayar",
      value: String(unpaidOrders.length),
      hint: unpaidOrders.length > 0 ? formatRupiah(unpaidTotal) : "Semua order lunas",
      Icon: Clock,
      tone: unpaidOrders.length > 0 ? "bg-danger-soft text-danger" : "bg-primary-soft text-primary",
    },
  ];

  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/kasir"
            aria-label="Kembali ke kasir"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface transition-colors hover:bg-surface-2"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight">Riwayat Transaksi</h1>
            <p className="truncate text-xs text-muted">
              {shiftId
                ? "Transaksi dalam satu shift"
                : longDateFormat.format(new Date(`${date}T12:00:00+07:00`))}
            </p>
          </div>
        </div>
        <ThemeToggle />
      </header>

      <main className="flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {shiftId ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-xl border border-primary/30 bg-primary-soft px-3 py-2 text-sm font-medium text-primary">
              <ReceiptText className="h-4 w-4" aria-hidden="true" />
              Filter: satu shift
            </span>
            <Link
              href="/riwayat"
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
            >
              <X className="h-4 w-4" aria-hidden="true" />
              Lihat per tanggal
            </Link>
          </div>
        ) : (
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="date" className="sr-only">
            Tanggal
          </label>
          <div className="flex items-center gap-2 rounded-xl border border-border bg-surface px-3 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
            <CalendarDays className="h-4 w-4 text-muted" aria-hidden="true" />
            <DatePicker id="date" value={date} max={todayWib()} onChange={changeDate} className="py-2" />
          </div>
          {date !== todayWib() && (
            <button
              type="button"
              onClick={() => changeDate(todayWib())}
              className="rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
            >
              Hari ini
            </button>
          )}
        </div>
        )}

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-[1.4fr_1fr_1fr_1fr]">
          <div className="relative overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/25 via-primary-soft to-surface p-5 shadow-sm sm:col-span-2 xl:col-span-1">
            <div
              className="pointer-events-none absolute -right-10 -top-12 h-40 w-40 rounded-full bg-primary/25 blur-3xl"
              aria-hidden="true"
            />
            <div className="relative flex items-start justify-between gap-3">
              <div className="min-w-0">
                <dt className="text-xs font-semibold uppercase tracking-wider text-primary">Omzet</dt>
                <dd className="mt-1 truncate text-3xl font-bold tabular-nums">
                  {loading ? "…" : formatRupiah(revenue)}
                </dd>
                <p className="mt-1 text-xs text-muted">
                  {shiftId ? "Dari order lunas di shift ini" : "Dari order lunas di tanggal ini"}
                </p>
              </div>
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-lg shadow-primary/30">
                <Wallet className="h-5 w-5" aria-hidden="true" />
              </span>
            </div>
          </div>
          {stats.map(({ label, value, hint, Icon, tone }) => (
            <div key={label} className="flex items-start gap-3 rounded-2xl border border-border bg-surface p-4 shadow-sm">
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}>
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="truncate text-xl font-bold tabular-nums">{loading ? "…" : value}</dd>
                <p className="truncate text-[11px] text-muted">{loading ? " " : hint}</p>
              </div>
            </div>
          ))}
        </dl>
        {nextCursor && (
          <p className="text-xs text-muted">
            Ringkasan dihitung dari transaksi yang sudah dimuat. Muat semua untuk angka lengkap.
          </p>
        )}

        {loadError ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-surface p-8 text-center">
            <p role="alert" className="text-sm font-medium text-danger">
              {loadError}
            </p>
            <button
              type="button"
              onClick={retry}
              className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              Coba lagi
            </button>
          </div>
        ) : loading ? (
          <p className="animate-pulse py-10 text-center text-sm text-muted">Memuat transaksi...</p>
        ) : orders.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-surface p-10 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-2">
              <ReceiptText className="h-6 w-6 text-muted" aria-hidden="true" />
            </span>
            <p className="text-sm text-muted">
              {shiftId ? "Belum ada transaksi di shift ini." : "Belum ada transaksi di tanggal ini."}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div role="tablist" aria-label="Filter transaksi" className="flex gap-2 overflow-x-auto pb-1">
              {VIEWS.map((item) => {
                const count = orders.filter(item.match).length;
                const selected = item.id === view;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setView(item.id)}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
                      selected
                        ? "border-primary bg-primary text-primary-foreground shadow-sm shadow-primary/25"
                        : "border-border bg-surface text-muted hover:border-primary/40 hover:text-foreground"
                    }`}
                  >
                    {item.label}
                    <span
                      className={`rounded-full px-1.5 text-xs tabular-nums ${
                        selected ? "bg-white/20" : "bg-surface-2"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {visibleOrders.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-border bg-surface p-8 text-center text-sm text-muted">
                Tidak ada transaksi di filter &quot;{activeView.label}&quot;.
              </p>
            ) : (
            <ul className="space-y-2">
              {visibleOrders.map((order) => {
                const cancelled = order.status === "cancelled";
                const fromTable = order.source === "table_qr";
                const SourceIcon = fromTable ? Armchair : Store;
                return (
                  <li key={order.id}>
                    <button
                      type="button"
                      onClick={() => openDetail(order.id)}
                      className={`group flex w-full items-center gap-3 rounded-2xl border border-border bg-surface px-3 py-3 text-left shadow-sm transition-all hover:-translate-y-px hover:border-primary/40 hover:shadow-md focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 sm:gap-4 sm:px-4 ${
                        cancelled ? "opacity-70" : ""
                      }`}
                    >
                      <span
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
                          fromTable
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                        }`}
                        aria-hidden="true"
                      >
                        <SourceIcon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="text-sm font-bold tabular-nums">
                            {timeFormat.format(new Date(order.createdAt))}
                          </span>
                          <span className="truncate font-mono text-xs text-muted">{order.invoiceNo}</span>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-muted">
                          {fromTable ? "Order meja" : "Kasir"}
                          {order.cashierName ? ` · ${order.cashierName}` : ""}
                        </span>
                        <span className="mt-1.5 flex flex-wrap items-center gap-1.5 sm:hidden">
                          <UnpaidBadge order={order} />
                          <StatusBadge status={order.status} />
                        </span>
                      </span>
                      <span className="hidden items-center gap-1.5 sm:flex">
                        <UnpaidBadge order={order} />
                        <StatusBadge status={order.status} />
                      </span>
                      <span
                        className={`shrink-0 text-right text-base font-bold tabular-nums ${
                          cancelled ? "text-muted line-through" : ""
                        }`}
                      >
                        {formatRupiah(order.total)}
                      </span>
                      <ChevronRight
                        className="h-4 w-4 shrink-0 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
            )}
            {nextCursor && (
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-medium transition-colors hover:bg-surface-2 disabled:opacity-60"
              >
                {loadingMore && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                Muat lebih banyak
              </button>
            )}
          </div>
        )}
      </main>

      {detailId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="order-detail-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") closeDetail();
          }}
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-2xl sm:rounded-3xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 id="order-detail-title" className="flex items-center gap-2 text-lg font-semibold">
                <ReceiptText className="h-5 w-5 text-primary" aria-hidden="true" />
                Detail transaksi
              </h2>
              <button
                type="button"
                onClick={closeDetail}
                autoFocus
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-5 overflow-y-auto px-6 py-5">
              {detailError ? (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {detailError}
                </p>
              ) : !detail ? (
                <p className="animate-pulse py-8 text-center text-sm text-muted">Memuat detail...</p>
              ) : (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-mono text-sm">{detail.order.invoiceNo}</p>
                      <span className="flex items-center gap-1.5">
                        <UnpaidBadge order={detail.order} />
                        <StatusBadge status={detail.order.status} />
                      </span>
                    </div>
                    <p className="text-xs text-muted">
                      {dateTimeFormat.format(new Date(detail.order.createdAt))} ·{" "}
                      {detail.order.cashierName
                        ? `Kasir ${detail.order.cashierName}`
                        : detail.order.paymentStatus === "paid"
                          ? "Dibayar online"
                          : "Kasir —"}
                      {detail.order.source === "table_qr" ? " · Order meja" : ""}
                    </p>
                    {detail.order.paidAt && (
                      <p className="text-xs text-muted">
                        Lunas {dateTimeFormat.format(new Date(detail.order.paidAt))}
                      </p>
                    )}
                  </div>

                  <ul className="space-y-2">
                    {detail.items.map((item, index) => (
                      <li key={`${item.productId ?? "x"}-${index}`} className="flex justify-between gap-3 text-sm">
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{item.name}</span>
                          <span className="text-xs text-muted tabular-nums">
                            {item.qty} × {formatRupiah(item.unitPrice)}
                          </span>
                        </span>
                        <span className="shrink-0 font-medium tabular-nums">
                          {formatRupiah(item.lineTotal)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <dl className="space-y-1.5 rounded-2xl bg-background p-4 text-sm tabular-nums">
                    <div className="flex justify-between text-muted">
                      <dt>Subtotal</dt>
                      <dd>{formatRupiah(detail.order.subtotal)}</dd>
                    </div>
                    {detail.order.discount > 0 && (
                      <div className="flex justify-between text-muted">
                        <dt>Diskon</dt>
                        <dd>−{formatRupiah(detail.order.discount)}</dd>
                      </div>
                    )}
                    {detail.order.serviceCharge > 0 && (
                      <div className="flex justify-between text-muted">
                        <dt>Service</dt>
                        <dd>{formatRupiah(detail.order.serviceCharge)}</dd>
                      </div>
                    )}
                    <div className="flex justify-between text-muted">
                      <dt>Pajak</dt>
                      <dd>{formatRupiah(detail.order.tax)}</dd>
                    </div>
                    <div className="flex items-baseline justify-between border-t border-border pt-2">
                      <dt className="font-semibold">Total</dt>
                      <dd className="text-xl font-bold">{formatRupiah(detail.order.total)}</dd>
                    </div>
                  </dl>

                  {detail.payments.map((payment, index) => (
                    <dl
                      key={index}
                      className={`space-y-1.5 text-sm tabular-nums ${payment.status === "settled" ? "" : "text-muted"}`}
                    >
                      <div className="flex justify-between gap-3">
                        <dt className="font-medium">
                          {METHOD_LABEL[payment.method] ?? payment.method}
                          {payment.status !== "settled" && (
                            <span className="ml-1.5 rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-semibold">
                              {PAYMENT_STATUS_LABEL[payment.status] ?? payment.status}
                            </span>
                          )}
                        </dt>
                        <dd className={payment.status === "settled" ? "" : "line-through"}>
                          {formatRupiah(payment.cashReceived ?? payment.amount)}
                        </dd>
                      </div>
                      {payment.changeAmount != null && (
                        <div className="flex justify-between text-primary">
                          <dt>Kembalian</dt>
                          <dd className="font-semibold">{formatRupiah(payment.changeAmount)}</dd>
                        </div>
                      )}
                    </dl>
                  ))}

                  {detail.order.note && (
                    <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">{detail.order.note}</p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
