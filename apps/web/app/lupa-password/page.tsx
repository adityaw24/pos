"use client";

import { ArrowLeft, LoaderCircle, Mail, MailCheck, Store } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

export default function LupaPasswordPage() {
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const value = email.trim();
    if (!value) {
      setError("Isi email akunmu.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      await api("/api/auth/request-password-reset", {
        method: "POST",
        body: JSON.stringify({ email: value }),
      });
      setSent(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        setError("Terlalu banyak permintaan. Coba lagi dalam 15 menit.");
      } else if (err instanceof ApiError && err.status === 400) {
        setError("Format email tidak valid.");
      } else {
        setError("Gagal mengirim permintaan. Periksa koneksi lalu coba lagi.");
      }
    } finally {
      setSending(false);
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
            <h1 className="text-xl font-bold">Lupa password</h1>
            <p className="mt-1 text-sm text-muted">Kami kirim link untuk mengatur ulang password ke email akunmu.</p>
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-surface p-6 shadow-sm">
          {sent ? (
            <div className="space-y-3 text-center" role="status">
              <MailCheck className="mx-auto h-10 w-10 text-primary" aria-hidden="true" />
              <p className="text-sm">
                Kalau <span className="font-semibold">{email.trim()}</span> terdaftar, link untuk mengatur ulang
                password sudah dikirim. Link berlaku 1 jam.
              </p>
              <p className="text-xs text-muted">
                Cek juga folder spam. Tidak ada email? Minta owner mengatur ulang password dari menu Pengaturan.
              </p>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <label htmlFor="email" className="block text-sm font-medium">
                  Email
                </label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      setError(null);
                    }}
                    className="w-full rounded-xl border border-border bg-background py-2.5 pl-9 pr-3 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </div>
              {error && (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {error}
                </p>
              )}
              <button
                type="submit"
                disabled={sending}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition hover:bg-primary-hover disabled:opacity-50"
              >
                {sending && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                Kirim link
              </button>
            </form>
          )}
        </div>

        <Link
          href="/login"
          className="mx-auto flex w-fit items-center gap-1.5 text-sm font-medium text-muted hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Kembali ke login
        </Link>
      </div>
    </main>
  );
}
