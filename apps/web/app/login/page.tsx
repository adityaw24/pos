"use client";

import {
  Banknote,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  LogIn,
  Mail,
  ChefHat,
  CircleCheck,
  QrCode,
  ReceiptText,
  ShieldCheck,
  Sparkles,
  Store,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

const HIGHLIGHTS = [
  { Icon: Zap, text: "Stok dan katalog sinkron realtime antar-kasir" },
  { Icon: Banknote, text: "Hitung total, pajak, dan kembalian otomatis" },
  { Icon: ShieldCheck, text: "Harga dan stok divalidasi di server" },
];

// Intentionally public: the API locks this account down (cashier role, no credential changes).
const DEMO_EMAIL = process.env.NEXT_PUBLIC_DEMO_EMAIL;
const DEMO_PASSWORD = process.env.NEXT_PUBLIC_DEMO_PASSWORD;

function loginErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return "Email atau password salah.";
    if (err.status === 429) return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
  }
  return "Login gagal. Coba lagi.";
}

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function signIn(email: FormDataEntryValue | null, password: FormDataEntryValue | null) {
    setShowPassword(false);
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/sign-in/email", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      router.replace("/kasir");
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    signIn(form.get("email"), form.get("password"));
  }

  const fieldClass =
    "flex items-center gap-2 rounded-xl border border-border bg-background px-3 transition focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20";

  return (
    <main className="grid min-h-dvh flex-1 lg:grid-cols-2">
      <section className="relative hidden overflow-hidden bg-gradient-to-br from-emerald-500 via-emerald-700 to-teal-950 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(rgba(255,255,255,0.12)_1px,transparent_1px)] [background-size:22px_22px] [mask-image:linear-gradient(to_bottom,black,transparent_85%)]"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-emerald-300/25 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-teal-400/20 blur-3xl"
          aria-hidden="true"
        />

        <div className="relative flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white text-emerald-600 shadow-lg shadow-emerald-950/30">
            <ReceiptText className="h-6 w-6" aria-hidden="true" />
          </span>
          <span className="text-lg font-semibold">POS Kasir</span>
        </div>

        <div className="relative flex flex-1 items-center justify-center py-10" aria-hidden="true">
          <div className="relative w-full max-w-sm">
            <div className="rotate-[-3deg] rounded-3xl border border-white/20 bg-white/10 p-5 shadow-2xl shadow-emerald-950/40 backdrop-blur-md">
              <div className="flex items-center justify-between text-xs text-white/70">
                <span className="font-mono">DEMO-20261216-A7381</span>
                <span>Meja 4</span>
              </div>
              <div className="mt-4 space-y-2.5 text-sm">
                {[
                  { name: "Nasi Goreng Spesial", qty: 2, price: "Rp 56.000" },
                  { name: "Es Teh Manis", qty: 2, price: "Rp 10.000" },
                  { name: "Kopi Susu Gula Aren", qty: 1, price: "Rp 22.000" },
                ].map((item) => (
                  <div key={item.name} className="flex justify-between gap-3">
                    <span className="truncate text-white/90">
                      <span className="text-white/60">{item.qty}×</span> {item.name}
                    </span>
                    <span className="shrink-0 tabular-nums text-white/90">{item.price}</span>
                  </div>
                ))}
              </div>
              <div className="mt-4 flex items-end justify-between border-t border-dashed border-white/25 pt-3">
                <span className="text-xs text-white/70">Total (pajak 11%)</span>
                <span className="text-2xl font-bold tabular-nums">Rp 97.680</span>
              </div>
            </div>

            <div className="absolute -right-6 -top-6 flex items-center gap-2.5 rounded-2xl bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xl shadow-emerald-950/30">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
                <QrCode className="h-4 w-4" />
              </span>
              <span>
                <span className="block text-[11px] text-slate-500">QRIS diterima</span>
                <span className="font-semibold">Lunas</span>
              </span>
            </div>

            <div className="absolute -bottom-7 -left-6 flex items-center gap-2.5 rounded-2xl bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xl shadow-emerald-950/30">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-600">
                <ChefHat className="h-4 w-4" />
              </span>
              <span>
                <span className="block text-[11px] text-slate-500">Dapur</span>
                <span className="font-semibold">Siap diantar</span>
              </span>
              <CircleCheck className="h-4 w-4 text-emerald-500" />
            </div>
          </div>
        </div>

        <div className="relative max-w-md space-y-6">
          <h2 className="text-4xl font-bold leading-tight tracking-tight">
            Kasir cepat untuk kafe dan restoran.
          </h2>
          <ul className="space-y-3">
            {HIGHLIGHTS.map(({ Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-white/90">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15">
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
                {text}
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="relative flex flex-col items-center justify-center p-6 sm:p-10">
        <ThemeToggle className="absolute right-4 top-4 sm:right-6 sm:top-6" />

        <div className="w-full max-w-sm space-y-8">
          <div className="space-y-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/25 lg:hidden">
              <Store className="h-6 w-6" aria-hidden="true" />
            </span>
            <h1 className="text-2xl font-bold tracking-tight">Masuk ke POS</h1>
            <p className="text-sm text-muted">Gunakan akun yang dibuat oleh owner outlet.</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="email" className="block text-sm font-medium">
                Email
              </label>
              <div className={fieldClass}>
                <Mail className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="nama@contoh.com"
                  className="w-full bg-transparent py-2.5 outline-none placeholder:text-muted/60"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="password" className="block text-sm font-medium">
                  Password
                </label>
                <Link href="/lupa-password" className="text-xs font-medium text-primary hover:underline">
                  Lupa password?
                </Link>
              </div>
              <div className={fieldClass}>
                <Lock className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                <input
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  minLength={8}
                  className="w-full bg-transparent py-2.5 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-controls="password"
                  aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                  title={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                  className="-mr-1 rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={pending}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:bg-primary-hover active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {pending ? (
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <LogIn className="h-4 w-4" aria-hidden="true" />
              )}
              {pending ? "Memproses..." : "Masuk"}
            </button>
          </form>

          {DEMO_EMAIL && DEMO_PASSWORD && (
            <div className="space-y-3 rounded-2xl border border-dashed border-primary/40 bg-primary-soft/40 p-4">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm font-semibold">Mau coba langsung?</p>
                  <p className="text-xs text-muted">
                    Masuk sebagai kasir demo. Akun ini dipakai bersama pengunjung lain, jadi
                    transaksi dan shift-nya bisa terlihat oleh siapa saja.
                  </p>
                  <p className="truncate font-mono text-xs text-muted">{DEMO_EMAIL}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => signIn(DEMO_EMAIL, DEMO_PASSWORD)}
                disabled={pending}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-primary/40 bg-surface px-4 py-2.5 text-sm font-semibold text-primary transition hover:border-primary hover:bg-primary-soft disabled:opacity-60"
              >
                {pending ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                )}
                Coba akun demo
              </button>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
