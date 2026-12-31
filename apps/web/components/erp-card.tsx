"use client";

import { ChartNoAxesCombined, LoaderCircle } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "@/lib/api";

type Link = {
  keyHint: string;
  nextDay: string;
  waiting: boolean;
  lastSentAt: string | null;
  lastError: string | null;
  sending: boolean;
};
type Status = { available: false } | { available: true; today: string; link: Link | null };

const dayFormat = new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeZone: "UTC" });
const day = (value: string) => dayFormat.format(new Date(`${value}T00:00:00Z`));
const time = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });

const MAX_DAYS_BACK = 92;
const daysBefore = (value: string, n: number) =>
  new Date(Date.parse(`${value}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

const inputClass =
  "w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm outline-none transition focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/30";
const buttonClass =
  "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:opacity-50";
const primaryClass = `${buttonClass} bg-primary text-primary-foreground hover:bg-primary-hover`;
const quietClass = `${buttonClass} border border-border hover:bg-surface-2`;

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 400) return "Periksa lagi kunci dan tanggalnya. Kunci dari ERP diawali rgk_.";
    if (err.status === 422) return err.message;
    if (err.status === 429) return "Terlalu sering mencoba. Tunggu sebentar.";
    if (err.status === 401) return "Sesi berakhir. Masuk lagi.";
  }
  return "Gagal menghubungi server. Coba lagi.";
}

/** Connects the outlet to the ERP, which takes its sales a day later. */
export function ErpCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [form, setForm] = useState<"none" | "key" | "disconnect">("none");
  const [key, setKey] = useState("");
  const [since, setSince] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const link = status?.available ? status.link : null;
  const sending = link?.sending ?? false;

  useEffect(() => {
    let ignore = false;
    const load = () =>
      api<Status>("/api/erp").then(
        (data) => !ignore && setStatus(data),
        // The rest of the page works without this card.
        () => undefined,
      );
    void load();
    const timer = sending ? setInterval(load, 3000) : undefined;
    return () => {
      ignore = true;
      clearInterval(timer);
    };
  }, [sending]);

  if (!status?.available) return null;
  const { today } = status;

  async function run(path: string, init: RequestInit) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await api<Status>(path, init));
      setForm("none");
      setKey("");
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run("/api/erp/link", {
      method: "POST",
      body: JSON.stringify({ key: key.trim(), since: link ? undefined : since || today }),
    });
  }

  const complete = link !== null && link.nextDay >= today;
  return (
    <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
          <ChartNoAxesCombined className="h-5 w-5" aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-semibold">Sambungan ERP</h2>
          <p className="text-xs text-muted">
            Penjualan outlet ini dikirim ke Rangkap ERP setiap malam, langsung ke stok dan pembukuan di sana.
          </p>
        </div>
      </div>

      {link && (
        <div className="mt-4 space-y-3 text-sm">
          <p role="status">
            <strong className="font-semibold">{sending ? "Sedang mengirim." : "Tersambung."}</strong>{" "}
            {complete
              ? link.lastSentAt
                ? `Semua penjualan sampai kemarin sudah terkirim. Terakhir ${time.format(new Date(link.lastSentAt))}.`
                : "Belum ada penjualan yang perlu dikirim."
              : `Penjualan mulai ${day(link.nextDay)} belum terkirim.`}{" "}
            <span className="text-muted">Kunci berakhiran {link.keyHint}.</span>
          </p>
          {link.lastError && !sending && (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-danger">
              {link.lastError}
            </p>
          )}
          {link.waiting && (
            <p className="rounded-lg bg-warning-soft px-3 py-2 text-warning">
              Saat terakhir dikirim, ada penjualan yang belum bisa dicatat ERP. Buka menu Penjualan kasir di sana untuk
              melengkapinya.
            </p>
          )}
        </div>
      )}

      {(!link || form === "key") && (
        <form onSubmit={connect} className="mt-4 space-y-4" noValidate>
          <div className={link ? "" : "grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]"}>
            <div className="space-y-1.5">
              <label htmlFor="erp-key" className="block text-sm font-medium">
                Kunci sambungan
              </label>
              <input
                id="erp-key"
                type="password"
                autoComplete="off"
                placeholder="rgk_"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                aria-describedby="erp-key-hint"
                className={inputClass}
              />
              <p id="erp-key-hint" className="text-xs text-muted">
                Buat di ERP: menu Penjualan kasir, Buat kunci.
              </p>
            </div>
            {!link && (
              <div className="space-y-1.5">
                <label htmlFor="erp-since" className="block text-sm font-medium">
                  Kirim mulai tanggal
                </label>
                <input
                  id="erp-since"
                  type="date"
                  min={daysBefore(today, MAX_DAYS_BACK)}
                  max={today}
                  value={since || today}
                  onChange={(event) => setSince(event.target.value)}
                  className={inputClass}
                />
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-3">
            {link && (
              <button type="button" className={quietClass} disabled={busy} onClick={() => setForm("none")}>
                Batal
              </button>
            )}
            <button type="submit" className={primaryClass} disabled={busy || !key.trim()}>
              {busy && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {link ? "Simpan kunci" : "Sambungkan"}
            </button>
          </div>
        </form>
      )}

      {link && form === "disconnect" && (
        <div className="mt-4 space-y-3 rounded-xl border border-border p-4 text-sm">
          <p>Penjualan outlet ini berhenti dikirim. Yang sudah ada di ERP tidak berubah.</p>
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className={quietClass} disabled={busy} onClick={() => setForm("none")}>
              Batal
            </button>
            <button
              type="button"
              className={`${buttonClass} bg-danger-soft text-danger`}
              disabled={busy}
              onClick={() => void run("/api/erp/link", { method: "DELETE" })}
            >
              Putuskan sambungan
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      {link && form === "none" && (
        <div className="mt-4 flex flex-wrap justify-end gap-3">
          <button type="button" className={quietClass} disabled={busy} onClick={() => setForm("disconnect")}>
            Putuskan
          </button>
          <button type="button" className={quietClass} disabled={busy} onClick={() => setForm("key")}>
            Ganti kunci
          </button>
          {!complete && (
            <button
              type="button"
              className={primaryClass}
              disabled={busy || sending}
              onClick={() => void run("/api/erp/send", { method: "POST" })}
            >
              {(busy || sending) && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Kirim sekarang
            </button>
          )}
        </div>
      )}
    </section>
  );
}
