"use client";

import {
  ArrowLeft,
  Check,
  Dices,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Percent,
  Power,
  Store,
  UserPlus,
  Users,
} from "lucide-react";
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

type StaffRole = "admin" | "cashier" | "kitchen";

type StaffUser = {
  id: string;
  name: string;
  email: string;
  role: Me["role"];
  active: boolean;
};

type StaffForm = { name: string; email: string; role: StaffRole; password: string };

const EMPTY_STAFF: StaffForm = { name: "", email: "", role: "cashier", password: "" };

const ROLE_LABEL: Record<Me["role"], string> = {
  owner: "Owner",
  admin: "Admin",
  cashier: "Kasir",
  kitchen: "Dapur",
};

const STAFF_ROLES: StaffRole[] = ["cashier", "kitchen", "admin"];

const MIN_PASSWORD = 8;

// Readable temporary password (no 0/O/1/l); the owner hands it over and the employee changes it.
function randomPassword(): string {
  const chars = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => chars[byte % chars.length]).join("");
}

function staffErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    if (err.status === 409 && err.message === "Email already used") return "Email sudah dipakai akun lain.";
    if (err.status === 409) return "Akun ini tidak bisa diubah dari sini.";
    if (err.status === 403) return "Hanya owner yang bisa mengelola karyawan.";
    if (err.status === 400) {
      return `Periksa isian: nama wajib, email valid, password minimal ${MIN_PASSWORD} karakter.`;
    }
    if (err.status === 404) return "Akun tidak ditemukan. Muat ulang halaman.";
  }
  return fallback;
}

// Better Auth's change-password replies 400 with a code; the demo account is blocked with 403 by the API.
function passwordErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const code = (err.data as { code?: unknown } | null)?.code;
    if (code === "INVALID_PASSWORD") return "Password lama salah.";
    if (code === "PASSWORD_TOO_SHORT") return `Password baru minimal ${MIN_PASSWORD} karakter.`;
    if (code === "PASSWORD_TOO_LONG") return "Password baru terlalu panjang.";
    if (err.status === 403) return "Akun demo tidak bisa mengganti password.";
    if (err.status === 429) return "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.";
  }
  return "Gagal mengganti password. Coba lagi.";
}

const sortStaff = (rows: StaffUser[]) =>
  [...rows].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "id"));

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
  const [staff, setStaff] = useState<StaffUser[] | null>(null);
  const [staffForm, setStaffForm] = useState<StaffForm>(EMPTY_STAFF);
  const [creating, setCreating] = useState(false);
  const [staffError, setStaffError] = useState<string | null>(null);
  const [staffNotice, setStaffNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resetId, setResetId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordChanged, setPasswordChanged] = useState(false);

  useEffect(() => {
    let ignore = false;
    api<Me>("/api/me")
      .then(async (user) => {
        if (ignore) return;
        setMe(user);
        if (user.role !== "owner" && user.role !== "admin") return;
        const [settings, rows] = await Promise.all([
          api<OutletSettings>("/api/outlet/settings"),
          api<StaffUser[]>("/api/users"),
        ]);
        if (ignore) return;
        setForm(toForm(settings));
        setStaff(sortStaff(rows));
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

  async function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (changingPassword) return;
    setPasswordChanged(false);
    if (!currentPassword) {
      setPasswordError("Isi password lama.");
      return;
    }
    if (newPassword.length < MIN_PASSWORD) {
      setPasswordError(`Password baru minimal ${MIN_PASSWORD} karakter.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("Konfirmasi password baru tidak sama.");
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError("Password baru harus berbeda dari password lama.");
      return;
    }
    setChangingPassword(true);
    setPasswordError(null);
    try {
      // Other devices are signed out; this browser gets a fresh session cookie.
      await api("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword, revokeOtherSessions: true }),
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordChanged(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        router.replace("/login");
        return;
      }
      setPasswordError(passwordErrorMessage(err));
    } finally {
      setChangingPassword(false);
    }
  }

  function handleStaffFailure(err: unknown, fallback: string) {
    if (err instanceof ApiError && err.status === 401) {
      router.replace("/login");
      return;
    }
    setStaffError(staffErrorMessage(err, fallback));
  }

  function replaceStaff(row: StaffUser) {
    setStaff((prev) => (prev ? sortStaff(prev.map((user) => (user.id === row.id ? row : user))) : prev));
  }

  async function createStaff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    if (!staffForm.name.trim() || !staffForm.email.trim()) {
      setStaffError("Nama dan email wajib diisi.");
      return;
    }
    if (staffForm.password.length < MIN_PASSWORD) {
      setStaffError(`Password minimal ${MIN_PASSWORD} karakter.`);
      return;
    }
    setCreating(true);
    setStaffError(null);
    setStaffNotice(null);
    try {
      const row = await api<StaffUser>("/api/users", {
        method: "POST",
        body: JSON.stringify({ ...staffForm, name: staffForm.name.trim(), email: staffForm.email.trim() }),
      });
      setStaff((prev) => sortStaff([...(prev ?? []), row]));
      setStaffForm(EMPTY_STAFF);
      setStaffNotice(`Akun ${row.email} dibuat. Berikan password awalnya secara pribadi.`);
    } catch (err) {
      handleStaffFailure(err, "Gagal membuat akun. Coba lagi.");
    } finally {
      setCreating(false);
    }
  }

  async function updateStaff(user: StaffUser, patch: { role?: StaffRole; active?: boolean }) {
    if (busyId) return;
    if (patch.active === false && !window.confirm(`Nonaktifkan ${user.name}? Akun ini langsung keluar dari semua perangkat.`)) {
      return;
    }
    setBusyId(user.id);
    setStaffError(null);
    setStaffNotice(null);
    try {
      replaceStaff(await api<StaffUser>(`/api/users/${user.id}`, { method: "PATCH", body: JSON.stringify(patch) }));
    } catch (err) {
      handleStaffFailure(err, "Gagal menyimpan perubahan. Coba lagi.");
    } finally {
      setBusyId(null);
    }
  }

  function openReset(user: StaffUser) {
    setResetId(user.id);
    setResetPassword(randomPassword());
    setStaffError(null);
    setStaffNotice(null);
  }

  async function submitReset(user: StaffUser) {
    if (busyId) return;
    if (resetPassword.length < MIN_PASSWORD) {
      setStaffError(`Password minimal ${MIN_PASSWORD} karakter.`);
      return;
    }
    setBusyId(user.id);
    setStaffError(null);
    try {
      await api(`/api/users/${user.id}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password: resetPassword }),
      });
      setResetId(null);
      setResetPassword("");
      setStaffNotice(`Password ${user.name} diganti dan semua sesinya dikeluarkan. Minta dia segera menggantinya.`);
    } catch (err) {
      handleStaffFailure(err, "Gagal reset password. Coba lagi.");
    } finally {
      setBusyId(null);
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

        {me && (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <LockKeyhole className="h-4 w-4 text-primary" aria-hidden="true" />
              Ganti password
            </h2>
            <p className="mt-1 text-xs text-muted">
              Setelah diganti, perangkat lain yang memakai akun ini otomatis keluar.
            </p>
            <form onSubmit={changePassword} className="mt-4 space-y-3" noValidate>
              {(
                [
                  { id: "current-password", label: "Password lama", value: currentPassword, set: setCurrentPassword, auto: "current-password" },
                  { id: "new-password", label: `Password baru (min. ${MIN_PASSWORD} karakter)`, value: newPassword, set: setNewPassword, auto: "new-password" },
                  { id: "confirm-password", label: "Ulangi password baru", value: confirmPassword, set: setConfirmPassword, auto: "new-password" },
                ] as const
              ).map((field) => (
                <div key={field.id} className="space-y-1">
                  <label htmlFor={field.id} className="block text-xs font-medium">
                    {field.label}
                  </label>
                  <input
                    id={field.id}
                    type={showPasswords ? "text" : "password"}
                    autoComplete={field.auto}
                    value={field.value}
                    onChange={(event) => {
                      field.set(event.target.value);
                      setPasswordError(null);
                      setPasswordChanged(false);
                    }}
                    className={inputClass}
                  />
                </div>
              ))}
              {passwordError && (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {passwordError}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setShowPasswords((value) => !value)}
                  aria-pressed={showPasswords}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-foreground"
                >
                  {showPasswords ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                  {showPasswords ? "Sembunyikan" : "Tampilkan"} password
                </button>
                <div className="flex items-center gap-3">
                  {passwordChanged && (
                    <span className="inline-flex items-center gap-1.5 text-sm text-primary" role="status">
                      <Check className="h-4 w-4" aria-hidden="true" />
                      Password diganti
                    </span>
                  )}
                  <button
                    type="submit"
                    disabled={changingPassword}
                    className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-50"
                  >
                    {changingPassword && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    Ganti password
                  </button>
                </div>
              </div>
            </form>
          </section>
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

        {me && (me.role === "owner" || me.role === "admin") && (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Users className="h-4 w-4 text-primary" aria-hidden="true" />
              Karyawan
            </h2>
            <p className="mt-1 text-xs text-muted">
              Kasir bisa transaksi dan antrean, dapur hanya layar dapur, admin bisa kelola produk dan meja.
              {!isOwner && " Hanya owner yang bisa menambah atau mengubah akun."}
            </p>

            {staffError && (
              <p role="alert" className="mt-3 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                {staffError}
              </p>
            )}
            {staffNotice && (
              <p role="status" className="mt-3 rounded-lg bg-primary-soft px-3 py-2 text-sm text-primary">
                {staffNotice}
              </p>
            )}

            {!staff ? (
              <div className="mt-4 h-32 animate-pulse rounded-xl bg-surface-2" />
            ) : (
              <ul className="mt-4 divide-y divide-border">
                {staff.map((user) => {
                  const editable = isOwner && user.role !== "owner" && user.id !== me.id;
                  const busy = busyId === user.id;
                  return (
                    <li key={user.id} className={`space-y-2 py-3 ${user.active ? "" : "opacity-60"}`}>
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {user.name}
                            {user.id === me.id && <span className="text-muted"> (kamu)</span>}
                          </p>
                          <p className="truncate text-xs text-muted">{user.email}</p>
                        </div>
                        {editable ? (
                          <>
                            <label htmlFor={`role-${user.id}`} className="sr-only">
                              Role {user.name}
                            </label>
                            <select
                              id={`role-${user.id}`}
                              value={user.role}
                              disabled={busy}
                              onChange={(event) => updateStaff(user, { role: event.target.value as StaffRole })}
                              className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
                            >
                              {STAFF_ROLES.map((role) => (
                                <option key={role} value={role}>
                                  {ROLE_LABEL[role]}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => (resetId === user.id ? setResetId(null) : openReset(user))}
                              aria-label={`Reset password ${user.name}`}
                              title="Reset password"
                              className="rounded-lg border border-border p-1.5 transition-colors hover:bg-surface-2 disabled:opacity-50"
                            >
                              <KeyRound className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => updateStaff(user, { active: !user.active })}
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                                user.active
                                  ? "border-border hover:bg-danger-soft hover:text-danger"
                                  : "border-primary/40 text-primary hover:bg-primary-soft"
                              }`}
                            >
                              {busy ? (
                                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Power className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              {user.active ? "Nonaktifkan" : "Aktifkan"}
                            </button>
                          </>
                        ) : (
                          <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-xs font-semibold">
                            {ROLE_LABEL[user.role]}
                            {!user.active && " · nonaktif"}
                          </span>
                        )}
                      </div>
                      {resetId === user.id && (
                        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-background p-3">
                          <label htmlFor={`reset-${user.id}`} className="text-xs font-medium">
                            Password sementara
                          </label>
                          <input
                            id={`reset-${user.id}`}
                            value={resetPassword}
                            onChange={(event) => setResetPassword(event.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                            className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-2 py-1.5 font-mono text-sm outline-none focus:border-primary"
                          />
                          <button
                            type="button"
                            onClick={() => setResetPassword(randomPassword())}
                            aria-label="Buat password acak"
                            title="Acak"
                            className="rounded-lg border border-border p-1.5 hover:bg-surface-2"
                          >
                            <Dices className="h-4 w-4" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => submitReset(user)}
                            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-50"
                          >
                            Simpan password
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {isOwner && (
              <form onSubmit={createStaff} className="mt-4 space-y-3 rounded-xl bg-background p-4" noValidate>
                <p className="flex items-center gap-2 text-sm font-medium">
                  <UserPlus className="h-4 w-4 text-primary" aria-hidden="true" />
                  Tambah karyawan
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="staff-name" className="block text-xs font-medium">
                      Nama
                    </label>
                    <input
                      id="staff-name"
                      value={staffForm.name}
                      maxLength={80}
                      onChange={(event) => setStaffForm((prev) => ({ ...prev, name: event.target.value }))}
                      className={inputClass}
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="staff-email" className="block text-xs font-medium">
                      Email (untuk login & lupa password)
                    </label>
                    <input
                      id="staff-email"
                      type="email"
                      autoComplete="off"
                      value={staffForm.email}
                      onChange={(event) => setStaffForm((prev) => ({ ...prev, email: event.target.value }))}
                      className={inputClass}
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="staff-role" className="block text-xs font-medium">
                      Role
                    </label>
                    <select
                      id="staff-role"
                      value={staffForm.role}
                      onChange={(event) => setStaffForm((prev) => ({ ...prev, role: event.target.value as StaffRole }))}
                      className={inputClass}
                    >
                      {STAFF_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABEL[role]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="staff-password" className="block text-xs font-medium">
                      Password awal (min. {MIN_PASSWORD} karakter)
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="staff-password"
                        autoComplete="new-password"
                        spellCheck={false}
                        value={staffForm.password}
                        onChange={(event) => setStaffForm((prev) => ({ ...prev, password: event.target.value }))}
                        className={`${inputClass} font-mono`}
                      />
                      <button
                        type="button"
                        onClick={() => setStaffForm((prev) => ({ ...prev, password: randomPassword() }))}
                        aria-label="Buat password acak"
                        title="Acak"
                        className="shrink-0 rounded-xl border border-border px-3 hover:bg-surface-2"
                      >
                        <Dices className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={creating}
                    className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-50"
                  >
                    {creating ? (
                      <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <UserPlus className="h-4 w-4" aria-hidden="true" />
                    )}
                    Tambah
                  </button>
                </div>
              </form>
            )}
          </section>
        )}

        {me && me.role !== "owner" && me.role !== "admin" && (
          <p className="rounded-2xl border border-border bg-surface p-5 text-sm text-muted shadow-sm">
            Pajak, service, dan akun karyawan diatur oleh owner. Kalau lupa password, minta owner mengatur ulang.
          </p>
        )}
      </main>
    </div>
  );
}
