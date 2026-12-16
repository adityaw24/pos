"use client";

import {
  ArrowLeft,
  ChartColumn,
  Check,
  ChefHat,
  CircleCheck,
  ImagePlus,
  LoaderCircle,
  Package,
  Pencil,
  Plus,
  Power,
  QrCode,
  Tags,
  TriangleExclamationPoint,
  X,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Select } from "@/components/select";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type Me = {
  id: string;
  name: string;
  role: "owner" | "admin" | "cashier" | "kitchen";
};

type Category = { id: string; name: string; needsKitchen: boolean };

type Product = {
  id: string;
  name: string;
  categoryId: string | null;
  sku: string | null;
  barcode: string | null;
  price: number;
  trackStock: boolean;
  stock: number;
  active: boolean;
  imageUrl: string | null;
};

type Draft = {
  name: string;
  categoryId: string;
  price: string;
  sku: string;
  barcode: string;
  trackStock: boolean;
  stock: string;
};

type FieldErrors = Partial<Record<keyof Draft, string>>;

const emptyDraft: Draft = {
  name: "",
  categoryId: "",
  price: "",
  sku: "",
  barcode: "",
  trackStock: true,
  stock: "0",
};

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

// Mirrors the API limits; the server re-checks size and the real file bytes.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const LOW_STOCK = 5;

function imageUploadErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 413) return "Gambar melebihi 5 MB.";
  if (err instanceof ApiError && err.status === 415) return "Format gambar harus JPEG, PNG, atau WebP.";
  return "Gagal mengunggah gambar.";
}

const inputClass =
  "w-full rounded-xl border border-border bg-background px-3 py-2.5 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 aria-[invalid=true]:border-danger";

const labelClass = "block text-sm font-medium";
const fieldErrorClass = "text-xs font-medium text-danger";

function toDraft(product: Product): Draft {
  return {
    name: product.name,
    categoryId: product.categoryId ?? "",
    price: String(product.price),
    sku: product.sku ?? "",
    barcode: product.barcode ?? "",
    trackStock: product.trackStock,
    stock: String(product.stock),
  };
}

function validate(draft: Draft): FieldErrors {
  const errors: FieldErrors = {};
  if (!draft.name.trim()) errors.name = "Nama wajib diisi.";
  if (draft.price === "") errors.price = "Harga wajib diisi.";
  if (draft.trackStock && draft.stock === "") errors.stock = "Stok wajib diisi.";
  return errors;
}

function serverFieldErrors(err: unknown): FieldErrors {
  if (!(err instanceof ApiError) || typeof err.data !== "object" || err.data === null) return {};
  const fields = (err.data as { fields?: Record<string, string[] | undefined> }).fields;
  if (!fields) return {};
  const errors: FieldErrors = {};
  for (const key of Object.keys(emptyDraft) as (keyof Draft)[]) {
    const message = fields[key]?.[0];
    if (message) errors[key] = message;
  }
  return errors;
}

export default function KelolaPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [activeCategory, setActiveCategory] = useState("all");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [categoryDialog, setCategoryDialog] = useState(false);
  const [categoryEdits, setCategoryEdits] = useState<Record<string, string>>({});
  const [newCategory, setNewCategory] = useState("");
  const [categorySaving, setCategorySaving] = useState<string | null>(null);
  const [categoryError, setCategoryError] = useState<string | null>(null);

  useEffect(() => {
    if (!imagePreview) return;
    return () => URL.revokeObjectURL(imagePreview);
  }, [imagePreview]);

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
    Promise.all([
      api<Me>("/api/me"),
      api<Category[]>("/api/categories"),
      api<Product[]>("/api/products?includeInactive=1"),
    ])
      .then(([meData, categoryData, productData]) => {
        setMe(meData);
        setCategories(categoryData);
        setProducts(productData);
      })
      .catch((err: unknown) => {
        if (!handleAuthError(err)) setLoadError("Gagal memuat data produk.");
      });
  }, [handleAuthError]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const categoryName = (id: string | null) =>
    categories.find((category) => category.id === id)?.name ?? "—";

  const visibleProducts =
    activeCategory === "all" ? products : products.filter((p) => p.categoryId === activeCategory);

  const activeCount = products.filter((p) => p.active).length;
  const lowStockCount = products.filter(
    (p) => p.active && p.trackStock && p.stock <= LOW_STOCK,
  ).length;

  function upsertProduct(product: Product) {
    setProducts((prev) => {
      const exists = prev.some((p) => p.id === product.id);
      const next = exists ? prev.map((p) => (p.id === product.id ? product : p)) : [...prev, product];
      return next.sort((a, b) => a.name.localeCompare(b.name, "id"));
    });
  }

  function resetImageState() {
    setImageFile(null);
    setImagePreview(null);
    setRemoveImage(false);
    setImageError(null);
    setFileInputKey((key) => key + 1);
  }

  function openForm(target: Product | "new") {
    setEditing(target);
    setDraft(target === "new" ? emptyDraft : toDraft(target));
    setFieldErrors({});
    setFormError(null);
    resetImageState();
  }

  function handleImageChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setImageError(null);
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      setImageError("Format gambar harus JPEG, PNG, atau WebP.");
      event.target.value = "";
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setImageError(`Ukuran maksimal 5 MB (file ini ${(file.size / 1024 / 1024).toFixed(1)} MB).`);
      event.target.value = "";
      return;
    }
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
    setRemoveImage(false);
  }

  function handleRemoveImage() {
    setImageFile(null);
    setImagePreview(null);
    setRemoveImage(true);
    setImageError(null);
    setFileInputKey((key) => key + 1);
  }

  function closeForm() {
    if (saving) return;
    setEditing(null);
  }

  function updateDraft<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;

    const errors = validate(draft);
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) return;

    const payload = {
      name: draft.name.trim(),
      categoryId: draft.categoryId || null,
      price: Number(draft.price),
      sku: draft.sku.trim() || null,
      barcode: draft.barcode.trim() || null,
      trackStock: draft.trackStock,
      ...(draft.trackStock ? { stock: Number(draft.stock) } : {}),
    };

    setSaving(true);
    let saved: Product;
    try {
      saved =
        editing === "new"
          ? await api<Product>("/api/products", { method: "POST", body: JSON.stringify(payload) })
          : await api<Product>(`/api/products/${editing.id}`, {
              method: "PATCH",
              body: JSON.stringify(payload),
            });
    } catch (err) {
      setSaving(false);
      if (handleAuthError(err)) return;
      if (err instanceof ApiError && err.status === 409) {
        setFieldErrors({ sku: "SKU atau barcode sudah dipakai produk lain." });
      } else if (err instanceof ApiError && err.status === 403) {
        setFormError("Akun ini tidak punya akses mengubah produk.");
      } else {
        setFieldErrors(serverFieldErrors(err));
        setFormError("Gagal menyimpan produk. Periksa isian lalu coba lagi.");
      }
      return;
    }

    try {
      let result = saved;
      if (imageFile) {
        const form = new FormData();
        form.append("file", imageFile);
        result = await api<Product>(`/api/products/${saved.id}/image`, { method: "POST", body: form });
      } else if (removeImage && saved.imageUrl) {
        result = await api<Product>(`/api/products/${saved.id}/image`, { method: "DELETE" });
      }
      upsertProduct(result);
      setEditing(null);
    } catch (err) {
      if (handleAuthError(err)) return;
      // Product data is saved; keep the dialog open on the saved product so the image can be retried.
      upsertProduct(saved);
      setEditing(saved);
      setImageError(imageUploadErrorMessage(err));
      setFormError("Data produk tersimpan, tapi gambar belum. Coba simpan lagi.");
    } finally {
      setSaving(false);
    }
  }

  function openCategoryDialog() {
    setCategoryEdits({});
    setNewCategory("");
    setCategoryError(null);
    setCategoryDialog(true);
  }

  function closeCategoryDialog() {
    if (categorySaving) return;
    setCategoryDialog(false);
  }

  async function saveCategory(target: Category | "new") {
    const name = (target === "new" ? newCategory : (categoryEdits[target.id] ?? target.name)).trim();
    if (!name) {
      setCategoryError("Nama kategori wajib diisi.");
      return;
    }
    const key = target === "new" ? "new" : target.id;
    setCategorySaving(key);
    setCategoryError(null);
    try {
      const saved =
        target === "new"
          ? await api<Category>("/api/categories", { method: "POST", body: JSON.stringify({ name }) })
          : await api<Category>(`/api/categories/${target.id}`, {
              method: "PATCH",
              body: JSON.stringify({ name }),
            });
      setCategories((prev) => {
        const exists = prev.some((c) => c.id === saved.id);
        const next = exists ? prev.map((c) => (c.id === saved.id ? saved : c)) : [...prev, saved];
        return next.sort((a, b) => a.name.localeCompare(b.name, "id"));
      });
      if (target === "new") {
        setNewCategory("");
      } else {
        setCategoryEdits((prev) => {
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
      }
    } catch (err) {
      if (handleAuthError(err)) return;
      setCategoryError(
        err instanceof ApiError && err.status === 403
          ? "Akun ini tidak punya akses mengubah kategori."
          : "Gagal menyimpan kategori. Coba lagi.",
      );
    } finally {
      setCategorySaving(null);
    }
  }

  async function toggleKitchen(category: Category) {
    setCategorySaving(category.id);
    setCategoryError(null);
    try {
      const saved = await api<Category>(`/api/categories/${category.id}`, {
        method: "PATCH",
        body: JSON.stringify({ needsKitchen: !category.needsKitchen }),
      });
      setCategories((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
    } catch (err) {
      if (handleAuthError(err)) return;
      setCategoryError(
        err instanceof ApiError && err.status === 403
          ? "Akun ini tidak punya akses mengubah kategori."
          : "Gagal menyimpan kategori. Coba lagi.",
      );
    } finally {
      setCategorySaving(null);
    }
  }

  async function toggleActive(product: Product) {
    setTogglingId(product.id);
    try {
      const saved = await api<Product>(`/api/products/${product.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !product.active }),
      });
      setProducts((prev) => prev.map((p) => (p.id === saved.id ? saved : p)));
    } catch (err) {
      if (!handleAuthError(err)) setLoadError("Gagal mengubah status produk.");
    } finally {
      setTogglingId(null);
    }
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
        <p className="animate-pulse text-sm text-muted">Memuat produk...</p>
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

  const stats = [
    { label: "Total produk", value: products.length, Icon: Package, tone: "bg-surface-2 text-foreground" },
    { label: "Aktif", value: activeCount, Icon: CircleCheck, tone: "bg-primary-soft text-primary" },
    {
      label: `Stok ≤ ${LOW_STOCK}`,
      value: lowStockCount,
      Icon: TriangleExclamationPoint,
      tone: "bg-warning-soft text-warning",
    },
  ];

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
            <h1 className="truncate text-base font-semibold leading-tight">Kelola Produk</h1>
            <p className="text-xs text-muted">Katalog, harga, stok, dan gambar</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ThemeToggle />
          <Link
            href="/laporan"
            aria-label="Laporan penjualan"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
          >
            <ChartColumn className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Laporan</span>
          </Link>
          <Link
            href="/meja"
            aria-label="Kelola meja"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
          >
            <QrCode className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Meja</span>
          </Link>
          <button
            type="button"
            onClick={openCategoryDialog}
            aria-label="Kelola kategori"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
          >
            <Tags className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Kategori</span>
          </button>
          <button
            type="button"
            onClick={() => openForm("new")}
            aria-label="Tambah produk"
            className="inline-flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition hover:bg-primary-hover"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Tambah produk</span>
          </button>
        </div>
      </header>

      <main className="flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        <dl className="grid grid-cols-3 gap-3 sm:gap-4">
          {stats.map(({ label, value, Icon, tone }) => (
            <div
              key={label}
              className="flex items-center gap-3 rounded-2xl border border-border bg-surface p-3 shadow-sm sm:p-4"
            >
              <span
                className={`hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl sm:flex ${tone}`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <dt className="truncate text-xs text-muted">{label}</dt>
                <dd className="text-xl font-bold tabular-nums sm:text-2xl">{value}</dd>
              </div>
            </div>
          ))}
        </dl>

        <nav
          className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6"
          aria-label="Kategori"
        >
          {[{ id: "all", name: "Semua" }, ...categories].map((category) => {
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

        {visibleProducts.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-surface p-10 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-2">
              <Package className="h-6 w-6 text-muted" aria-hidden="true" />
            </span>
            <p className="text-sm text-muted">Belum ada produk di kategori ini.</p>
            <button
              type="button"
              onClick={() => openForm("new")}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Tambah produk
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-border bg-surface shadow-sm">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="border-b border-border bg-surface-2 text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-3 font-semibold">Produk</th>
                  <th className="px-4 py-3 font-semibold">Kategori</th>
                  <th className="px-4 py-3 text-right font-semibold">Harga</th>
                  <th className="px-4 py-3 text-right font-semibold">Stok</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3">
                    <span className="sr-only">Aksi</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visibleProducts.map((product) => {
                  const stockTone = !product.trackStock
                    ? "text-muted"
                    : product.stock === 0
                      ? "font-semibold text-danger"
                      : product.stock <= LOW_STOCK
                        ? "font-semibold text-warning"
                        : "";
                  return (
                    <tr
                      key={product.id}
                      className={`transition-colors hover:bg-surface-2/60 ${product.active ? "" : "opacity-55"}`}
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-primary-soft to-surface-2 text-sm font-bold text-primary">
                            {product.imageUrl ? (
                              <Image
                                src={product.imageUrl}
                                alt=""
                                width={44}
                                height={44}
                                unoptimized
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <span aria-hidden="true">{product.name.charAt(0).toUpperCase()}</span>
                            )}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium">{product.name}</p>
                            {product.sku && (
                              <p className="font-mono text-xs text-muted">{product.sku}</p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-muted">{categoryName(product.categoryId)}</td>
                      <td className="px-4 py-3 text-right font-medium tabular-nums">
                        {rupiah.format(product.price)}
                      </td>
                      <td className={`px-4 py-3 text-right tabular-nums ${stockTone}`}>
                        {product.trackStock ? product.stock : "∞"}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            product.active ? "bg-primary-soft text-primary" : "bg-surface-2 text-muted"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${product.active ? "bg-primary" : "bg-muted"}`}
                            aria-hidden="true"
                          />
                          {product.active ? "Aktif" : "Nonaktif"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openForm(product)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium transition-colors hover:border-primary/50 hover:bg-surface-2"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            Ubah
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleActive(product)}
                            disabled={togglingId === product.id}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-40 ${
                              product.active
                                ? "border-border text-muted hover:border-danger/40 hover:bg-danger-soft hover:text-danger"
                                : "border-primary/40 text-primary hover:bg-primary-soft"
                            }`}
                          >
                            {togglingId === product.id ? (
                              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Power className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {product.active ? "Nonaktifkan" : "Aktifkan"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {categoryDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="category-dialog-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") closeCategoryDialog();
          }}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <div className="flex max-h-full w-full max-w-md flex-col overflow-hidden rounded-3xl border border-border bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 id="category-dialog-title" className="text-lg font-semibold">
                Kategori
              </h2>
              <button
                type="button"
                onClick={closeCategoryDialog}
                disabled={categorySaving !== null}
                aria-label="Tutup"
                autoFocus
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:opacity-40"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto px-6 py-5">
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  saveCategory("new");
                }}
                className="flex gap-2"
              >
                <label htmlFor="new-category" className="sr-only">
                  Nama kategori baru
                </label>
                <input
                  id="new-category"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  maxLength={80}
                  placeholder="Kategori baru, mis. Makanan"
                  className={inputClass}
                />
                <button
                  type="submit"
                  disabled={categorySaving !== null || !newCategory.trim()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover disabled:opacity-40"
                >
                  {categorySaving === "new" ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  )}
                  Tambah
                </button>
              </form>

              {categoryError && (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {categoryError}
                </p>
              )}

              {categories.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">Belum ada kategori.</p>
              ) : (
                <ul className="space-y-2">
                  {categories.map((category) => {
                    const value = categoryEdits[category.id] ?? category.name;
                    const changed = value.trim() !== category.name && value.trim() !== "";
                    const count = products.filter((p) => p.categoryId === category.id).length;
                    return (
                      <li key={category.id} className="space-y-1.5 rounded-xl border border-border bg-background p-2">
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            if (changed) saveCategory(category);
                          }}
                          className="flex items-center gap-2"
                        >
                          <label htmlFor={`category-${category.id}`} className="sr-only">
                            Nama kategori {category.name}
                          </label>
                          <input
                            id={`category-${category.id}`}
                            value={value}
                            onChange={(e) =>
                              setCategoryEdits((prev) => ({ ...prev, [category.id]: e.target.value }))
                            }
                            maxLength={80}
                            className="min-w-0 flex-1 rounded-lg bg-transparent px-2 py-1.5 text-sm font-medium outline-none focus:bg-surface focus:ring-2 focus:ring-primary/20"
                          />
                          <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted tabular-nums">
                            {count} produk
                          </span>
                          <button
                            type="submit"
                            disabled={!changed || categorySaving !== null}
                            aria-label={`Simpan nama kategori ${category.name}`}
                            title="Simpan"
                            className="shrink-0 rounded-lg p-1.5 text-primary transition-colors hover:bg-primary-soft disabled:text-muted disabled:opacity-40"
                          >
                            {categorySaving === category.id ? (
                              <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                            ) : (
                              <Check className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        </form>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={category.needsKitchen}
                          onClick={() => toggleKitchen(category)}
                          disabled={categorySaving !== null}
                          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-2 disabled:opacity-50"
                        >
                          <ChefHat
                            className={`h-4 w-4 shrink-0 ${category.needsKitchen ? "text-primary" : "text-muted"}`}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="font-medium">Masuk dapur</span>
                            <span className="block text-muted">
                              {category.needsKitchen
                                ? "Order dimasak dulu di dapur."
                                : "Langsung diserahkan, tidak masuk antrean masak."}
                            </span>
                          </span>
                          <span
                            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                              category.needsKitchen ? "bg-primary" : "bg-border"
                            }`}
                            aria-hidden="true"
                          >
                            <span
                              className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${
                                category.needsKitchen ? "translate-x-4.5" : "translate-x-0.5"
                              }`}
                            />
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="text-xs text-muted">
                Ubah nama lalu tekan Enter atau ikon centang. Perubahan langsung tampil di layar kasir.
              </p>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-form-title"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.defaultPrevented) closeForm();
          }}
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex max-h-full w-full max-w-lg flex-col overflow-hidden rounded-3xl border border-border bg-surface shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 id="product-form-title" className="truncate text-lg font-semibold">
                {editing === "new" ? "Tambah produk" : `Ubah ${editing.name}`}
              </h2>
              <button
                type="button"
                onClick={closeForm}
                disabled={saving}
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:opacity-40"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto px-6 py-5">
              {(() => {
                const shownImage =
                  imagePreview ?? (removeImage || editing === "new" ? null : editing.imageUrl);
                return (
                  <div className="space-y-2">
                    <label htmlFor="image" className={labelClass}>
                      Gambar
                    </label>
                    <div className="flex items-center gap-4 rounded-2xl border border-dashed border-border bg-background p-3">
                      <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-2">
                        {shownImage ? (
                          <Image
                            src={shownImage}
                            alt="Pratinjau gambar produk"
                            width={80}
                            height={80}
                            unoptimized
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <ImagePlus className="h-7 w-7 text-muted" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0 space-y-1.5">
                        <input
                          key={fileInputKey}
                          id="image"
                          type="file"
                          accept={ALLOWED_IMAGE_TYPES.join(",")}
                          onChange={handleImageChange}
                          className="block w-full text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-lg file:border-0 file:bg-primary-soft file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-primary"
                        />
                        <p className="text-xs text-muted">JPEG, PNG, atau WebP. Maksimal 5 MB.</p>
                        {shownImage && (
                          <button
                            type="button"
                            onClick={handleRemoveImage}
                            className="text-xs font-medium text-danger hover:underline"
                          >
                            Hapus gambar
                          </button>
                        )}
                      </div>
                    </div>
                    {imageError && <p className={fieldErrorClass}>{imageError}</p>}
                  </div>
                );
              })()}

              <div className="space-y-1.5">
                <label htmlFor="name" className={labelClass}>
                  Nama
                </label>
                <input
                  id="name"
                  value={draft.name}
                  onChange={(e) => updateDraft("name", e.target.value)}
                  maxLength={120}
                  autoFocus
                  aria-invalid={Boolean(fieldErrors.name)}
                  className={inputClass}
                />
                {fieldErrors.name && <p className={fieldErrorClass}>{fieldErrors.name}</p>}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="category" className={labelClass}>
                    Kategori
                  </label>
                  <Select
                    id="category"
                    value={draft.categoryId}
                    onValueChange={(value) => updateDraft("categoryId", value)}
                    options={[
                      { value: "", label: "Tanpa kategori" },
                      ...categories.map((category) => ({ value: category.id, label: category.name })),
                    ]}
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="price" className={labelClass}>
                    Harga (Rp)
                  </label>
                  <input
                    id="price"
                    inputMode="numeric"
                    value={draft.price}
                    onChange={(e) => updateDraft("price", e.target.value.replace(/\D/g, "").slice(0, 9))}
                    aria-invalid={Boolean(fieldErrors.price)}
                    className={`${inputClass} tabular-nums`}
                  />
                  {fieldErrors.price && <p className={fieldErrorClass}>{fieldErrors.price}</p>}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="sku" className={labelClass}>
                    SKU
                  </label>
                  <input
                    id="sku"
                    value={draft.sku}
                    onChange={(e) => updateDraft("sku", e.target.value)}
                    maxLength={64}
                    aria-invalid={Boolean(fieldErrors.sku)}
                    className={`${inputClass} font-mono`}
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="barcode" className={labelClass}>
                    Barcode
                  </label>
                  <input
                    id="barcode"
                    value={draft.barcode}
                    onChange={(e) => updateDraft("barcode", e.target.value)}
                    maxLength={64}
                    aria-invalid={Boolean(fieldErrors.barcode)}
                    className={`${inputClass} font-mono`}
                  />
                </div>
              </div>
              {(fieldErrors.sku || fieldErrors.barcode) && (
                <p className={fieldErrorClass}>{fieldErrors.sku ?? fieldErrors.barcode}</p>
              )}

              <div className="space-y-3 rounded-2xl bg-background p-4">
                <label className="flex items-center justify-between gap-3 text-sm font-medium">
                  Lacak stok
                  <input
                    type="checkbox"
                    checked={draft.trackStock}
                    onChange={(e) => updateDraft("trackStock", e.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                </label>

                {draft.trackStock && (
                  <div className="space-y-1.5">
                    <label htmlFor="stock" className={labelClass}>
                      Stok
                    </label>
                    <input
                      id="stock"
                      inputMode="numeric"
                      value={draft.stock}
                      onChange={(e) => updateDraft("stock", e.target.value.replace(/\D/g, "").slice(0, 7))}
                      aria-invalid={Boolean(fieldErrors.stock)}
                      className={`${inputClass} tabular-nums`}
                    />
                    {fieldErrors.stock && <p className={fieldErrorClass}>{fieldErrors.stock}</p>}
                  </div>
                )}
              </div>

              {formError && (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {formError}
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t border-border bg-surface-2/50 px-6 py-4">
              <button
                type="button"
                onClick={closeForm}
                disabled={saving}
                className="rounded-xl border border-border bg-surface px-4 py-2 text-sm font-medium transition-colors hover:bg-surface-2 disabled:opacity-40"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition hover:bg-primary-hover disabled:opacity-60"
              >
                {saving && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {saving ? "Menyimpan..." : "Simpan"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
