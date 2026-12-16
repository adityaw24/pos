"use client";

import {
  ArrowLeft,
  Check,
  Copy,
  Landmark,
  LoaderCircle,
  Plus,
  Power,
  Printer,
  QrCode,
  RefreshCw,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type Me = {
  id: string;
  name: string;
  role: "owner" | "admin" | "cashier" | "kitchen";
};

type DiningTable = {
  id: string;
  name: string;
  qrToken: string;
  active: boolean;
};

// "all" prints every active table; a table id prints only that card.
type PrintTarget = string;

type BankAccount = {
  bankName: string | null;
  bankAccountNumber: string | null;
  bankAccountHolder: string | null;
};

type BankForm = { bankName: string; bankAccountNumber: string; bankAccountHolder: string };

const toBankForm = (bank: BankAccount): BankForm => ({
  bankName: bank.bankName ?? "",
  bankAccountNumber: bank.bankAccountNumber ?? "",
  bankAccountHolder: bank.bankAccountHolder ?? "",
});

const inputClass =
  "w-full rounded-xl border border-border bg-background px-3 py-2.5 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20";

// Numeric-aware so "Meja 2" sorts before "Meja 10".
const sortTables = (rows: DiningTable[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name, "id", { numeric: true }));

function tableErrorMessage(err: unknown, fallback: string) {
  if (err instanceof ApiError && err.status === 409) return "Nama meja sudah dipakai.";
  if (err instanceof ApiError && err.status === 403) return "Akun ini tidak punya akses mengelola meja.";
  if (err instanceof ApiError && err.status === 400) return "Nama meja wajib diisi, maksimal 40 karakter.";
  return fallback;
}

export default function MejaPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [tables, setTables] = useState<DiningTable[]>([]);
  const [origin, setOrigin] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [printTarget, setPrintTarget] = useState<PrintTarget | null>(null);
  const [bank, setBank] = useState<BankAccount | null>(null);
  const [bankForm, setBankForm] = useState<BankForm>({
    bankName: "",
    bankAccountNumber: "",
    bankAccountHolder: "",
  });
  const [bankBusy, setBankBusy] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankSaved, setBankSaved] = useState(false);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/login");
        return true;
      }
      return false;
    },
    [router],
  );

  const loadAll = useCallback(() => {
    api<Me>("/api/me")
      .then(async (meData) => {
        const isManager = meData.role === "owner" || meData.role === "admin";
        const [tableData, bankData] = isManager
          ? await Promise.all([api<DiningTable[]>("/api/tables"), api<BankAccount>("/api/outlet/bank")])
          : [[], null];
        setOrigin(window.location.origin);
        setTables(sortTables(tableData));
        if (bankData) {
          setBank(bankData);
          setBankForm(toBankForm(bankData));
        }
        setMe(meData);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat data meja.");
      });
  }, [handleAuthError]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!printTarget) return;
    const done = () => setPrintTarget(null);
    window.addEventListener("afterprint", done, { once: true });
    window.print();
    return () => window.removeEventListener("afterprint", done);
  }, [printTarget]);

  const qrUrl = (table: DiningTable) => `${origin}/m/${table.qrToken}`;

  function replaceTable(saved: DiningTable) {
    setTables((prev) => sortTables(prev.map((t) => (t.id === saved.id ? saved : t))));
  }

  async function addTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newName.trim();
    if (!name) return;
    setBusy("new");
    setActionError(null);
    try {
      const saved = await api<DiningTable>("/api/tables", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      setTables((prev) => sortTables([...prev, saved]));
      setNewName("");
    } catch (err) {
      if (!handleAuthError(err)) setActionError(tableErrorMessage(err, "Gagal menambah meja."));
    } finally {
      setBusy(null);
    }
  }

  async function updateTable(table: DiningTable, patch: { name?: string; active?: boolean }) {
    setBusy(table.id);
    setActionError(null);
    try {
      const saved = await api<DiningTable>(`/api/tables/${table.id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      replaceTable(saved);
      if (patch.name !== undefined) {
        setEdits((prev) => {
          const next = { ...prev };
          delete next[table.id];
          return next;
        });
      }
    } catch (err) {
      if (!handleAuthError(err)) setActionError(tableErrorMessage(err, "Gagal menyimpan meja."));
    } finally {
      setBusy(null);
    }
  }

  async function regenerateQr(table: DiningTable) {
    const ok = window.confirm(
      `QR lama untuk ${table.name} langsung tidak berlaku dan harus dicetak ulang. Lanjutkan?`,
    );
    if (!ok) return;
    setBusy(table.id);
    setActionError(null);
    try {
      const saved = await api<DiningTable>(`/api/tables/${table.id}/regenerate-qr`, {
        method: "POST",
      });
      replaceTable(saved);
    } catch (err) {
      if (!handleAuthError(err)) setActionError(tableErrorMessage(err, "Gagal membuat QR baru."));
    }
    setBusy(null);
  }

  async function copyLink(table: DiningTable) {
    try {
      await navigator.clipboard.writeText(qrUrl(table));
      setCopiedId(table.id);
      setTimeout(() => setCopiedId((current) => (current === table.id ? null : current)), 2000);
    } catch {
      setActionError("Gagal menyalin link. Izinkan akses clipboard di browser.");
    }
  }

  async function submitBank(payload: BankAccount) {
    setBankBusy(true);
    setBankError(null);
    setBankSaved(false);
    try {
      const saved = await api<BankAccount>("/api/outlet/bank", {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setBank(saved);
      setBankForm(toBankForm(saved));
      setBankSaved(true);
    } catch (err) {
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && err.status === 400) {
        setBankError("Isi semua data: nama bank, nomor rekening 5–20 digit angka, dan nama pemilik.");
      } else if (err instanceof ApiError && err.status === 403) {
        setBankError("Akun ini tidak punya akses mengubah rekening.");
      } else {
        setBankError("Gagal menyimpan rekening. Coba lagi.");
      }
    } finally {
      setBankBusy(false);
    }
  }

  function saveBank(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = bankForm.bankName.trim();
    const number = bankForm.bankAccountNumber.trim();
    const holder = bankForm.bankAccountHolder.trim();
    if (!name || !number || !holder) {
      setBankError("Isi semua data rekening, atau pakai tombol Hapus rekening untuk mematikan transfer manual.");
      return;
    }
    void submitBank({ bankName: name, bankAccountNumber: number, bankAccountHolder: holder });
  }

  function clearBank() {
    const ok = window.confirm("Hapus rekening? Customer tidak bisa memilih transfer manual lagi.");
    if (!ok) return;
    void submitBank({ bankName: null, bankAccountNumber: null, bankAccountHolder: null });
  }

  if (loadError) {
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
        <p className="animate-pulse text-sm text-muted">Memuat meja...</p>
      </main>
    );
  }

  if (me.role !== "owner" && me.role !== "admin") {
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

  const activeCount = tables.filter((t) => t.active).length;

  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-border bg-surface/85 px-4 py-3 backdrop-blur sm:px-6 print:hidden">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            href="/kelola"
            aria-label="Kembali ke kelola produk"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface transition-colors hover:bg-surface-2"
          >
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight">Kelola Meja</h1>
            <p className="text-xs text-muted">
              {activeCount} dari {tables.length} meja aktif
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          <button
            type="button"
            onClick={() => setPrintTarget("all")}
            disabled={activeCount === 0}
            aria-label="Cetak semua QR meja aktif"
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition hover:bg-primary-hover disabled:opacity-40"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Cetak semua</span>
          </button>
        </div>
      </header>

      <main className="flex-1 px-4 py-5 sm:px-6 sm:py-6 print:p-0">
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem] print:block">
        <section
          aria-labelledby="add-table-title"
          className="space-y-3 rounded-2xl border border-border bg-surface p-4 shadow-sm sm:p-5 lg:col-start-1 lg:row-start-1 print:hidden"
        >
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2 id="add-table-title" className="font-semibold">
                Tambah meja
              </h2>
              <p className="text-xs text-muted">
                Customer scan QR untuk membuka menu meja tersebut. Kalau foto QR tersebar, klik &quot;QR baru&quot;
                lalu cetak ulang.
              </p>
            </div>
          </div>
          <form onSubmit={addTable} className="flex gap-2">
            <label htmlFor="new-table" className="sr-only">
              Nama meja baru
            </label>
            <input
              id="new-table"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              maxLength={40}
              placeholder="Nama meja, mis. Meja 1"
              className={inputClass}
            />
            <button
              type="submit"
              disabled={busy !== null || !newName.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-40"
            >
              {busy === "new" ? (
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              Tambah
            </button>
          </form>

          {actionError && (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
              {actionError}
            </p>
          )}
        </section>

        <aside className="order-last lg:sticky lg:top-24 lg:order-none lg:col-start-2 lg:row-span-2 lg:row-start-1 print:hidden">
        <section
          aria-labelledby="bank-title"
          className="space-y-4 rounded-2xl border border-border bg-surface p-4 shadow-sm sm:p-5"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
                <Landmark className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 id="bank-title" className="font-semibold">
                  Transfer manual
                </h2>
                <p className="text-xs text-muted">
                  Customer transfer ke rekening ini lalu upload bukti. Kasir mengecek mutasi sebelum konfirmasi.
                </p>
              </div>
            </div>
            {(() => {
              const enabled = Boolean(bank?.bankName && bank.bankAccountNumber && bank.bankAccountHolder);
              return (
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    enabled ? "bg-primary-soft text-primary" : "bg-surface-2 text-muted"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${enabled ? "bg-primary" : "bg-muted"}`}
                    aria-hidden="true"
                  />
                  {enabled ? "Aktif" : "Nonaktif"}
                </span>
              );
            })()}
          </div>

          <form onSubmit={saveBank} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              <div className="space-y-1.5">
                <label htmlFor="bank-name" className="block text-sm font-medium">
                  Nama bank
                </label>
                <input
                  id="bank-name"
                  value={bankForm.bankName}
                  onChange={(e) => setBankForm((prev) => ({ ...prev, bankName: e.target.value }))}
                  maxLength={40}
                  placeholder="mis. BCA"
                  className={inputClass}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="bank-number" className="block text-sm font-medium">
                  Nomor rekening
                </label>
                <input
                  id="bank-number"
                  inputMode="numeric"
                  value={bankForm.bankAccountNumber}
                  onChange={(e) =>
                    setBankForm((prev) => ({
                      ...prev,
                      bankAccountNumber: e.target.value.replace(/\D/g, "").slice(0, 20),
                    }))
                  }
                  placeholder="Hanya angka"
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="bank-holder" className="block text-sm font-medium">
                Nama pemilik rekening
              </label>
              <input
                id="bank-holder"
                value={bankForm.bankAccountHolder}
                onChange={(e) => setBankForm((prev) => ({ ...prev, bankAccountHolder: e.target.value }))}
                maxLength={80}
                placeholder="Sesuai buku tabungan"
                className={inputClass}
              />
            </div>

            <p className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning">
              Rekening ini tampil ke siapa pun yang membuka link QR meja. Pakai rekening usaha, bukan rekening
              pribadi.
            </p>

            {bankError && (
              <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                {bankError}
              </p>
            )}
            {bankSaved && !bankError && (
              <p role="status" className="text-sm font-medium text-primary">
                Rekening tersimpan.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={bankBusy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-40"
              >
                {bankBusy ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="h-4 w-4" aria-hidden="true" />
                )}
                Simpan rekening
              </button>
              {bank?.bankName && (
                <button
                  type="button"
                  onClick={clearBank}
                  disabled={bankBusy}
                  className="rounded-xl border border-border px-4 py-2.5 text-sm font-medium text-muted transition-colors hover:border-danger/40 hover:bg-danger-soft hover:text-danger disabled:opacity-40"
                >
                  Hapus rekening
                </button>
              )}
            </div>
          </form>
        </section>
        </aside>

        {tables.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-surface p-10 text-center lg:col-start-1 lg:row-start-2 print:hidden">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-2">
              <QrCode className="h-6 w-6 text-muted" aria-hidden="true" />
            </span>
            <p className="text-sm text-muted">Belum ada meja. Tambahkan meja pertama di atas.</p>
          </div>
        ) : (
          <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4 lg:col-start-1 lg:row-start-2 print:grid-cols-2 print:gap-6">
            {tables.map((table) => {
              const hiddenInPrint =
                printTarget === null || printTarget === "all" ? !table.active : printTarget !== table.id;
              const value = edits[table.id] ?? table.name;
              const changed = value.trim() !== "" && value.trim() !== table.name;
              const isBusy = busy === table.id;
              return (
                <li
                  key={table.id}
                  className={`flex flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm print:break-inside-avoid print:border-neutral-400 print:shadow-none ${
                    table.active ? "" : "opacity-60 print:opacity-100"
                  } ${hiddenInPrint ? "print:hidden" : ""}`}
                >
                  <div className="relative flex flex-col items-center gap-3 bg-white px-5 pb-4 pt-5 text-black">
                    <span
                      className={`absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold print:hidden ${
                        table.active ? "bg-emerald-100 text-emerald-700" : "bg-neutral-200 text-neutral-600"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${table.active ? "bg-emerald-600" : "bg-neutral-500"}`}
                        aria-hidden="true"
                      />
                      {table.active ? "Aktif" : "Nonaktif"}
                    </span>
                    {origin && (
                      <QRCodeSVG
                        value={qrUrl(table)}
                        size={176}
                        level="M"
                        marginSize={2}
                        title={`QR ${table.name}`}
                      />
                    )}
                    <p className="text-xl font-bold">{table.name}</p>
                    <p className="text-xs text-neutral-600">Scan untuk lihat menu &amp; pesan</p>
                  </div>

                  <div className="space-y-3 border-t border-border p-3 print:hidden">
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (changed) updateTable(table, { name: value.trim() });
                      }}
                      className="flex items-center gap-2"
                    >
                      <label htmlFor={`table-${table.id}`} className="sr-only">
                        Nama {table.name}
                      </label>
                      <input
                        id={`table-${table.id}`}
                        value={value}
                        onChange={(e) => setEdits((prev) => ({ ...prev, [table.id]: e.target.value }))}
                        maxLength={40}
                        className="min-w-0 flex-1 rounded-lg border border-transparent bg-background px-2 py-1.5 text-sm font-medium outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                      />
                      <button
                        type="submit"
                        disabled={!changed || busy !== null}
                        aria-label={`Simpan nama ${table.name}`}
                        title="Simpan"
                        className="shrink-0 rounded-lg p-1.5 text-primary transition-colors hover:bg-primary-soft disabled:text-muted disabled:opacity-40"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </form>

                    <div className="grid grid-cols-2 gap-2 text-xs font-medium">
                      <button
                        type="button"
                        onClick={() => copyLink(table)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 transition-colors hover:bg-surface-2"
                      >
                        {copiedId === table.id ? (
                          <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {copiedId === table.id ? "Tersalin" : "Salin link"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPrintTarget(table.id)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 transition-colors hover:bg-surface-2"
                      >
                        <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                        Cetak
                      </button>
                      <button
                        type="button"
                        onClick={() => regenerateQr(table)}
                        disabled={busy !== null}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 transition-colors hover:border-warning/50 hover:bg-warning-soft hover:text-warning disabled:opacity-40"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        QR baru
                      </button>
                      <button
                        type="button"
                        onClick={() => updateTable(table, { active: !table.active })}
                        disabled={busy !== null}
                        className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition-colors disabled:opacity-40 ${
                          table.active
                            ? "border-border text-muted hover:border-danger/40 hover:bg-danger-soft hover:text-danger"
                            : "border-primary/40 text-primary hover:bg-primary-soft"
                        }`}
                      >
                        {isBusy ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {table.active ? "Nonaktifkan" : "Aktifkan"}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        </div>
      </main>
    </div>
  );
}
