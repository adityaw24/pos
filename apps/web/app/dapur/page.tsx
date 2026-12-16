"use client";

import { ArrowLeft, Check, Clock, LoaderCircle, LogOut, Settings, Undo2, Utensils } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { useOutletSocket } from "@/hooks/use-outlet-socket";
import { api, ApiError } from "@/lib/api";

type Me = {
  id: string;
  name: string;
  role: "owner" | "admin" | "cashier" | "kitchen";
};

type KitchenStatus = "preparing" | "ready" | "served";

type KitchenOrder = {
  id: string;
  invoiceNo: string;
  source: "pos" | "table_qr";
  status: "preparing" | "ready";
  paymentStatus: string;
  customerName: string | null;
  note: string | null;
  createdAt: string;
  tableName: string | null;
  items: { name: string; qty: number }[];
};

const clock = new Intl.DateTimeFormat("id-ID", { hour: "2-digit", minute: "2-digit" });

const LATE_MINUTES = 15;
const TICK_MS = 30_000;

const COLUMNS: { status: KitchenOrder["status"]; title: string; empty: string; tone: string }[] = [
  {
    status: "preparing",
    title: "Diproses",
    empty: "Belum ada pesanan yang perlu dibuat.",
    tone: "bg-warning-soft text-warning",
  },
  {
    status: "ready",
    title: "Siap diantar",
    empty: "Belum ada pesanan yang siap diantar.",
    tone: "bg-primary-soft text-primary",
  },
];

export default function DapurPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [orders, setOrders] = useState<KitchenOrder[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [realtime, setRealtime] = useState(false);
  // 0 until the first tick, so nothing time-dependent is rendered during prerender.
  const [now, setNow] = useState(0);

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

  const loadOrders = useCallback(() => {
    api<{ orders: KitchenOrder[] }>("/api/kitchen/orders")
      .then((data) => {
        setOrders(data.orders);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat pesanan dapur.");
      });
  }, [handleAuthError]);

  const loadAll = useCallback(() => {
    Promise.all([api<Me>("/api/me"), api<{ orders: KitchenOrder[] }>("/api/kitchen/orders")])
      .then(([meData, orderData]) => {
        setMe(meData);
        setOrders(orderData.orders);
        setLoadError(null);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat pesanan dapur.");
      });
  }, [handleAuthError]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  useOutletSocket({
    enabled: me !== null,
    onEvent: (event) => {
      if (event.type === "connected") setRealtime(true);
      if (
        event.type === "order.created" ||
        event.type === "order.status" ||
        event.type === "order.cancelled" ||
        event.type === "order.paid"
      ) {
        loadOrders();
      }
    },
    onReconnect: loadOrders,
  });

  async function changeStatus(order: KitchenOrder, status: KitchenStatus) {
    if (pendingId) return;
    setPendingId(order.id);
    setActionError(null);
    try {
      await api(`/api/orders/${order.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status }),
      });
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        setActionError(`Status ${order.invoiceNo} sudah berubah di layar lain. Daftar sudah diperbarui.`);
      } else {
        setActionError("Gagal mengubah status pesanan. Coba lagi.");
      }
    } finally {
      setPendingId(null);
      loadOrders();
    }
  }

  async function handleLogout() {
    await api("/api/auth/sign-out", { method: "POST", body: "{}" }).catch(() => null);
    router.replace("/login");
  }

  if (loadError && !me) {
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
        <p className="animate-pulse text-sm text-muted">Memuat dapur...</p>
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 py-3 backdrop-blur sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          {me.role === "kitchen" ? (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
              <Utensils className="h-5 w-5" aria-hidden="true" />
            </span>
          ) : (
            <Link
              href="/kasir"
              aria-label="Kembali ke kasir"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface transition-colors hover:bg-surface-2"
            >
              <ArrowLeft className="h-5 w-5" aria-hidden="true" />
            </Link>
          )}
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight">Dapur</h1>
            <p className="flex items-center gap-1.5 text-xs text-muted">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${realtime ? "bg-primary" : "animate-pulse bg-warning"}`}
                aria-hidden="true"
              />
              <span className="sr-only">
                {realtime ? "Realtime terhubung." : "Menghubungkan realtime."}
              </span>
              <span className="truncate">{me.name}</span>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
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

      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {(actionError ?? loadError) && (
          <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
            {actionError ?? loadError}
          </p>
        )}

        <div className="grid gap-6 lg:grid-cols-2">
          {COLUMNS.map((column) => {
            const list = orders.filter((order) => order.status === column.status);
            return (
              <section key={column.status} aria-labelledby={`col-${column.status}`} className="space-y-3">
                <h2 id={`col-${column.status}`} className="flex items-center gap-2 text-lg font-semibold">
                  {column.title}
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-sm font-bold tabular-nums ${column.tone}`}
                  >
                    {list.length}
                  </span>
                </h2>

                {list.length === 0 ? (
                  <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted">
                    {column.empty}
                  </p>
                ) : (
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                    {list.map((order) => {
                      const minutes =
                        now > 0
                          ? Math.max(0, Math.floor((now - new Date(order.createdAt).getTime()) / 60_000))
                          : null;
                      const late = minutes !== null && minutes >= LATE_MINUTES && order.status === "preparing";
                      const busy = pendingId === order.id;
                      return (
                        <li
                          key={order.id}
                          className={`flex flex-col gap-3 rounded-2xl border bg-surface p-4 shadow-sm ${
                            late ? "border-warning ring-1 ring-warning" : "border-border"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-2xl font-bold leading-tight">
                                {order.tableName ?? (order.source === "pos" ? "Kasir" : "Meja")}
                              </p>
                              <p className="truncate text-sm text-muted">
                                {order.customerName ?? "Tanpa nama"} ·{" "}
                                <span className="font-mono text-xs">{order.invoiceNo}</span>
                              </p>
                            </div>
                            <div className="shrink-0 space-y-1 text-right">
                              <p
                                className={`flex items-center justify-end gap-1 text-sm font-semibold tabular-nums ${
                                  late ? "text-warning" : "text-muted"
                                }`}
                              >
                                <Clock className="h-4 w-4" aria-hidden="true" />
                                {minutes === null
                                  ? clock.format(new Date(order.createdAt))
                                  : `${minutes} mnt`}
                              </p>
                              <span
                                className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                  order.paymentStatus === "paid"
                                    ? "bg-primary-soft text-primary"
                                    : "bg-surface-2 text-muted"
                                }`}
                              >
                                {order.paymentStatus === "paid" ? "Lunas" : "Belum dibayar"}
                              </span>
                            </div>
                          </div>

                          <ul className="space-y-1 border-t border-border pt-3">
                            {order.items.map((item, index) => (
                              <li key={index} className="flex gap-3 text-lg leading-snug">
                                <span className="w-10 shrink-0 font-bold tabular-nums">{item.qty}×</span>
                                <span className="min-w-0 break-words">{item.name}</span>
                              </li>
                            ))}
                          </ul>

                          {order.note && (
                            <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm font-medium text-warning">
                              Catatan: {order.note}
                            </p>
                          )}

                          <div className="mt-auto flex gap-2">
                            {order.status === "ready" && (
                              <button
                                type="button"
                                onClick={() => changeStatus(order, "preparing")}
                                disabled={pendingId !== null}
                                aria-label={`Kembalikan ${order.invoiceNo} ke diproses`}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-3 text-sm font-medium text-muted transition-colors hover:bg-surface-2 disabled:opacity-40"
                              >
                                <Undo2 className="h-4 w-4" aria-hidden="true" />
                                <span className="hidden sm:inline">Kembali</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                changeStatus(order, order.status === "preparing" ? "ready" : "served")
                              }
                              disabled={pendingId !== null}
                              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-base font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
                            >
                              {busy ? (
                                <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Check className="h-5 w-5" aria-hidden="true" />
                              )}
                              {order.status === "preparing" ? "Siap" : "Sudah diantar"}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      </main>
    </div>
  );
}
