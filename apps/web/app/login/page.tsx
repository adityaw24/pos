"use client";

import {
  Banknote,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  LogIn,
  Mail,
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
      <section className="relative hidden overflow-hidden bg-gradient-to-br from-emerald-600 via-emerald-700 to-teal-900 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div
          className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-white/10 blur-3xl"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-teal-300/20 blur-3xl"
          aria-hidden="true"
        />
        <div className="relative flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 ring-1 ring-white/25 backdrop-blur">
            <Store className="h-6 w-6" aria-hidden="true" />
          </span>
          <span className="text-lg font-semibold">POS Kasir</span>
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
