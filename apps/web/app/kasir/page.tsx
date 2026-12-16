"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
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

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

const formatRupiah = (value: number) => rupiah.format(value);

const QUICK_CASH = [20_000, 50_000, 100_000];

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
  const [receipt, setReceipt] = useState<CheckoutResult | null>(null);
  const [realtime, setRealtime] = useState(false);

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

  const loadAll = useCallback(() => {
    Promise.all([
      api<Me>("/api/me"),
      api<Category[]>("/api/categories"),
      api<Product[]>("/api/products"),
    ])
      .then(([meData, categoryData, productData]) => {
        setMe(meData);
        setCategories(categoryData);
        setProducts(productData);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat data kasir.");
      });
  }, [handleAuthError]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useOutletSocket({
    enabled: me !== null,
    onEvent: (event) => {
      if (event.type === "connected") setRealtime(true);
      if (event.type === "order.paid" || event.type === "product.updated") loadProducts();
      if (event.type === "category.updated") loadAll();
    },
    onReconnect: loadAll,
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
  const canPay = cartLines.length > 0 && cash >= total && !pending;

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
        if (err instanceof ApiError && err.status === 409) {
          setError("Stok tidak mencukupi. Daftar produk sudah diperbarui, cek keranjang.");
        } else {
          setError(err instanceof ApiError ? err.message : "Pembayaran gagal. Coba lagi.");
        }
      }
    } finally {
      setPending(false);
      loadProducts();
    }
  }

  async function handleLogout() {
    await api("/api/auth/sign-out", { method: "POST", body: "{}" }).catch(() => null);
    router.replace("/login");
  }

  if (loadError) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
        <p role="alert" className="text-red-600">
          {loadError}
        </p>
        <button
          type="button"
          onClick={() => {
            setLoadError(null);
            loadAll();
          }}
          className="rounded-md border border-black/15 px-3 py-2 text-sm dark:border-white/20"
        >
          Coba lagi
        </button>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <p>Memuat...</p>
      </main>
    );
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section className="flex-1 space-y-4 p-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">{me.outlet?.name ?? "Kasir"}</h1>
            <p className="flex items-center gap-2 text-sm opacity-70">
              <span
                className={`h-2 w-2 rounded-full ${realtime ? "bg-green-500" : "bg-yellow-500"}`}
                aria-hidden="true"
              />
              {me.name} · {me.role}
            </p>
          </div>
          <div className="flex gap-2">
            {(me.role === "owner" || me.role === "admin") && (
              <Link
                href="/kelola"
                className="rounded-md border border-black/15 px-3 py-2 text-sm dark:border-white/20"
              >
                Kelola produk
              </Link>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="rounded-md border border-black/15 px-3 py-2 text-sm dark:border-white/20"
            >
              Keluar
            </button>
          </div>
        </header>

        <nav className="flex flex-wrap gap-2" aria-label="Kategori">
          {[{ id: "all", name: "Semua" }, ...categories].map((category) => (
            <button
              key={category.id}
              type="button"
              onClick={() => setActiveCategory(category.id)}
              aria-pressed={activeCategory === category.id}
              className={`rounded-full border px-3 py-1 text-sm ${
                activeCategory === category.id
                  ? "border-transparent bg-black text-white dark:bg-white dark:text-black"
                  : "border-black/15 dark:border-white/20"
              }`}
            >
              {category.name}
            </button>
          ))}
        </nav>

        {visibleProducts.length === 0 ? (
          <p className="text-sm opacity-70">Belum ada produk aktif.</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
            {visibleProducts.map((product) => {
              const inCart = cart[product.id] ?? 0;
              const soldOut = product.trackStock && product.stock - inCart <= 0;
              return (
                <li key={product.id}>
                  <button
                    type="button"
                    onClick={() => setQty(product, inCart + 1)}
                    disabled={soldOut}
                    className="flex h-full w-full flex-col overflow-hidden rounded-lg border border-black/10 text-left hover:border-black/30 disabled:opacity-40 dark:border-white/15 dark:hover:border-white/40"
                  >
                    <span className="block aspect-[4/3] w-full bg-black/5 dark:bg-white/10">
                      {product.imageUrl ? (
                        <Image
                          src={product.imageUrl}
                          alt=""
                          width={320}
                          height={240}
                          unoptimized
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span
                          className="flex h-full items-center justify-center text-2xl font-semibold opacity-30"
                          aria-hidden="true"
                        >
                          {product.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                    </span>
                    <span className="flex flex-col items-start gap-0.5 p-2">
                      <span className="line-clamp-2 text-sm font-medium">{product.name}</span>
                      <span className="text-sm font-semibold tabular-nums">
                        {formatRupiah(product.price)}
                      </span>
                      {product.trackStock && (
                        <span className="text-xs opacity-70">
                          {soldOut ? "Habis" : `Stok ${product.stock - inCart}`}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <aside className="flex w-full flex-col gap-4 border-t border-black/10 p-4 lg:w-96 lg:border-t-0 lg:border-l dark:border-white/15">
        <h2 className="font-semibold">Keranjang</h2>

        {cartLines.length === 0 ? (
          <p className="text-sm opacity-70">Pilih produk untuk mulai transaksi.</p>
        ) : (
          <ul className="space-y-2">
            {cartLines.map(({ product, qty }) => (
              <li key={product.id} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{product.name}</p>
                  <p className="text-xs opacity-70">{formatRupiah(product.price * qty)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setQty(product, qty - 1)}
                  aria-label={`Kurangi ${product.name}`}
                  className="rounded border border-black/15 p-1 dark:border-white/20"
                >
                  <Minus className="h-4 w-4" aria-hidden="true" />
                </button>
                <span className="w-6 text-center text-sm tabular-nums">{qty}</span>
                <button
                  type="button"
                  onClick={() => setQty(product, qty + 1)}
                  disabled={product.trackStock && qty >= product.stock}
                  aria-label={`Tambah ${product.name}`}
                  className="rounded border border-black/15 p-1 disabled:opacity-40 dark:border-white/20"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setQty(product, 0)}
                  aria-label={`Hapus ${product.name}`}
                  className="p-1 opacity-70 hover:opacity-100"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        <dl className="space-y-1 border-t border-black/10 pt-3 text-sm tabular-nums dark:border-white/15">
          <div className="flex justify-between">
            <dt>Subtotal</dt>
            <dd>{formatRupiah(subtotal)}</dd>
          </div>
          {serviceCharge > 0 && (
            <div className="flex justify-between">
              <dt>Service</dt>
              <dd>{formatRupiah(serviceCharge)}</dd>
            </div>
          )}
          <div className="flex justify-between">
            <dt>Pajak</dt>
            <dd>{formatRupiah(tax)}</dd>
          </div>
          <div className="flex justify-between text-base font-semibold">
            <dt>Total</dt>
            <dd>{formatRupiah(total)}</dd>
          </div>
        </dl>

        <div className="space-y-2">
          <label htmlFor="cash" className="block text-sm">
            Uang diterima (tunai)
          </label>
          <input
            id="cash"
            inputMode="numeric"
            value={cashInput}
            onChange={(event) => setCashInput(event.target.value.replace(/\D/g, "").slice(0, 10))}
            placeholder="0"
            className="w-full rounded-md border border-black/15 bg-transparent px-3 py-2 tabular-nums dark:border-white/20"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setCashInput(String(total))}
              disabled={total === 0}
              className="rounded-md border border-black/15 px-2 py-1 text-sm disabled:opacity-40 dark:border-white/20"
            >
              Uang pas
            </button>
            {QUICK_CASH.map((amount) => (
              <button
                key={amount}
                type="button"
                onClick={() => setCashInput(String(amount))}
                className="rounded-md border border-black/15 px-2 py-1 text-sm dark:border-white/20"
              >
                {formatRupiah(amount)}
              </button>
            ))}
          </div>
          {cartLines.length > 0 && cash > 0 && (
            <p className="text-sm tabular-nums">
              {cash >= total
                ? `Kembalian ${formatRupiah(cash - total)}`
                : `Kurang ${formatRupiah(total - cash)}`}
            </p>
          )}
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={handlePay}
          disabled={!canPay}
          className="rounded-md bg-black px-3 py-3 font-medium text-white disabled:opacity-40 dark:bg-white dark:text-black"
        >
          {pending ? "Memproses..." : `Bayar ${formatRupiah(total)}`}
        </button>
      </aside>

      {receipt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-title"
          className="fixed inset-0 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-sm space-y-4 rounded-xl bg-[var(--background)] p-6 shadow-lg">
            <h2 id="receipt-title" className="text-lg font-semibold">
              Pembayaran berhasil
            </h2>
            <p className="font-mono text-sm">{receipt.order.invoiceNo}</p>
            <dl className="space-y-1 text-sm tabular-nums">
              <div className="flex justify-between">
                <dt>Total</dt>
                <dd>{formatRupiah(receipt.order.total)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>Tunai</dt>
                <dd>{formatRupiah(receipt.payment.cashReceived)}</dd>
              </div>
              <div className="flex justify-between text-xl font-semibold">
                <dt>Kembalian</dt>
                <dd>{formatRupiah(receipt.payment.changeAmount)}</dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => setReceipt(null)}
              autoFocus
              className="w-full rounded-md bg-black px-3 py-2 font-medium text-white dark:bg-white dark:text-black"
            >
              Transaksi baru
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
