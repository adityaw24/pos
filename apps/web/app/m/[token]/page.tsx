"use client";

import { QrCode, RefreshCw, Store, Utensils } from "lucide-react";
import Image from "next/image";
import { useParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type Menu = {
  outlet: { name: string; taxRateBps: number; serviceChargeBps: number; payFirst: boolean };
  table: { name: string };
  categories: { id: string; name: string }[];
  products: {
    id: string;
    name: string;
    categoryId: string | null;
    price: number;
    imageUrl: string | null;
    soldOut: boolean;
  }[];
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; menu: Menu }
  | { status: "invalid" }
  | { status: "error"; message: string };

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

const percent = (bps: number) => `${(bps / 100).toLocaleString("id-ID")}%`;

function MenuSkeleton() {
  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <div className="h-16 border-b border-border bg-surface" />
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="aspect-[3/4] animate-pulse rounded-2xl bg-surface-2" />
        ))}
      </div>
    </div>
  );
}

// useParams suspends during prerender for request-time params, so the page shell is the skeleton above.
export default function TableMenuPage() {
  return (
    <Suspense fallback={<MenuSkeleton />}>
      <TableMenu />
    </Suspense>
  );
}

function TableMenu() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [activeCategory, setActiveCategory] = useState("all");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let ignore = false;
    api<Menu>(`/api/public/menu/${encodeURIComponent(token)}`)
      .then((menu) => {
        if (!ignore) setState({ status: "ready", menu });
      })
      .catch((err: unknown) => {
        if (ignore) return;
        if (err instanceof ApiError && err.status === 404) {
          setState({ status: "invalid" });
        } else if (err instanceof ApiError && err.status === 429) {
          setState({ status: "error", message: "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi." });
        } else {
          setState({ status: "error", message: "Menu gagal dimuat. Periksa koneksi lalu coba lagi." });
        }
      });
    return () => {
      ignore = true;
    };
  }, [token, reloadKey]);

  if (state.status === "loading") return <MenuSkeleton />;

  if (state.status === "invalid" || state.status === "error") {
    const invalid = state.status === "invalid";
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 rounded-3xl border border-border bg-surface p-6 text-center shadow-sm">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-warning-soft text-warning">
            <QrCode className="h-6 w-6" aria-hidden="true" />
          </span>
          <p role="alert" className="text-sm font-medium">
            {invalid
              ? "QR tidak valid atau meja sedang tidak aktif. Minta bantuan kasir."
              : state.message}
          </p>
          {!invalid && (
            <button
              type="button"
              onClick={() => {
                setState({ status: "loading" });
                setReloadKey((key) => key + 1);
              }}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Coba lagi
            </button>
          )}
        </div>
      </main>
    );
  }

  const { menu } = state;
  const hasUncategorized = menu.products.some((p) => p.categoryId === null);
  const pills = [
    { id: "all", name: "Semua" },
    ...menu.categories,
    ...(hasUncategorized ? [{ id: "none", name: "Lainnya" }] : []),
  ];
  const visible =
    activeCategory === "all"
      ? menu.products
      : menu.products.filter((p) => (p.categoryId ?? "none") === activeCategory);

  const charges = [
    menu.outlet.taxRateBps > 0 ? `pajak ${percent(menu.outlet.taxRateBps)}` : null,
    menu.outlet.serviceChargeBps > 0 ? `service ${percent(menu.outlet.serviceChargeBps)}` : null,
  ].filter(Boolean);

  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-border bg-surface/90 backdrop-blur">
        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm shadow-primary/30">
              <Store className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold leading-tight">{menu.outlet.name}</h1>
              <p className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                <Utensils className="h-3 w-3" aria-hidden="true" />
                {menu.table.name}
              </p>
            </div>
          </div>
          <ThemeToggle />
        </div>

        {pills.length > 2 && (
          <nav className="flex gap-2 overflow-x-auto px-4 pb-3 sm:px-6" aria-label="Kategori">
            {pills.map((category) => {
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
        )}
      </header>

      <main className="flex-1 space-y-4 px-4 py-4 sm:px-6 sm:py-6">
        {visible.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted">
            Belum ada menu yang tersedia.
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] sm:gap-4">
            {visible.map((product) => (
              <li
                key={product.id}
                className={`flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm ${
                  product.soldOut ? "opacity-60" : ""
                }`}
              >
                <div className="relative aspect-[4/3] bg-gradient-to-br from-primary-soft to-surface-2">
                  {product.imageUrl ? (
                    <Image
                      src={product.imageUrl}
                      alt=""
                      width={320}
                      height={240}
                      unoptimized
                      className={`h-full w-full object-cover ${product.soldOut ? "grayscale" : ""}`}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex h-full w-full items-center justify-center text-3xl font-bold text-primary"
                    >
                      {product.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                  {product.soldOut && (
                    <span className="absolute left-2 top-2 rounded-full bg-danger px-2 py-0.5 text-xs font-semibold text-white">
                      Habis
                    </span>
                  )}
                </div>
                <div className="flex flex-1 flex-col gap-1 p-3">
                  <p className="line-clamp-2 text-sm font-medium leading-snug">{product.name}</p>
                  <p className="mt-auto text-sm font-bold text-primary tabular-nums">
                    {rupiah.format(product.price)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}

        <p className="pb-4 text-center text-xs text-muted">
          {charges.length > 0 ? `Harga belum termasuk ${charges.join(" dan ")}. ` : ""}
          Pemesanan langsung dari meja segera hadir. Untuk saat ini, silakan pesan ke kasir.
        </p>
      </main>
    </div>
  );
}
