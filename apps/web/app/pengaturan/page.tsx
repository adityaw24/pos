"use client";

import { ArrowLeft, Check, LoaderCircle, Percent, Store } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type Me = {
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "cashier" | "kitchen";
};

type OutletSettings = { name: string; taxRateBps: number; serviceChargeBps: number };

type OutletForm = { name: string; tax: string; service: string };

// Same cap as the API (5000 bps).
const MAX_PERCENT = 50;
const EXAMPLE_SUBTOTAL = 100_000;

const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 });

const inputClass =
  "w-full rounded-xl border border-border bg-background px-3 py-2.5 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60";

const toPercentText = (bps: number) => String(bps / 100).replace(".", ",");

// "11", "2,5" or "2.5" -> basis points; null if not 0–50 with at most two decimals.
function parsePercent(text: string): number | null {
  const value = Number(text.trim().replace(",", "."));
  if (!text.trim() || !Number.isFinite(value) || value < 0 || value > MAX_PERCENT) return null;
  const bps = Math.round(value * 100);
  return Math.abs(value * 100 - bps) < 1e-6 ? bps : null;
}

const toForm = (settings: OutletSettings): OutletForm => ({
  name: settings.name,
  tax: toPercentText(settings.taxRateBps),
  service: toPercentText(settings.serviceChargeBps),
});

export default function PengaturanPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<OutletForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [outletError, setOutletError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let ignore = false;
    api<Me>("/api/me")
      .then(async (user) => {
        if (ignore) return;
        setMe(user);
        if (user.role !== "owner" && user.role !== "admin") return;
        const settings = await api<OutletSettings>("/api/outlet/settings");
        if (!ignore) setForm(toForm(settings));
      })
      .catch((err: unknown) => {
        if (ignore) return;
        if (err instanceof ApiError && err.status === 401) {
          router.replace("/login");
          return;
        }
        setLoadError("Gagal memuat pengaturan. Muat ulang halaman.");
      });
    return () => {
      ignore = true;
    };
  }, [router]);

  function update(field: keyof OutletForm, value: string) {
    setForm((prev) => (prev ? { ...prev, [field]: value } : prev));
    setSaved(false);
    setOutletError(null);
  }

  async function saveOutlet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || saving) return;
    const taxRateBps = parsePercent(form.tax);
    const serviceChargeBps = parsePercent(form.service);
    if (!form.name.trim()) {
      setOutletError("Nama outlet wajib diisi.");
      return;
    }
    if (taxRateBps === null || serviceChargeBps === null) {
      setOutletError(`Pajak dan service harus angka 0–${MAX_PERCENT}%, maksimal 2 angka di belakang koma.`);
      return;
    }
    setSaving(true);
    setOutletError(null);
    try {
      const settings = await api<OutletSettings>("/api/outlet/settings", {
        method: "PATCH",
        body: JSON.stringify({ name: form.name.trim(), taxRateBps, serviceChargeBps }),
      });
      setForm(toForm(settings));
      setSaved(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/login");
      } else if (err instanceof ApiError && err.status === 403) {
        setOutletError("Hanya owner yang bisa mengubah pengaturan outlet.");
      } else if (err instanceof ApiError && err.status === 400) {
        setOutletError("Periksa lagi isian: nama 1–80 karakter, pajak dan service 0–50%.");
      } else {
        setOutletError("Gagal menyimpan. Coba lagi.");
      }
    } finally {
      setSaving(false);
    }
  }

  const isOwner = me?.role === "owner";
  const taxBps = form ? parsePercent(form.tax) : null;
  const serviceBps = form ? parsePercent(form.service) : null;
  // Same formula as checkout: service on the subtotal, tax on subtotal + service.
  const exampleService =
    serviceBps === null ? null : Math.round((EXAMPLE_SUBTOTAL * serviceBps) / 10_000);
  const exampleTax =
    taxBps === null || exampleService === null
      ? null
      : Math.round(((EXAMPLE_SUBTOTAL + exampleService) * taxBps) / 10_000);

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
            <h1 className="truncate text-base font-semibold leading-tight">Pengaturan</h1>
            <p className="truncate text-xs text-muted">{me ? `${me.name} · ${me.email}` : "Memuat..."}</p>
          </div>
        </div>
        <ThemeToggle />
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {loadError && (
          <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
            {loadError}
          </p>
        )}

        {me && (me.role === "owner" || me.role === "admin") && (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Store className="h-4 w-4 text-primary" aria-hidden="true" />
              Outlet, pajak & service
            </h2>
            <p className="mt-1 text-xs text-muted">
              Berlaku untuk order baru di kasir dan di QR meja. Order lama tetap memakai tarif saat transaksi.
              {!isOwner && " Hanya owner yang bisa mengubah."}
            </p>

            {!form ? (
              <div className="mt-4 h-40 animate-pulse rounded-xl bg-surface-2" />
            ) : (
              <form onSubmit={saveOutlet} className="mt-4 space-y-4" noValidate>
                <div className="space-y-1.5">
                  <label htmlFor="outlet-name" className="block text-sm font-medium">
                    Nama outlet
                  </label>
                  <input
                    id="outlet-name"
                    value={form.name}
                    maxLength={80}
                    disabled={!isOwner}
                    onChange={(event) => update("name", event.target.value)}
                    className={inputClass}
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {(
                    [
                      { field: "tax", label: "Pajak (PB1/PPN)" },
                      { field: "service", label: "Service charge" },
                    ] as const
                  ).map(({ field, label }) => (
                    <div key={field} className="space-y-1.5">
                      <label htmlFor={`outlet-${field}`} className="block text-sm font-medium">
                        {label}
                      </label>
                      <div className="relative">
                        <input
                          id={`outlet-${field}`}
                          inputMode="decimal"
                          value={form[field]}
                          disabled={!isOwner}
                          onChange={(event) => update(field, event.target.value)}
                          aria-invalid={parsePercent(form[field]) === null}
                          className={`${inputClass} pr-10 tabular-nums`}
                        />
                        <Percent
                          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                          aria-hidden="true"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rounded-xl bg-background p-3 text-xs text-muted">
                  <p className="mb-1 font-medium text-foreground">Contoh untuk subtotal {rupiah.format(EXAMPLE_SUBTOTAL)}</p>
                  {exampleService === null || exampleTax === null ? (
                    <p>Isi pajak dan service dengan angka 0–{MAX_PERCENT}.</p>
                  ) : (
                    <p className="tabular-nums">
                      Service {rupiah.format(exampleService)} + pajak {rupiah.format(exampleTax)} = total{" "}
                      <span className="font-semibold text-foreground">
                        {rupiah.format(EXAMPLE_SUBTOTAL + exampleService + exampleTax)}
                      </span>
                    </p>
                  )}
                </div>

                {outletError && (
                  <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                    {outletError}
                  </p>
                )}

                {isOwner && (
                  <div className="flex items-center justify-end gap-3">
                    {saved && (
                      <span className="inline-flex items-center gap-1.5 text-sm text-primary" role="status">
                        <Check className="h-4 w-4" aria-hidden="true" />
                        Tersimpan
                      </span>
                    )}
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-50"
                    >
                      {saving && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      Simpan
                    </button>
                  </div>
                )}
              </form>
            )}
          </section>
        )}

        {me && me.role !== "owner" && me.role !== "admin" && (
          <p className="rounded-2xl border border-border bg-surface p-5 text-sm text-muted shadow-sm">
            Pengaturan outlet hanya untuk owner dan admin.
          </p>
        )}
      </main>
    </div>
  );
}
