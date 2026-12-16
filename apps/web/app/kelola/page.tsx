"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { api, ApiError } from "@/lib/api";

type Me = {
  id: string;
  name: string;
  role: "owner" | "admin" | "cashier" | "kitchen";
};

type Category = { id: string; name: string };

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

function imageUploadErrorMessage(err: unknown): string {
  if (err instanceof ApiError && err.status === 413) return "Gambar melebihi 5 MB.";
  if (err instanceof ApiError && err.status === 415) return "Format gambar harus JPEG, PNG, atau WebP.";
  return "Gagal mengunggah gambar.";
}

const inputClass =
  "w-full rounded-md border border-black/15 bg-transparent px-3 py-2 dark:border-white/20";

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
      <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
        <p role="alert" className="text-red-600">
          {loadError}
        </p>
        <button
          type="button"
          onClick={() => {
            setLoadError(null);
            loadAll();
          }}
          className="rounded-md border border-black/15 px-3 py-2 text-sm dark:border-white/20"
        >
          Coba lagi
        </button>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <p>Memuat...</p>
      </main>
    );
  }

  if (me.role !== "owner" && me.role !== "admin") {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3 p-6">
        <p>Halaman ini hanya untuk owner dan admin.</p>
        <Link href="/kasir" className="text-sm underline">
          Kembali ke kasir
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 space-y-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/kasir" className="text-sm opacity-70 hover:opacity-100">
            ← Kasir
          </Link>
          <h1 className="text-xl font-semibold">Kelola Produk</h1>
        </div>
        <button
          type="button"
          onClick={() => openForm("new")}
          className="rounded-md bg-black px-3 py-2 text-sm font-medium text-white dark:bg-white dark:text-black"
        >
          Tambah produk
        </button>
      </header>

      <nav className="flex flex-wrap gap-2" aria-label="Kategori">
        {[{ id: "all", name: "Semua" }, ...categories].map((category) => (
          <button
            key={category.id}
            type="button"
            onClick={() => setActiveCategory(category.id)}
            aria-pressed={activeCategory === category.id}
            className={`rounded-full border px-3 py-1 text-sm ${
              activeCategory === category.id
                ? "border-transparent bg-black text-white dark:bg-white dark:text-black"
                : "border-black/15 dark:border-white/20"
            }`}
          >
            {category.name}
          </button>
        ))}
      </nav>

      {visibleProducts.length === 0 ? (
        <p className="text-sm opacity-70">Belum ada produk.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/15">
          <table className="w-full text-sm">
            <thead className="text-left opacity-70">
              <tr>
                <th className="px-3 py-2 font-medium">Nama</th>
                <th className="px-3 py-2 font-medium">Kategori</th>
                <th className="px-3 py-2 text-right font-medium">Harga</th>
                <th className="px-3 py-2 text-right font-medium">Stok</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2">
                  <span className="sr-only">Aksi</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleProducts.map((product) => (
                <tr
                  key={product.id}
                  className={`border-t border-black/10 dark:border-white/15 ${product.active ? "" : "opacity-50"}`}
                >
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-3">
                      {product.imageUrl ? (
                        <Image
                          src={product.imageUrl}
                          alt=""
                          width={40}
                          height={40}
                          unoptimized
                          className="h-10 w-10 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <div className="h-10 w-10 shrink-0 rounded bg-black/5 dark:bg-white/10" aria-hidden="true" />
                      )}
                      <div>
                        <p className="font-medium">{product.name}</p>
                        {product.sku && <p className="font-mono text-xs opacity-70">{product.sku}</p>}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2">{categoryName(product.categoryId)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{rupiah.format(product.price)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {product.trackStock ? product.stock : "∞"}
                  </td>
                  <td className="px-3 py-2">{product.active ? "Aktif" : "Nonaktif"}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => openForm(product)}
                        className="rounded-md border border-black/15 px-2 py-1 dark:border-white/20"
                      >
                        Ubah
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleActive(product)}
                        disabled={togglingId === product.id}
                        className="rounded-md border border-black/15 px-2 py-1 disabled:opacity-40 dark:border-white/20"
                      >
                        {product.active ? "Nonaktifkan" : "Aktifkan"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-form-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") closeForm();
          }}
          className="fixed inset-0 flex items-center justify-center bg-black/50 p-4"
        >
          <form
            onSubmit={handleSubmit}
            noValidate
            className="max-h-full w-full max-w-md space-y-4 overflow-y-auto rounded-xl bg-[var(--background)] p-6 shadow-lg"
          >
            <h2 id="product-form-title" className="text-lg font-semibold">
              {editing === "new" ? "Tambah produk" : `Ubah ${editing.name}`}
            </h2>

            {(() => {
              const shownImage =
                imagePreview ?? (removeImage || editing === "new" ? null : editing.imageUrl);
              return (
                <div className="space-y-2">
                  <label htmlFor="image" className="block text-sm">
                    Gambar
                  </label>
                  <div className="flex items-center gap-3">
                    <div className="h-20 w-20 shrink-0 overflow-hidden rounded-md border border-black/15 dark:border-white/20">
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
                        <span className="flex h-full items-center justify-center text-center text-xs opacity-50">
                          Tanpa gambar
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <input
                        key={fileInputKey}
                        id="image"
                        type="file"
                        accept={ALLOWED_IMAGE_TYPES.join(",")}
                        onChange={handleImageChange}
                        className="block w-full text-sm"
                      />
                      <p className="text-xs opacity-70">JPEG, PNG, atau WebP. Maksimal 5 MB.</p>
                      {shownImage && (
                        <button type="button" onClick={handleRemoveImage} className="text-xs underline">
                          Hapus gambar
                        </button>
                      )}
                    </div>
                  </div>
                  {imageError && <p className="text-sm text-red-600">{imageError}</p>}
                </div>
              );
            })()}

            <div className="space-y-1">
              <label htmlFor="name" className="block text-sm">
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
              {fieldErrors.name && <p className="text-sm text-red-600">{fieldErrors.name}</p>}
            </div>

            <div className="space-y-1">
              <label htmlFor="category" className="block text-sm">
                Kategori
              </label>
              <select
                id="category"
                value={draft.categoryId}
                onChange={(e) => updateDraft("categoryId", e.target.value)}
                className={inputClass}
              >
                <option value="">Tanpa kategori</option>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="price" className="block text-sm">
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
              {fieldErrors.price && <p className="text-sm text-red-600">{fieldErrors.price}</p>}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="sku" className="block text-sm">
                  SKU
                </label>
                <input
                  id="sku"
                  value={draft.sku}
                  onChange={(e) => updateDraft("sku", e.target.value)}
                  maxLength={64}
                  aria-invalid={Boolean(fieldErrors.sku)}
                  className={inputClass}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="barcode" className="block text-sm">
                  Barcode
                </label>
                <input
                  id="barcode"
                  value={draft.barcode}
                  onChange={(e) => updateDraft("barcode", e.target.value)}
                  maxLength={64}
                  aria-invalid={Boolean(fieldErrors.barcode)}
                  className={inputClass}
                />
              </div>
            </div>
            {(fieldErrors.sku || fieldErrors.barcode) && (
              <p className="text-sm text-red-600">{fieldErrors.sku ?? fieldErrors.barcode}</p>
            )}

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.trackStock}
                onChange={(e) => updateDraft("trackStock", e.target.checked)}
              />
              Lacak stok
            </label>

            {draft.trackStock && (
              <div className="space-y-1">
                <label htmlFor="stock" className="block text-sm">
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
                {fieldErrors.stock && <p className="text-sm text-red-600">{fieldErrors.stock}</p>}
              </div>
            )}

            {formError && (
              <p role="alert" className="text-sm text-red-600">
                {formError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closeForm}
                disabled={saving}
                className="rounded-md border border-black/15 px-3 py-2 text-sm disabled:opacity-40 dark:border-white/20"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-md bg-black px-3 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-white dark:text-black"
              >
                {saving ? "Menyimpan..." : "Simpan"}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
