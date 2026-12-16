"use client";

import { CircleCheck, Eye, EyeOff, LoaderCircle, LockKeyhole, Store } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type FormEvent } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

const MIN_PASSWORD = 8;

function resetErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const code = (err.data as { code?: unknown } | null)?.code;
    if (code === "INVALID_TOKEN" || code === "USER_NOT_FOUND") {
      return "Link sudah tidak berlaku atau sudah dipakai. Minta link baru.";
    }
    if (code === "PASSWORD_TOO_SHORT") return `Password minimal ${MIN_PASSWORD} karakter.`;
    if (code === "PASSWORD_TOO_LONG") return "Password terlalu panjang.";
    if (err.status === 429) return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
  }
  return "Gagal mengatur ulang password. Coba lagi.";
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <main className="flex flex-1 items-center justify-center p-6">
          <p className="animate-pulse text-sm text-muted">Memuat...</p>
        </main>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  );
}

function ResetPasswordContent() {
  const params = useSearchParams();
  // Kept in state so it survives removing it from the address bar below.
  const [token] = useState(() => params.get("token"));
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The token is a one-time secret: drop it from the URL so it isn't left in history or shared by accident.
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !token) return;
    if (password.length < MIN_PASSWORD) {
      setError(`Password minimal ${MIN_PASSWORD} karakter.`);
      return;
    }
    if (password !== confirm) {
      setError("Konfirmasi password tidak sama.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api("/api/auth/reset-password", {
        method: "POST",
        body: JSON.stringify({ newPassword: password, token }),
      });
      setPassword("");
      setConfirm("");
      setDone(true);
    } catch (err) {
      setError(resetErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="relative flex min-h-dvh flex-1 items-center justify-center p-4">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-sm shadow-primary/30">
            <Store className="h-6 w-6" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-xl font-bold">Atur ulang password</h1>
            <p className="mt-1 text-sm text-muted">Semua perangkat yang memakai akun ini akan keluar.</p>
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm">
          {done ? (
            <div className="space-y-4 text-center" role="status">
              <CircleCheck className="mx-auto h-10 w-10 text-primary" aria-hidden="true" />
              <p className="text-sm">Password sudah diganti. Masuk dengan password baru.</p>
              <Link
                href="/login"
                className="flex w-full items-center justify-center rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                Ke halaman login
              </Link>
            </div>
          ) : !token ? (
            <div className="space-y-4 text-center">
              <p className="text-sm">Link tidak lengkap. Buka lagi link dari email, atau minta link baru.</p>
              <Link href="/lupa-password" className="text-sm font-semibold text-primary hover:underline">
                Minta link baru
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4" noValidate>
              {(
                [
                  { id: "new-password", label: `Password baru (min. ${MIN_PASSWORD} karakter)`, value: password, set: setPassword },
                  { id: "confirm-password", label: "Ulangi password baru", value: confirm, set: setConfirm },
                ] as const
              ).map((field) => (
                <div key={field.id} className="space-y-1.5">
                  <label htmlFor={field.id} className="block text-sm font-medium">
                    {field.label}
                  </label>
                  <div className="relative">
                    <LockKeyhole
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                      aria-hidden="true"
                    />
                    <input
                      id={field.id}
                      type={show ? "text" : "password"}
                      autoComplete="new-password"
                      value={field.value}
                      onChange={(event) => {
                        field.set(event.target.value);
                        setError(null);
                      }}
                      className="w-full rounded-xl border border-border bg-background py-2.5 pl-9 pr-3 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setShow((value) => !value)}
                aria-pressed={show}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-foreground"
              >
                {show ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                {show ? "Sembunyikan" : "Tampilkan"} password
              </button>
              {error && (
                <div role="alert" className="space-y-1 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  <p>{error}</p>
                  {error.startsWith("Link") && (
                    <Link href="/lupa-password" className="font-semibold underline">
                      Minta link baru
                    </Link>
                  )}
                </div>
              )}
              <button
                type="submit"
                disabled={saving}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition hover:bg-primary-hover disabled:opacity-50"
              >
                {saving && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                Simpan password baru
              </button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
