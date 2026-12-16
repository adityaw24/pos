"use client";

import {
  ArrowLeft,
  CalendarDays,
  ChartColumn,
  Clock,
  Coins,
  ShoppingBag,
  TrendingUp,
  TriangleExclamationPoint,
  Trophy,
  Undo2,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Suspense, use, useEffect, useState } from "react";
import { browser } from "react-dom";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type Report = {
  range: { from: string; to: string };
  summary: { orders: number; revenue: number; subtotal: number; serviceCharge: number; tax: number; averageOrder: number };
  bySource: Record<"pos" | "table_qr", { orders: number; revenue: number }>;
  byDay: { date: string; orders: number; revenue: number }[];
  byHour: { hour: number; orders: number; revenue: number }[];
  byMethod: { method: string; payments: number; amount: number }[];
  missingPayments: { orders: number; amount: number };
  topProducts: { name: string; qty: number; revenue: number }[];
  refunds: {
    paymentId: string;
    invoiceNo: string;
    method: string;
    amount: number;
    paidAt: string;
    reason: "cancelled_order" | "duplicate_payment";
  }[];
};

const TIME_ZONE = "Asia/Jakarta";
const DAY_MS = 24 * 60 * 60 * 1000;
// Same cap as the API.
const MAX_RANGE_DAYS = 92;

const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });
const wibDate = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE });
const shortDate = new Intl.DateTimeFormat("id-ID", { timeZone: TIME_ZONE, day: "numeric", month: "short" });
const longDate = new Intl.DateTimeFormat("id-ID", {
  timeZone: TIME_ZONE,
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
});
const dateTime = new Intl.DateTimeFormat("id-ID", { timeZone: TIME_ZONE, dateStyle: "medium", timeStyle: "short" });

// Noon WIB keeps a calendar day on the same date in any formatter.
const atNoon = (date: string) => new Date(`${date}T12:00:00+07:00`);
const todayWib = () => wibDate.format(new Date());
const addDays = (date: string, days: number) => wibDate.format(new Date(atNoon(date).getTime() + days * DAY_MS));
const daysBetween = (from: string, to: string) => Math.round((atNoon(to).getTime() - atNoon(from).getTime()) / DAY_MS);

const PRESETS = [
  { label: "Hari ini", days: 1 },
  { label: "7 hari", days: 7 },
  { label: "30 hari", days: 30 },
];

const METHOD_LABEL: Record<string, string> = {
  cash: "Tunai",
  qris: "QRIS",
  card_manual: "Kartu",
  bank_transfer: "Transfer VA",
  manual_transfer: "Transfer manual",
  xendit_checkout: "Checkout online",
};

const REFUND_REASON: Record<Report["refunds"][number]["reason"], string> = {
  cancelled_order: "Order sudah dibatalkan",
  duplicate_payment: "Pembayaran ganda",
};

function share(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function Bars({
  label,
  values,
  labels,
  titles,
}: {
  label: string;
  values: number[];
  labels: (string | null)[];
  titles: string[];
}) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label}>
      <div className="flex h-40 items-end gap-px sm:gap-0.5">
        {values.map((value, i) => (
          <div key={i} className="flex h-full flex-1 items-end" title={titles[i]}>
            <div
              className={`w-full rounded-t-sm ${value > 0 ? "bg-primary" : "bg-surface-2"}`}
              style={{ height: value > 0 ? `${Math.max(2, (value / max) * 100)}%` : "2px" }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex gap-px sm:gap-0.5" aria-hidden="true">
        {labels.map((text, i) => (
          <span key={i} className="flex-1 overflow-visible whitespace-nowrap text-center text-[10px] text-muted">
            {text ?? ""}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function LaporanPage() {
  return (
    <Suspense
      fallback={
        <main className="flex flex-1 items-center justify-center p-6">
          <p className="animate-pulse text-sm text-muted">Memuat laporan...</p>
        </main>
      }
    >
      <LaporanContent />
    </Suspense>
  );
}

function LaporanContent() {
  // The default range ends today, which is only known at visit time; render in the browser only.
  use(browser("Laporan defaults to today's date, which is only known at visit time."));
  const router = useRouter();
  const [today] = useState(todayWib);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [reloadKey, setReloadKey] = useState(0);
  const [result, setResult] = useState<{ key: string; data: Report } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const key = `${from}|${to}`;
  const rangeError = !from || !to
    ? "Pilih tanggal awal dan akhir."
    : from > to
      ? "Tanggal awal tidak boleh setelah tanggal akhir."
      : daysBetween(from, to) + 1 > MAX_RANGE_DAYS
        ? `Rentang maksimal ${MAX_RANGE_DAYS} hari.`
        : null;

  useEffect(() => {
    if (rangeError) return;
    let ignore = false;
    api<Report>(`/api/reports/sales?from=${from}&to=${to}`)
      .then((data) => {
        if (!ignore) setResult({ key, data });
      })
      .catch((err: unknown) => {
        if (ignore) return;
        if (err instanceof ApiError && err.status === 401) {
          router.replace("/login");
        } else if (err instanceof ApiError && err.status === 403) {
          setForbidden(true);
        } else {
          setFailure({ key, message: "Gagal memuat laporan." });
        }
      });
    return () => {
      ignore = true;
    };
  }, [key, from, to, rangeError, reloadKey, router]);

  function choosePreset(days: number) {
    setFrom(addDays(today, -(days - 1)));
    setTo(today);
  }

  function retry() {
    setFailure(null);
    setReloadKey((value) => value + 1);
  }

  if (forbidden) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-6 text-center shadow-sm">
          <p className="text-sm">Halaman ini hanya untuk owner dan admin.</p>
          <Link
            href="/kasir"
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Kembali ke kasir
          </Link>
        </div>
      </main>
    );
  }

  const data = result?.data ?? null;
  const failed = failure?.key === key ? failure.message : null;
  const loading = !rangeError && !failed && result?.key !== key;
  const subtitle = from === to ? longDate.format(atNoon(from)) : `${shortDate.format(atNoon(from))} – ${shortDate.format(atNoon(to))}`;

  const summary = data?.summary;
  const stats = [
    { label: "Transaksi", value: summary ? String(summary.orders) : "…", Icon: ShoppingBag, tone: "bg-surface-2 text-foreground" },
    { label: "Omzet", value: summary ? rupiah.format(summary.revenue) : "…", Icon: Wallet, tone: "bg-primary-soft text-primary" },
    { label: "Rata-rata", value: summary ? rupiah.format(summary.averageOrder) : "…", Icon: TrendingUp, tone: "bg-warning-soft text-warning" },
    {
      label: "Pajak + service",
      value: summary ? rupiah.format(summary.tax + summary.serviceCharge) : "…",
      Icon: Coins,
      tone: "bg-surface-2 text-foreground",
    },
  ];

  const dayStep = data ? Math.max(1, Math.ceil(data.byDay.length / 10)) : 1;

  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/kelola"
            aria-label="Kembali ke kelola produk"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface transition-colors hover:bg-surface-2"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight">Laporan Penjualan</h1>
            <p className="truncate text-xs text-muted">{subtitle}</p>
          </div>
        </div>
        <ThemeToggle />
      </header>

      <main className="flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex gap-2">
            {PRESETS.map(({ label, days }) => {
              const active = to === today && from === addDays(today, -(days - 1));
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => choosePreset(days)}
                  aria-pressed={active}
                  className={`rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "border border-border bg-surface hover:bg-surface-2"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-border bg-surface px-3 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
            <CalendarDays className="h-4 w-4 text-muted" aria-hidden="true" />
            <label htmlFor="from" className="sr-only">
              Tanggal awal
            </label>
            <input
              id="from"
              type="date"
              value={from}
              max={today}
              onChange={(event) => setFrom(event.target.value)}
              className="bg-transparent py-2 text-sm font-medium outline-none"
            />
            <span className="text-muted">–</span>
            <label htmlFor="to" className="sr-only">
              Tanggal akhir
            </label>
            <input
              id="to"
              type="date"
              value={to}
              max={today}
              onChange={(event) => setTo(event.target.value)}
              className="bg-transparent py-2 text-sm font-medium outline-none"
            />
          </div>
        </div>

        {rangeError && (
          <p role="alert" className="rounded-xl bg-warning-soft px-4 py-3 text-sm text-warning">
            {rangeError}
          </p>
        )}

        {failed && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-danger-soft px-4 py-3">
            <p role="alert" className="text-sm text-danger">
              {failed}
            </p>
            <button type="button" onClick={retry} className="text-sm font-semibold text-danger underline">
              Coba lagi
            </button>
          </div>
        )}

        <div
          className={`space-y-5 transition-opacity ${result?.key !== key ? "opacity-50" : ""}`}
          aria-busy={loading}
        >
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            {stats.map(({ label, value, Icon, tone }) => (
              <div key={label} className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-4 shadow-sm">
                <span className={`hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl sm:flex ${tone}`}>
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className="truncate text-lg font-bold tabular-nums sm:text-xl">{value}</dd>
                </div>
              </div>
            ))}
          </dl>

          {data && data.missingPayments.orders > 0 && (
            <div className="flex gap-3 rounded-2xl border border-warning/30 bg-warning-soft p-4 text-sm text-warning">
              <TriangleExclamationPoint className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <p>
                <span className="font-semibold">Pembayaran tidak tercatat:</span> {data.missingPayments.orders} order
                lunas ({rupiah.format(data.missingPayments.amount)}) tidak punya catatan pembayaran, jadi tidak muncul di
                rincian metode bayar.
              </p>
            </div>
          )}

          {data && data.refunds.length > 0 && (
            <section className="rounded-2xl border border-danger/30 bg-surface p-4 shadow-sm">
              <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-danger">
                <Undo2 className="h-4 w-4" aria-hidden="true" />
                Perlu refund ({data.refunds.length})
              </h2>
              <p className="mb-3 text-xs text-muted">
                Uang sudah masuk tapi tidak dihitung sebagai omzet. Kembalikan lewat dashboard Xendit atau transfer
                manual.
              </p>
              <ul className="divide-y divide-border">
                {data.refunds.map((refund) => (
                  <li key={refund.paymentId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="font-mono text-xs">{refund.invoiceNo}</p>
                      <p className="text-xs text-muted">
                        {REFUND_REASON[refund.reason]} · {METHOD_LABEL[refund.method] ?? refund.method} ·{" "}
                        {dateTime.format(new Date(refund.paidAt))}
                      </p>
                    </div>
                    <span className="font-semibold tabular-nums text-danger">{rupiah.format(refund.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="grid gap-5 lg:grid-cols-2">
            <section className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
              <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
                <ChartColumn className="h-4 w-4 text-primary" aria-hidden="true" />
                Omzet per hari
              </h2>
              {data ? (
                <Bars
                  label="Grafik omzet per hari"
                  values={data.byDay.map((day) => day.revenue)}
                  labels={data.byDay.map((day, i) => (i % dayStep === 0 ? shortDate.format(atNoon(day.date)) : null))}
                  titles={data.byDay.map(
                    (day) => `${shortDate.format(atNoon(day.date))}: ${rupiah.format(day.revenue)} (${day.orders} order)`,
                  )}
                />
              ) : (
                <div className="h-40 animate-pulse rounded-xl bg-surface-2" />
              )}
            </section>

            <section className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
              <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold">
                <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                Jam ramai (WIB)
              </h2>
              {data ? (
                <Bars
                  label="Grafik jumlah order per jam"
                  values={data.byHour.map((hour) => hour.orders)}
                  labels={data.byHour.map((hour) => (hour.hour % 3 === 0 ? String(hour.hour).padStart(2, "0") : null))}
                  titles={data.byHour.map(
                    (hour) =>
                      `${String(hour.hour).padStart(2, "0")}.00: ${hour.orders} order, ${rupiah.format(hour.revenue)}`,
                  )}
                />
              ) : (
                <div className="h-40 animate-pulse rounded-xl bg-surface-2" />
              )}
            </section>

            <section className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Wallet className="h-4 w-4 text-primary" aria-hidden="true" />
                Metode bayar & sumber order
              </h2>
              {data && data.byMethod.length === 0 && data.summary.orders === 0 ? (
                <p className="py-6 text-center text-sm text-muted">Belum ada transaksi di rentang ini.</p>
              ) : (
                <table className="w-full text-sm">
                  <tbody className="divide-y divide-border">
                    {data?.byMethod.map((method) => (
                      <tr key={method.method}>
                        <td className="py-2">{METHOD_LABEL[method.method] ?? method.method}</td>
                        <td className="py-2 text-right text-muted tabular-nums">{method.payments}×</td>
                        <td className="py-2 text-right font-semibold tabular-nums">{rupiah.format(method.amount)}</td>
                        <td className="w-14 py-2 text-right text-xs text-muted tabular-nums">
                          {share(method.amount, data.summary.revenue)}%
                        </td>
                      </tr>
                    ))}
                    {data && (
                      <>
                        <tr>
                          <td className="pt-4 text-muted">Dari kasir</td>
                          <td className="pt-4 text-right text-muted tabular-nums">{data.bySource.pos.orders}×</td>
                          <td className="pt-4 text-right font-semibold tabular-nums">
                            {rupiah.format(data.bySource.pos.revenue)}
                          </td>
                          <td className="pt-4 text-right text-xs text-muted tabular-nums">
                            {share(data.bySource.pos.revenue, data.summary.revenue)}%
                          </td>
                        </tr>
                        <tr>
                          <td className="py-2 text-muted">Dari QR meja</td>
                          <td className="py-2 text-right text-muted tabular-nums">{data.bySource.table_qr.orders}×</td>
                          <td className="py-2 text-right font-semibold tabular-nums">
                            {rupiah.format(data.bySource.table_qr.revenue)}
                          </td>
                          <td className="py-2 text-right text-xs text-muted tabular-nums">
                            {share(data.bySource.table_qr.revenue, data.summary.revenue)}%
                          </td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>
              )}
            </section>

            <section className="rounded-2xl border border-border bg-surface p-4 shadow-sm">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Trophy className="h-4 w-4 text-primary" aria-hidden="true" />
                Produk terlaris
              </h2>
              {data && data.topProducts.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">Belum ada produk terjual.</p>
              ) : (
                <ol className="divide-y divide-border">
                  {data?.topProducts.map((product, i) => (
                    <li key={product.name} className="flex items-center gap-3 py-2 text-sm">
                      <span className="w-5 shrink-0 text-right text-xs font-semibold text-muted tabular-nums">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{product.name}</span>
                      <span className="text-muted tabular-nums">{product.qty}×</span>
                      <span className="w-24 text-right font-semibold tabular-nums">{rupiah.format(product.revenue)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
