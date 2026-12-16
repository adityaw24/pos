"use client";

import {
  Banknote,
  Check,
  CircleCheck,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  ImagePlus,
  Landmark,
  LoaderCircle,
  Minus,
  Plus,
  QrCode,
  ReceiptText,
  RefreshCw,
  ShoppingBag,
  Store,
  Timer,
  Utensils,
  X,
} from "lucide-react";
import Image from "next/image";
import { useParams } from "next/navigation";
import { QRCodeCanvas } from "qrcode.react";
import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { api, ApiError } from "@/lib/api";

type Product = {
  id: string;
  name: string;
  categoryId: string | null;
  price: number;
  imageUrl: string | null;
  soldOut: boolean;
};

type Menu = {
  outlet: { name: string; taxRateBps: number; serviceChargeBps: number; payFirst: boolean };
  table: { name: string };
  categories: { id: string; name: string }[];
  products: Product[];
  // null when the outlet hasn't set an account: manual transfer is hidden then.
  bankTransfer: { bankName: string; accountNumber: string; accountHolder: string } | null;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; menu: Menu }
  | { status: "invalid" }
  | { status: "error"; message: string };

type Cart = Record<string, number>;

type PlacedOrder = {
  order: {
    id: string;
    invoiceNo: string;
    status: string;
    paymentStatus: string;
    subtotal: number;
    serviceCharge: number;
    tax: number;
    total: number;
  };
  table: { name: string };
  items: { name: string; unitPrice: number; qty: number; lineTotal: number }[];
  customerName: string;
};

type StoredOrder = PlacedOrder & { savedAt: number };

const KITCHEN_STEPS = [
  { status: "preparing", label: "Dibuat" },
  { status: "ready", label: "Siap" },
  { status: "served", label: "Diantar" },
] as const;

// Kitchen progress is re-checked this often while the order dialog is open.
const STATUS_POLL_MS = 5000;

// With the order's live socket connected, polling only covers events missed while the socket was down.
const LIVE_FALLBACK_POLL_MS = 30_000;
const LIVE_MAX_RETRY_MS = 30_000;

// Orders placed from this phone, so the customer can reopen them after closing the dialog or refreshing.
const ordersKey = (token: string) => `pos-orders:${token}`;
const STORED_ORDERS_MAX = 5;
const STORED_ORDERS_TTL_MS = 12 * 60 * 60 * 1000;

function readStoredOrders(token: string): StoredOrder[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(ordersKey(token)) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const cutoff = Date.now() - STORED_ORDERS_TTL_MS;
    return raw
      .filter(
        (entry): entry is StoredOrder =>
          typeof entry?.savedAt === "number" &&
          entry.savedAt > cutoff &&
          typeof entry?.order?.id === "string" &&
          Array.isArray(entry?.items),
      )
      .slice(0, STORED_ORDERS_MAX);
  } catch {
    return [];
  }
}

// Outside the component so the timestamp is taken only when an order is placed, never during render.
function rememberOrder(entry: PlacedOrder, current: StoredOrder[]): StoredOrder[] {
  const stored: StoredOrder = { ...entry, savedAt: Date.now() };
  return [stored, ...current.filter((o) => o.order.id !== entry.order.id)].slice(0, STORED_ORDERS_MAX);
}

function writeStoredOrders(token: string, orders: StoredOrder[]) {
  try {
    localStorage.setItem(ordersKey(token), JSON.stringify(orders));
  } catch {
    // storage blocked or full: orders just won't be listed after a refresh
  }
}

type PayMethod = "cash" | "qris" | "bank_transfer" | "xendit_checkout" | "manual_transfer";
// Paid through the gateway (Xendit); manual transfers go through proof upload instead.
type OnlineMethod = "qris" | "bank_transfer" | "xendit_checkout";

type PaymentSummary = { id: string; method: string; status: string };

type ManualStatus = "none" | "pending" | "failed";

const PROOF_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_PROOF_BYTES = 5 * 1024 * 1024;

// Same list the API accepts for virtual accounts.
const BANKS = ["BCA", "BNI", "BRI", "MANDIRI", "PERMATA"] as const;
type Bank = (typeof BANKS)[number];

type OnlinePayment = {
  id: string;
  method: OnlineMethod;
  status: string;
  amount: number;
  expiresAt: string | null;
  qrString?: string;
  bank?: string;
  accountNumber?: string;
  checkoutUrl?: string;
};

const PAY_OPTIONS: { id: PayMethod; label: string; hint: string; Icon: typeof Banknote }[] = [
  { id: "cash", label: "Tunai di kasir", hint: "Bayar kapan saja", Icon: Banknote },
  { id: "qris", label: "QRIS", hint: "E-wallet / m-banking", Icon: QrCode },
  { id: "bank_transfer", label: "Transfer VA", hint: "Virtual account bank", Icon: Landmark },
  { id: "xendit_checkout", label: "E-wallet / kartu", hint: "Halaman Xendit", Icon: CreditCard },
  { id: "manual_transfer", label: "Transfer bank", hint: "Upload bukti", Icon: ImagePlus },
];

function proofErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 413) return "Ukuran gambar maksimal 5 MB.";
    if (err.status === 415) return "Format gambar harus JPEG, PNG, atau WebP.";
    if (err.status === 409 && err.message === "Order cancelled") return "Pesanan ini dibatalkan.";
    if (err.status === 409 && err.message === "Manual transfer is not available") {
      return "Transfer manual sedang tidak tersedia. Pilih metode lain atau bayar di kasir.";
    }
    if (err.status === 409) return "Pesanan ini sudah lunas.";
    if (err.status === 429) return "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.";
  }
  return "Bukti gagal dikirim. Periksa koneksi lalu coba lagi.";
}

// Mirrors the API limit per product line.
const MAX_QTY = 50;

// The payment page re-checks the status this often until the webhook marks the order paid.
const PAYMENT_POLL_MS = 4000;

// Retry while the receipt (payment row) isn't readable yet right after the order turned paid.
const RECEIPT_RETRY_MS = 3000;

type PublicOrder = {
  order: {
    id: string;
    invoiceNo: string;
    status: string;
    paymentStatus: string;
    customerName: string | null;
    subtotal: number;
    serviceCharge: number;
    tax: number;
    total: number;
    createdAt: string;
    tableName: string | null;
    outletName: string;
  };
  items: { name: string; unitPrice: number; qty: number; lineTotal: number }[];
  receipt: {
    method: string;
    amount: number;
    cashReceived: number | null;
    changeAmount: number | null;
    paidAt: string | null;
  } | null;
};

const RECEIPT_METHOD: Record<string, string> = {
  cash: "Tunai",
  qris: "QRIS",
  bank_transfer: "Transfer VA",
  manual_transfer: "Transfer bank",
  xendit_checkout: "Checkout online",
  card_manual: "Kartu",
};

const receiptTime = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta",
  dateStyle: "medium",
  timeStyle: "short",
});

type ReceiptRow = { left: string; right?: string; bold?: boolean; center?: boolean; rule?: boolean };

function receiptRows(data: PublicOrder): ReceiptRow[] {
  const { order, items, receipt } = data;
  const rows: ReceiptRow[] = [
    { left: order.outletName, bold: true, center: true },
    { left: [order.tableName, order.customerName].filter(Boolean).join(" · "), center: true },
    { left: order.invoiceNo, center: true },
    { left: "", rule: true },
    ...items.map((item) => ({ left: `${item.qty}× ${item.name}`, right: rupiah.format(item.lineTotal) })),
    { left: "", rule: true },
    { left: "Subtotal", right: rupiah.format(order.subtotal) },
  ];
  if (order.serviceCharge > 0) rows.push({ left: "Service", right: rupiah.format(order.serviceCharge) });
  if (order.tax > 0) rows.push({ left: "Pajak", right: rupiah.format(order.tax) });
  rows.push({ left: "Total", right: rupiah.format(order.total), bold: true });
  if (receipt) {
    rows.push({ left: "", rule: true });
    rows.push({ left: RECEIPT_METHOD[receipt.method] ?? receipt.method, right: rupiah.format(receipt.cashReceived ?? receipt.amount) });
    if (receipt.changeAmount) rows.push({ left: "Kembalian", right: rupiah.format(receipt.changeAmount) });
    if (receipt.paidAt) rows.push({ left: "Dibayar", right: receiptTime.format(new Date(receipt.paidAt)) });
  }
  rows.push({ left: "", rule: true }, { left: "LUNAS · Terima kasih!", bold: true, center: true });
  return rows;
}

// Drawn straight onto a canvas (no screenshot library) so the customer can keep a PNG of the receipt.
function renderReceiptPng(data: PublicOrder): string | null {
  const rows = receiptRows(data);
  const scale = 2;
  const width = 360;
  const pad = 20;
  const lineHeight = 22;
  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = (pad * 2 + rows.length * lineHeight) * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, canvas.height / scale);
  ctx.fillStyle = "#111111";
  ctx.textBaseline = "middle";

  const fit = (text: string, max: number) => {
    if (ctx.measureText(text).width <= max) return text;
    let cut = text;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > max) cut = cut.slice(0, -1);
    return `${cut}…`;
  };

  rows.forEach((row, index) => {
    const y = pad + index * lineHeight + lineHeight / 2;
    if (row.rule) {
      ctx.strokeStyle = "#999999";
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(width - pad, y);
      ctx.stroke();
      return;
    }
    ctx.font = `${row.bold ? "600 " : ""}14px ui-sans-serif, system-ui, sans-serif`;
    if (row.center) {
      ctx.textAlign = "center";
      ctx.fillText(fit(row.left, width - pad * 2), width / 2, y);
      return;
    }
    const right = row.right ?? "";
    const rightWidth = ctx.measureText(right).width;
    ctx.textAlign = "left";
    ctx.fillText(fit(row.left, width - pad * 2 - rightWidth - 12), pad, y);
    ctx.textAlign = "right";
    ctx.fillText(right, width - pad, y);
  });
  return canvas.toDataURL("image/png");
}

function paymentErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 503) return "Pembayaran online belum tersedia. Silakan bayar tunai di kasir.";
    if (err.status === 502) return "Layanan pembayaran sedang bermasalah. Coba lagi, atau bayar tunai di kasir.";
    if (err.status === 409 && err.message === "Order cancelled") return "Pesanan ini dibatalkan.";
    if (err.status === 409) return "Pesanan ini sudah lunas.";
    if (err.status === 429) return "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.";
  }
  return "Kode pembayaran gagal dibuat. Periksa koneksi lalu coba lagi.";
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  maximumFractionDigits: 0,
});

const percent = (bps: number) => `${(bps / 100).toLocaleString("id-ID")}%`;

const cartKey = (token: string) => `pos-cart:${token}`;

function readStoredCart(token: string): Cart {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(cartKey(token)) ?? "{}");
    if (!raw || typeof raw !== "object") return {};
    return Object.fromEntries(
      Object.entries(raw)
        .filter((entry): entry is [string, number] => Number.isInteger(entry[1]) && entry[1] > 0)
        .map(([id, qty]) => [id, Math.min(qty, MAX_QTY)]),
    );
  } catch {
    return {};
  }
}

// Drops items that vanished from the menu or sold out since they were added.
function pruneCart(cart: Cart, menu: Menu): Cart {
  const available = new Set(menu.products.filter((p) => !p.soldOut).map((p) => p.id));
  return Object.fromEntries(Object.entries(cart).filter(([id]) => available.has(id)));
}

function orderErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409 && err.message.startsWith("Insufficient stock")) {
      return "Stok salah satu menu tidak cukup. Menu sudah dimuat ulang, cek lagi pesananmu.";
    }
    if (err.status === 409) {
      return "Meja ini sudah punya beberapa pesanan yang belum dibayar. Bayar dulu di kasir, lalu pesan lagi.";
    }
    if (err.status === 400 && err.message === "Product not available") {
      return "Ada menu yang sudah tidak tersedia. Menu sudah dimuat ulang.";
    }
    if (err.status === 400) return "Periksa nama dan pesananmu, lalu coba lagi.";
    if (err.status === 429) return "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.";
  }
  return "Pesanan gagal dikirim. Periksa koneksi lalu coba lagi.";
}

function needsMenuReload(err: unknown): boolean {
  return (
    err instanceof ApiError &&
    ((err.status === 409 && err.message.startsWith("Insufficient stock")) ||
      (err.status === 400 && err.message === "Product not available"))
  );
}

function MenuSkeleton() {
  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <div className="h-16 border-b border-border bg-surface" />
      <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="aspect-[3/4] animate-pulse rounded-2xl bg-surface-2" />
        ))}
      </div>
    </div>
  );
}

// useParams suspends during prerender for request-time params, so the page shell is the skeleton above.
export default function TableMenuPage() {
  return (
    <Suspense fallback={<MenuSkeleton />}>
      <TableMenu />
    </Suspense>
  );
}

function TableMenu() {
  const { token } = useParams<{ token: string }>();
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [activeCategory, setActiveCategory] = useState("all");
  const [reloadKey, setReloadKey] = useState(0);
  const [cart, setCart] = useState<Cart>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<PlacedOrder | null>(null);
  const [payMethod, setPayMethod] = useState<PayMethod>("cash");
  const [bank, setBank] = useState<Bank>("BNI");
  const [payment, setPayment] = useState<OnlinePayment | null>(null);
  const [paid, setPaid] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [copied, setCopied] = useState(false);
  const [storedOrders, setStoredOrders] = useState<StoredOrder[]>([]);
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualStatus, setManualStatus] = useState<ManualStatus>("none");
  const [manualUploading, setManualUploading] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  // Canvas (not SVG) so the QR can be saved as a PNG that e-wallet apps can scan from the gallery.
  const qrCanvasRef = useRef<HTMLCanvasElement>(null);
  const [receiptData, setReceiptData] = useState<PublicOrder | null>(null);
  // Bumped on every live event for the open order; the effects below refetch when it changes.
  const [liveKey, setLiveKey] = useState(0);
  const [liveOrderId, setLiveOrderId] = useState<string | null>(null);

  useEffect(() => {
    let ignore = false;
    api<Menu>(`/api/public/menu/${encodeURIComponent(token)}`)
      .then((menu) => {
        if (ignore) return;
        // sessionStorage always mirrors the cart, so this restores it after a refresh or a reload.
        setCart(pruneCart(readStoredCart(token), menu));
        setStoredOrders(readStoredOrders(token));
        setState({ status: "ready", menu });
      })
      .catch((err: unknown) => {
        if (ignore) return;
        if (err instanceof ApiError && err.status === 404) {
          setState({ status: "invalid" });
        } else if (err instanceof ApiError && err.status === 429) {
          setState({ status: "error", message: "Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi." });
        } else {
          setState({ status: "error", message: "Menu gagal dimuat. Periksa koneksi lalu coba lagi." });
        }
      });
    return () => {
      ignore = true;
    };
  }, [token, reloadKey]);

  const ready = state.status === "ready";

  // Only after the first load, so the empty initial cart never overwrites the stored one.
  useEffect(() => {
    if (!ready) return;
    try {
      sessionStorage.setItem(cartKey(token), JSON.stringify(cart));
    } catch {
      // storage blocked or full: the cart just won't survive a refresh
    }
  }, [cart, ready, token]);

  const placedId = placed?.order.id ?? null;
  const live = placedId !== null && liveOrderId === placedId;
  const waitingForPayment = placedId !== null && !paid && payment?.status === "pending";

  // Refetch until the webhook settles it; the page never decides on its own that the order is paid.
  useEffect(() => {
    if (!waitingForPayment || !placedId) return;
    const refresh = () => {
      api<{ paymentStatus: string; payments: OnlinePayment[] }>(`/api/public/orders/${placedId}/payments`)
        .then((res) => {
          if (res.paymentStatus === "paid") setPaid(true);
          setPayment((prev) => (prev ? (res.payments.find((p) => p.id === prev.id) ?? prev) : prev));
        })
        .catch(() => {
          // transient network error: the next tick retries
        });
    };
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, live ? LIVE_FALLBACK_POLL_MS : PAYMENT_POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [waitingForPayment, placedId, live, liveKey]);

  const needsReceipt = placedId !== null && paid && receiptData?.order.id !== placedId;

  // Once paid, fetch the receipt (method, paid time, change) for the order in the dialog.
  useEffect(() => {
    if (!needsReceipt || !placedId) return;
    let ignore = false;
    const load = () => {
      api<PublicOrder>(`/api/public/orders/${placedId}`)
        .then((res) => {
          if (!ignore && res.receipt) setReceiptData(res);
        })
        .catch(() => {
          // transient network error: the next tick retries
        });
    };
    const first = setTimeout(load, 0);
    const timer = setInterval(load, RECEIPT_RETRY_MS);
    return () => {
      ignore = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [needsReceipt, placedId]);

  const placedStatus = placed?.order.status ?? null;
  const trackOrder =
    placedId !== null && placedStatus !== "cancelled" && !(placedStatus === "served" && paid);

  // Live updates for the open order (kitchen status, paid, cancelled, proof rejected). Events carry no data;
  // they only trigger the refetches below. Reconnects with backoff; polling covers the gaps.
  useEffect(() => {
    const base = process.env.NEXT_PUBLIC_WS_URL;
    if (!trackOrder || !placedId || !base) return;
    const orderId = placedId;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry = 0;
    let stopped = false;

    const connect = () => {
      ws = new WebSocket(`${base}/public?order=${encodeURIComponent(orderId)}`);
      ws.onopen = () => {
        retry = 0;
        setLiveOrderId(orderId);
        // Anything sent while disconnected is lost, so refetch once (re)connected.
        setLiveKey((key) => key + 1);
      };
      ws.onmessage = (message) => {
        try {
          const event = JSON.parse(message.data) as { type?: string; orderId?: string };
          if (event.type !== "connected" && event.orderId === orderId) setLiveKey((key) => key + 1);
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        setLiveOrderId((current) => (current === orderId ? null : current));
        if (stopped) return;
        const delay = Math.min(1000 * 2 ** retry, LIVE_MAX_RETRY_MS);
        retry += 1;
        timer = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, [trackOrder, placedId]);

  // Kitchen progress (and cash paid at the counter) for the order in the dialog.
  useEffect(() => {
    if (!trackOrder || !placedId) return;
    let ignore = false;
    const refresh = () => {
      api<{ order: { id: string; status: string; paymentStatus: string } }>(`/api/public/orders/${placedId}`)
        .then((res) => {
          if (ignore) return;
          setPlaced((prev) =>
            prev && prev.order.id === placedId
              ? { ...prev, order: { ...prev.order, status: res.order.status, paymentStatus: res.order.paymentStatus } }
              : prev,
          );
          if (res.order.paymentStatus === "paid") setPaid(true);
        })
        .catch(() => {
          // transient network error: the next tick retries
        });
    };
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, live ? LIVE_FALLBACK_POLL_MS : STATUS_POLL_MS);
    return () => {
      ignore = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [trackOrder, placedId, live, liveKey]);

  const waitingForTransfer = placedId !== null && !paid && manualOpen && manualStatus === "pending";

  // A cashier confirms (order becomes paid) or rejects (customer uploads again) the transfer proof.
  useEffect(() => {
    if (!waitingForTransfer || !placedId) return;
    let ignore = false;
    const refresh = () => {
      api<{ paymentStatus: string; payments: PaymentSummary[] }>(`/api/public/orders/${placedId}/payments`)
        .then((res) => {
          if (ignore) return;
          if (res.paymentStatus === "paid") {
            setPaid(true);
            return;
          }
          const latest = res.payments.find((p) => p.method === "manual_transfer");
          if (latest?.status === "failed") setManualStatus("failed");
        })
        .catch(() => {
          // transient network error: the next tick retries
        });
    };
    const first = setTimeout(refresh, 0);
    const timer = setInterval(refresh, live ? LIVE_FALLBACK_POLL_MS : PAYMENT_POLL_MS);
    return () => {
      ignore = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [waitingForTransfer, placedId, live, liveKey]);

  // Drives the countdown; starts at 0 so nothing time-dependent renders before the first tick.
  useEffect(() => {
    if (!waitingForPayment) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waitingForPayment]);

  async function requestPayment(orderId: string, method: OnlineMethod, selectedBank: Bank) {
    setPaymentLoading(true);
    setPaymentError(null);
    setCopied(false);
    try {
      const res = await api<{ payment: OnlinePayment }>(`/api/public/orders/${orderId}/payments`, {
        method: "POST",
        body: JSON.stringify(method === "bank_transfer" ? { method, bank: selectedBank } : { method }),
      });
      setPayment(res.payment);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message === "Order already paid") setPaid(true);
      setPaymentError(paymentErrorMessage(err));
    } finally {
      setPaymentLoading(false);
    }
  }

  async function uploadProof(orderId: string, file: File) {
    if (!PROOF_TYPES.includes(file.type)) {
      setManualError("Format gambar harus JPEG, PNG, atau WebP.");
      return;
    }
    if (file.size > MAX_PROOF_BYTES) {
      const mb = (file.size / 1024 / 1024).toLocaleString("id-ID", { maximumFractionDigits: 1 });
      setManualError(`Ukuran maksimal 5 MB (file ini ${mb} MB).`);
      return;
    }
    setManualUploading(true);
    setManualError(null);
    const form = new FormData();
    form.append("file", file);
    try {
      await api(`/api/public/orders/${orderId}/transfer-proof`, { method: "POST", body: form });
      setManualStatus("pending");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.message === "Order already paid") setPaid(true);
      setManualError(proofErrorMessage(err));
    } finally {
      setManualUploading(false);
    }
  }

  function downloadQr(invoiceNo: string) {
    const canvas = qrCanvasRef.current;
    if (!canvas) return;
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = `QRIS-${invoiceNo}.png`;
    link.click();
  }

  async function copyAccountNumber(accountNumber: string) {
    try {
      await navigator.clipboard.writeText(accountNumber);
      setCopied(true);
    } catch {
      setPaymentError("Gagal menyalin. Salin nomor secara manual.");
    }
  }

  function setQty(productId: string, qty: number) {
    setCart((prev) => {
      const next = { ...prev };
      if (qty <= 0) delete next[productId];
      else next[productId] = Math.min(qty, MAX_QTY);
      return next;
    });
  }

  if (state.status === "loading") return <MenuSkeleton />;

  if (state.status === "invalid" || state.status === "error") {
    const invalid = state.status === "invalid";
    return (
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-4 rounded-3xl border border-border bg-surface p-6 text-center shadow-sm">
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-warning-soft text-warning">
            <QrCode className="h-6 w-6" aria-hidden="true" />
          </span>
          <p role="alert" className="text-sm font-medium">
            {invalid
              ? "QR tidak valid atau meja sedang tidak aktif. Minta bantuan kasir."
              : state.message}
          </p>
          {!invalid && (
            <button
              type="button"
              onClick={() => {
                setState({ status: "loading" });
                setReloadKey((key) => key + 1);
              }}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Coba lagi
            </button>
          )}
        </div>
      </main>
    );
  }

  const { menu } = state;
  const hasUncategorized = menu.products.some((p) => p.categoryId === null);
  const pills = [
    { id: "all", name: "Semua" },
    ...menu.categories,
    ...(hasUncategorized ? [{ id: "none", name: "Lainnya" }] : []),
  ];
  const visible =
    activeCategory === "all"
      ? menu.products
      : menu.products.filter((p) => (p.categoryId ?? "none") === activeCategory);

  const lines = menu.products
    .filter((p) => cart[p.id])
    .map((product) => ({ product, qty: cart[product.id], lineTotal: product.price * cart[product.id] }));
  const itemCount = lines.reduce((sum, line) => sum + line.qty, 0);
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  // Estimate only: same formula as the API, which recomputes from DB prices.
  const serviceCharge = Math.round((subtotal * menu.outlet.serviceChargeBps) / 10_000);
  const tax = Math.round(((subtotal + serviceCharge) * menu.outlet.taxRateBps) / 10_000);
  const total = subtotal + serviceCharge + tax;

  const charges = [
    menu.outlet.taxRateBps > 0 ? `pajak ${percent(menu.outlet.taxRateBps)}` : null,
    menu.outlet.serviceChargeBps > 0 ? `service ${percent(menu.outlet.serviceChargeBps)}` : null,
  ].filter(Boolean);

  const paymentExpired =
    payment !== null &&
    (payment.status === "expired" ||
      (payment.status === "pending" &&
        now > 0 &&
        payment.expiresAt !== null &&
        new Date(payment.expiresAt).getTime() <= now));
  const showPayment = payment !== null && payment.status === "pending" && !paymentExpired;
  const remainingMs =
    showPayment && payment?.expiresAt && now > 0 ? new Date(payment.expiresAt).getTime() - now : null;

  const payOptions = PAY_OPTIONS.filter((option) => option.id !== "manual_transfer" || menu.bankTransfer !== null);
  const cancelled = placed?.order.status === "cancelled";
  const stepIndex = Math.max(
    0,
    KITCHEN_STEPS.findIndex((step) => step.status === placed?.order.status),
  );

  function resetManual() {
    setManualOpen(false);
    setManualStatus("none");
    setManualError(null);
  }

  function saveReceipt() {
    if (!receiptData) return;
    const url = renderReceiptPng(receiptData);
    if (!url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = `Struk-${receiptData.order.invoiceNo}.png`;
    link.click();
  }

  function closePlaced() {
    setReceiptData(null);
    setPlaced(null);
    setPayment(null);
    setPaid(false);
    setPaymentError(null);
    resetManual();
  }

  // Reopens an earlier order and picks up a QR/VA that is still waiting for payment.
  function openStored(entry: StoredOrder) {
    const orderId = entry.order.id;
    setOrdersOpen(false);
    setPlaced(entry);
    setPayment(null);
    setPaid(entry.order.paymentStatus === "paid");
    setPaymentError(null);
    setCopied(false);
    resetManual();
    api<{ paymentStatus: string; payments: PaymentSummary[] }>(`/api/public/orders/${orderId}/payments`)
      .then((res) => {
        if (res.paymentStatus === "paid") setPaid(true);
        const pending = res.payments.find(
          (p) =>
            p.status === "pending" &&
            (p.method === "qris" || p.method === "bank_transfer" || p.method === "xendit_checkout"),
        );
        if (pending) setPayment(pending as OnlinePayment);
        // Newest first: the latest manual transfer decides whether it's waiting or was rejected.
        const manual = res.payments.find((p) => p.method === "manual_transfer");
        if (manual && (manual.status === "pending" || manual.status === "failed")) {
          setManualOpen(true);
          setManualStatus(manual.status);
        }
      })
      .catch(() => {
        // the dialog still works; the customer can create a new payment code
      });
  }

  function closeSheet() {
    if (submitting) return;
    setSheetOpen(false);
  }

  async function placeOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || lines.length === 0) return;
    const name = customerName.trim();
    if (!name) {
      setOrderError("Isi nama dulu supaya kasir bisa memanggilmu.");
      return;
    }

    setSubmitting(true);
    setOrderError(null);
    try {
      const result = await api<Omit<PlacedOrder, "customerName">>("/api/public/orders", {
        method: "POST",
        body: JSON.stringify({
          token,
          customerName: name,
          note: note.trim() || undefined,
          items: lines.map((line) => ({ productId: line.product.id, qty: line.qty })),
        }),
      });
      const entry: PlacedOrder = { ...result, customerName: name };
      const nextStored = rememberOrder(entry, storedOrders);
      setStoredOrders(nextStored);
      writeStoredOrders(token, nextStored);
      setPlaced(entry);
      setPayment(null);
      setPaid(false);
      setPaymentError(null);
      setCart({});
      setNote("");
      setSheetOpen(false);
      resetManual();
      if (payMethod === "qris" || payMethod === "bank_transfer" || payMethod === "xendit_checkout") {
        void requestPayment(result.order.id, payMethod, bank);
      } else if (payMethod === "manual_transfer" && menu.bankTransfer) {
        setManualOpen(true);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setState({ status: "invalid" });
        return;
      }
      setOrderError(orderErrorMessage(err));
      if (needsMenuReload(err)) setReloadKey((key) => key + 1);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-border bg-surface/90 backdrop-blur">
        <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm shadow-primary/30">
              <Store className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold leading-tight">{menu.outlet.name}</h1>
              <p className="inline-flex items-center gap-1 text-xs font-medium text-primary">
                <Utensils className="h-3 w-3" aria-hidden="true" />
                {menu.table.name}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {storedOrders.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  storedOrders.length === 1 ? openStored(storedOrders[0]) : setOrdersOpen(true)
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium transition-colors hover:bg-surface-2"
              >
                <ReceiptText className="h-4 w-4" aria-hidden="true" />
                Pesananku{storedOrders.length > 1 ? ` (${storedOrders.length})` : ""}
              </button>
            )}
            <ThemeToggle />
          </div>
        </div>

        {pills.length > 2 && (
          <nav className="flex gap-2 overflow-x-auto px-4 pb-3 sm:px-6" aria-label="Kategori">
            {pills.map((category) => {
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
        )}
      </header>

      <main className={`flex-1 space-y-4 px-4 py-4 sm:px-6 sm:py-6 ${itemCount > 0 ? "pb-28" : ""}`}>
        {visible.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted">
            Belum ada menu yang tersedia.
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] sm:gap-4">
            {visible.map((product) => {
              const qty = cart[product.id] ?? 0;
              return (
                <li
                  key={product.id}
                  className={`flex flex-col overflow-hidden rounded-2xl border bg-surface shadow-sm transition-colors ${
                    qty > 0 ? "border-primary ring-1 ring-primary/40" : "border-border"
                  } ${product.soldOut ? "opacity-60" : ""}`}
                >
                  <div className="relative aspect-[4/3] bg-gradient-to-br from-primary-soft to-surface-2">
                    {product.imageUrl ? (
                      <Image
                        src={product.imageUrl}
                        alt=""
                        width={320}
                        height={240}
                        unoptimized
                        className={`h-full w-full object-cover ${product.soldOut ? "grayscale" : ""}`}
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="flex h-full w-full items-center justify-center text-3xl font-bold text-primary"
                      >
                        {product.name.charAt(0).toUpperCase()}
                      </span>
                    )}
                    {product.soldOut && (
                      <span className="absolute left-2 top-2 rounded-full bg-danger px-2 py-0.5 text-xs font-semibold text-white">
                        Habis
                      </span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col gap-2 p-3">
                    <p className="line-clamp-2 text-sm font-medium leading-snug">{product.name}</p>
                    <div className="mt-auto flex items-center justify-between gap-2">
                      <p className="text-sm font-bold text-primary tabular-nums">
                        {rupiah.format(product.price)}
                      </p>
                      {!product.soldOut &&
                        (qty === 0 ? (
                          <button
                            type="button"
                            onClick={() => setQty(product.id, 1)}
                            aria-label={`Tambah ${product.name}`}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm shadow-primary/30 transition active:scale-95"
                          >
                            <Plus className="h-4 w-4" aria-hidden="true" />
                          </button>
                        ) : (
                          <div className="flex shrink-0 items-center rounded-full border border-border bg-background">
                            <button
                              type="button"
                              onClick={() => setQty(product.id, qty - 1)}
                              aria-label={`Kurangi ${product.name}`}
                              className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-surface-2"
                            >
                              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span className="min-w-5 text-center text-sm font-semibold tabular-nums">{qty}</span>
                            <button
                              type="button"
                              onClick={() => setQty(product.id, qty + 1)}
                              disabled={qty >= MAX_QTY}
                              aria-label={`Tambah ${product.name}`}
                              className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-surface-2 disabled:opacity-40"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <p className="pb-4 text-center text-xs text-muted">
          {charges.length > 0 ? `Harga belum termasuk ${charges.join(" dan ")}. ` : ""}
          Pesanan langsung diproses dapur. Bayar tunai di kasir kapan saja.
        </p>
      </main>

      {itemCount > 0 && !sheetOpen && (
        <div className="fixed inset-x-0 bottom-0 z-30 p-4">
          <button
            type="button"
            onClick={() => {
              setOrderError(null);
              setSheetOpen(true);
            }}
            className="mx-auto flex w-full max-w-lg items-center justify-between gap-3 rounded-2xl bg-primary px-5 py-3.5 text-primary-foreground shadow-lg shadow-primary/30 transition active:scale-[0.99]"
          >
            <span className="inline-flex items-center gap-2 text-sm font-semibold">
              <ShoppingBag className="h-5 w-5" aria-hidden="true" />
              {itemCount} item
            </span>
            <span className="text-base font-bold tabular-nums">{rupiah.format(total)}</span>
          </button>
        </div>
      )}

      {sheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="checkout-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") closeSheet();
          }}
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <form
            onSubmit={placeOrder}
            noValidate
            className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-2xl sm:rounded-3xl"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div>
                <h2 id="checkout-title" className="text-lg font-semibold">
                  Pesananmu
                </h2>
                <p className="text-xs text-muted">{menu.table.name}</p>
              </div>
              <button
                type="button"
                onClick={closeSheet}
                disabled={submitting}
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground disabled:opacity-40"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto px-5 py-4">
              {lines.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">Keranjang kosong.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {lines.map(({ product, qty, lineTotal }) => (
                    <li key={product.id} className="flex items-center gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{product.name}</p>
                        <p className="text-xs text-muted tabular-nums">{rupiah.format(product.price)}</p>
                      </div>
                      <div className="flex shrink-0 items-center rounded-full border border-border bg-background">
                        <button
                          type="button"
                          onClick={() => setQty(product.id, qty - 1)}
                          disabled={submitting}
                          aria-label={`Kurangi ${product.name}`}
                          className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-surface-2 disabled:opacity-40"
                        >
                          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <span className="min-w-5 text-center text-sm font-semibold tabular-nums">{qty}</span>
                        <button
                          type="button"
                          onClick={() => setQty(product.id, qty + 1)}
                          disabled={submitting || qty >= MAX_QTY}
                          aria-label={`Tambah ${product.name}`}
                          className="flex h-8 w-8 items-center justify-center rounded-full transition hover:bg-surface-2 disabled:opacity-40"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <p className="w-24 shrink-0 text-right text-sm font-semibold tabular-nums">
                        {rupiah.format(lineTotal)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}

              <div className="space-y-1.5">
                <label htmlFor="customer-name" className="block text-sm font-medium">
                  Nama
                </label>
                <input
                  id="customer-name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  maxLength={40}
                  autoComplete="given-name"
                  placeholder="Supaya kasir bisa memanggilmu"
                  className="w-full rounded-xl border border-border bg-background px-3 py-2.5 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="order-note" className="block text-sm font-medium">
                  Catatan <span className="font-normal text-muted">(opsional)</span>
                </label>
                <textarea
                  id="order-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={200}
                  rows={2}
                  placeholder="Mis. es sedikit, tanpa sambal"
                  className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2.5 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                />
              </div>

              <dl className="space-y-1.5 rounded-2xl bg-background p-4 text-sm">
                <div className="flex justify-between text-muted">
                  <dt>Subtotal</dt>
                  <dd className="tabular-nums">{rupiah.format(subtotal)}</dd>
                </div>
                {serviceCharge > 0 && (
                  <div className="flex justify-between text-muted">
                    <dt>Service ({percent(menu.outlet.serviceChargeBps)})</dt>
                    <dd className="tabular-nums">{rupiah.format(serviceCharge)}</dd>
                  </div>
                )}
                {tax > 0 && (
                  <div className="flex justify-between text-muted">
                    <dt>Pajak ({percent(menu.outlet.taxRateBps)})</dt>
                    <dd className="tabular-nums">{rupiah.format(tax)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-border pt-2 text-base font-bold">
                  <dt>Total</dt>
                  <dd className="text-primary tabular-nums">{rupiah.format(total)}</dd>
                </div>
              </dl>

              <fieldset className="space-y-2">
                <legend className="mb-1.5 block text-sm font-medium">Metode bayar</legend>
                <div className={`grid gap-2 ${payOptions.length > 3 ? "grid-cols-2" : "grid-cols-3"}`}>
                  {payOptions.map(({ id, label, hint, Icon }) => {
                    const active = payMethod === id;
                    return (
                      <label
                        key={id}
                        className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border p-2.5 text-center transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30 ${
                          active ? "border-primary bg-primary-soft text-primary" : "border-border bg-background hover:border-primary/40"
                        }`}
                      >
                        <input
                          type="radio"
                          name="pay-method"
                          value={id}
                          checked={active}
                          onChange={() => setPayMethod(id)}
                          className="sr-only"
                        />
                        <Icon className="h-5 w-5" aria-hidden="true" />
                        <span className="text-xs font-semibold leading-tight">{label}</span>
                        <span className="text-[10px] leading-tight text-muted">{hint}</span>
                      </label>
                    );
                  })}
                </div>
                {payMethod === "bank_transfer" && (
                  <div className="space-y-1.5">
                    <label htmlFor="va-bank" className="block text-xs font-medium text-muted">
                      Bank
                    </label>
                    <select
                      id="va-bank"
                      value={bank}
                      onChange={(e) => setBank(e.target.value as Bank)}
                      className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                    >
                      {BANKS.map((code) => (
                        <option key={code} value={code}>
                          {code}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </fieldset>

              <p className="flex items-start gap-2 rounded-xl bg-primary-soft px-3 py-2.5 text-sm text-primary">
                <Utensils className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                {payMethod === "cash"
                  ? "Pesanan langsung diproses dapur. Bayar tunai di kasir kapan saja, sebelum atau sesudah makan."
                  : payMethod === "manual_transfer"
                    ? "Pesanan langsung diproses dapur. Rekening tujuan muncul setelah pesanan terkirim."
                    : "Pesanan langsung diproses dapur. Kode pembayaran muncul setelah pesanan terkirim."}
              </p>

              {orderError && (
                <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                  {orderError}
                </p>
              )}
            </div>

            <div className="border-t border-border bg-surface-2/50 px-5 py-4">
              <button
                type="submit"
                disabled={submitting || lines.length === 0}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground shadow-sm shadow-primary/25 transition hover:bg-primary-hover disabled:opacity-50"
              >
                {submitting && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {submitting
                  ? "Mengirim pesanan..."
                  : `${payMethod === "cash" ? "Pesan" : "Pesan & bayar"} · ${rupiah.format(total)}`}
              </button>
            </div>
          </form>
        </div>
      )}

      {ordersOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="orders-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") setOrdersOpen(false);
          }}
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="w-full max-w-md space-y-3 rounded-t-3xl border border-border bg-surface p-5 shadow-2xl sm:rounded-3xl">
            <div className="flex items-center justify-between">
              <h2 id="orders-title" className="text-lg font-semibold">
                Pesananku
              </h2>
              <button
                type="button"
                onClick={() => setOrdersOpen(false)}
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-foreground"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <ul className="space-y-2">
              {storedOrders.map((entry) => (
                <li key={entry.order.id}>
                  <button
                    type="button"
                    onClick={() => openStored(entry)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-border bg-background p-4 text-left transition-colors hover:border-primary/50"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-mono text-sm font-semibold">
                        {entry.order.invoiceNo}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {entry.items.map((item) => `${item.qty}× ${item.name}`).join(", ")}
                      </span>
                    </span>
                    <span className="shrink-0 font-bold tabular-nums">{rupiah.format(entry.order.total)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted">Tersimpan di HP ini selama 12 jam.</p>
          </div>
        </div>
      )}

      {placed && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="placed-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-border bg-surface shadow-2xl sm:rounded-3xl">
            <div className="space-y-4 overflow-y-auto px-6 py-6 text-center">
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-primary-soft text-primary">
                <CircleCheck className="h-7 w-7" aria-hidden="true" />
              </span>
              <div>
                <h2 id="placed-title" className="text-lg font-semibold">
                  {cancelled ? "Pesanan dibatalkan" : "Pesanan terkirim"}
                </h2>
                <p className="text-sm text-muted">
                  Atas nama {placed.customerName} · {placed.table.name}
                </p>
              </div>

              <div className="rounded-2xl bg-background p-4">
                <p className="text-xs text-muted">
                  {paid ? "Nomor pesanan" : "Tunjukkan nomor ini kalau bayar tunai di kasir"}
                </p>
                <p className="mt-1 break-all font-mono text-lg font-bold tracking-wide">
                  {placed.order.invoiceNo}
                </p>
                <p className="mt-2 text-2xl font-bold text-primary tabular-nums">
                  {rupiah.format(placed.order.total)}
                </p>
              </div>

              {cancelled ? (
                <p role="status" className="rounded-2xl bg-danger-soft p-4 text-sm font-medium text-danger">
                  Pesanan ini dibatalkan kasir. Tanyakan ke kasir kalau ada yang keliru.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
                    <Utensils className="h-3.5 w-3.5" aria-hidden="true" />
                    Status dapur · {paid ? "Lunas" : "Belum dibayar"}
                  </p>
                  <ol className="grid grid-cols-3 gap-2 text-xs" aria-label="Status pesanan">
                    {KITCHEN_STEPS.map((step, index) => {
                      const current = index === stepIndex;
                      return (
                        <li
                          key={step.status}
                          aria-current={current ? "step" : undefined}
                          className={`rounded-xl px-2 py-2 font-semibold ${
                            current
                              ? "bg-primary text-primary-foreground shadow-sm shadow-primary/30"
                              : index < stepIndex
                                ? "bg-primary-soft text-primary"
                                : "bg-surface-2 text-muted"
                          }`}
                        >
                          {step.label}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}

              {cancelled ? null : paid ? (
                <div className="space-y-3">
                  <p className="flex items-center justify-center gap-2 rounded-2xl bg-primary-soft p-4 text-sm font-semibold text-primary">
                    <CircleCheck className="h-5 w-5" aria-hidden="true" />
                    Pembayaran diterima. Terima kasih!
                  </p>
                  {receiptData?.order.id === placed.order.id ? (
                    <>
                      <div
                        aria-label="Struk pembayaran"
                        className="space-y-1 rounded-2xl border border-dashed border-border bg-background p-4 text-left text-sm"
                      >
                        {receiptRows(receiptData).map((row, index) =>
                          row.rule ? (
                            <hr key={index} className="my-2 border-dashed border-border" />
                          ) : (
                            <p
                              key={index}
                              className={`flex gap-3 ${row.center ? "justify-center text-center" : "justify-between"} ${
                                row.bold ? "font-semibold" : "text-muted"
                              }`}
                            >
                              <span className={row.center ? "" : "min-w-0 truncate"}>{row.left}</span>
                              {row.right && <span className="shrink-0 tabular-nums">{row.right}</span>}
                            </p>
                          ),
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={saveReceipt}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 py-2 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary-soft"
                      >
                        <Download className="h-4 w-4" aria-hidden="true" />
                        Simpan struk
                      </button>
                    </>
                  ) : (
                    <p className="flex items-center justify-center gap-2 text-xs text-muted">
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Menyiapkan struk...
                    </p>
                  )}
                </div>
              ) : manualOpen && menu.bankTransfer ? (
                <div className="space-y-3 rounded-2xl border border-border bg-background p-4 text-left">
                  {manualStatus === "pending" ? (
                    <p
                      role="status"
                      className="flex items-start gap-2 rounded-xl bg-primary-soft px-3 py-2.5 text-sm font-medium text-primary"
                    >
                      <LoaderCircle className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                      Bukti terkirim. Kasir sedang mengecek mutasi rekening.
                    </p>
                  ) : manualStatus === "failed" ? (
                    <p role="alert" className="rounded-xl bg-warning-soft px-3 py-2.5 text-sm font-medium text-warning">
                      Bukti ditolak kasir. Pastikan nominal dan rekening tujuan sesuai, lalu upload ulang.
                    </p>
                  ) : null}

                  <dl className="space-y-1.5 text-sm">
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Bank</dt>
                      <dd className="font-semibold">{menu.bankTransfer.bankName}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="text-muted">No. rekening</dt>
                      <dd className="flex items-center gap-2">
                        <span className="font-mono font-bold tracking-wider">{menu.bankTransfer.accountNumber}</span>
                        <button
                          type="button"
                          onClick={() => copyAccountNumber(menu.bankTransfer?.accountNumber ?? "")}
                          aria-label="Salin nomor rekening"
                          title="Salin"
                          className="rounded-lg border border-border p-1.5 transition-colors hover:bg-surface-2"
                        >
                          {copied ? (
                            <Check className="h-4 w-4 text-primary" aria-hidden="true" />
                          ) : (
                            <Copy className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-muted">Atas nama</dt>
                      <dd className="text-right font-semibold">{menu.bankTransfer.accountHolder}</dd>
                    </div>
                    <div className="flex justify-between gap-3 border-t border-border pt-1.5">
                      <dt className="text-muted">Jumlah</dt>
                      <dd className="font-bold text-primary tabular-nums">{rupiah.format(placed.order.total)}</dd>
                    </div>
                  </dl>

                  {(manualError ?? paymentError) && (
                    <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                      {manualError ?? paymentError}
                    </p>
                  )}

                  <label
                    htmlFor="transfer-proof"
                    className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold transition has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/30 ${
                      manualStatus === "pending"
                        ? "border border-border bg-surface hover:bg-surface-2"
                        : "bg-primary text-primary-foreground shadow-sm shadow-primary/25 hover:bg-primary-hover"
                    } ${manualUploading ? "pointer-events-none opacity-60" : ""}`}
                  >
                    {manualUploading ? (
                      <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <ImagePlus className="h-4 w-4" aria-hidden="true" />
                    )}
                    {manualUploading
                      ? "Mengirim bukti..."
                      : manualStatus === "pending"
                        ? "Ganti bukti transfer"
                        : "Upload bukti transfer"}
                    <input
                      id="transfer-proof"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={manualUploading}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) void uploadProof(placed.order.id, file);
                      }}
                      className="sr-only"
                    />
                  </label>
                  <p className="text-xs text-muted">
                    Transfer tepat sesuai jumlah, lalu upload screenshot bukti (JPEG/PNG/WebP, maks. 5 MB).
                  </p>
                  {manualStatus !== "pending" && (
                    <button
                      type="button"
                      onClick={resetManual}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      Pilih metode lain
                    </button>
                  )}
                </div>
              ) : paymentLoading ? (
                <p className="flex items-center justify-center gap-2 rounded-2xl bg-background p-4 text-sm text-muted">
                  <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Membuat kode pembayaran...
                </p>
              ) : showPayment && payment ? (
                <div className="space-y-3 rounded-2xl border border-border bg-background p-4">
                  {payment.qrString ? (
                    <>
                      <div className="mx-auto w-fit rounded-xl bg-white p-3">
                        <QRCodeCanvas
                          ref={qrCanvasRef}
                          value={payment.qrString}
                          size={208}
                          level="M"
                          marginSize={2}
                          role="img"
                          aria-label="QRIS pembayaran"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => downloadQr(placed.order.invoiceNo)}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 py-2 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary-soft"
                      >
                        <Download className="h-4 w-4" aria-hidden="true" />
                        Simpan QR
                      </button>
                      <p className="text-xs text-muted">
                        Scan dengan aplikasi e-wallet atau m-banking yang mendukung QRIS. Kalau bayar dari HP ini,
                        simpan QR lalu pilih gambar dari galeri di aplikasi pembayaran.
                      </p>
                    </>
                  ) : payment.checkoutUrl ? (
                    <>
                      <p className="text-xs text-muted">
                        Bayar {rupiah.format(payment.amount)} lewat e-wallet atau kartu di halaman Xendit.
                      </p>
                      <a
                        href={payment.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover"
                      >
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                        Buka halaman pembayaran
                      </a>
                      <p className="text-xs text-muted">
                        Halaman terbuka di tab baru. Setelah bayar, kembali ke tab ini; status lunas muncul otomatis.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-xs text-muted">Virtual account {payment.bank}</p>
                      <div className="flex items-center justify-center gap-2">
                        <p className="break-all font-mono text-xl font-bold tracking-wider">
                          {payment.accountNumber}
                        </p>
                        {payment.accountNumber && (
                          <button
                            type="button"
                            onClick={() => copyAccountNumber(payment.accountNumber ?? "")}
                            aria-label="Salin nomor virtual account"
                            title="Salin"
                            className="shrink-0 rounded-lg border border-border p-1.5 transition-colors hover:bg-surface-2"
                          >
                            {copied ? (
                              <Check className="h-4 w-4 text-primary" aria-hidden="true" />
                            ) : (
                              <Copy className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </div>
                      <p className="text-xs text-muted">
                        Transfer tepat {rupiah.format(payment.amount)} lewat m-banking atau ATM.
                      </p>
                    </>
                  )}
                  <div className="flex items-center justify-center gap-3 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-muted">
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      Menunggu pembayaran
                    </span>
                    {remainingMs !== null && (
                      <span className="inline-flex items-center gap-1 font-semibold text-warning tabular-nums">
                        <Timer className="h-3.5 w-3.5" aria-hidden="true" />
                        {formatCountdown(remainingMs)}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPayment(null);
                      setPaymentError(null);
                    }}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Ganti metode bayar
                  </button>
                </div>
              ) : (
                <div className="space-y-3 rounded-2xl border border-border bg-background p-4 text-left">
                  {paymentExpired && (
                    <p className="text-sm text-warning">Kode pembayaran kedaluwarsa. Buat kode baru di bawah.</p>
                  )}
                  {paymentError && (
                    <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">
                      {paymentError}
                    </p>
                  )}
                  <p className="text-sm font-medium">Bayar sekarang dari HP</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => requestPayment(placed.order.id, "qris", bank)}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary-soft"
                    >
                      <QrCode className="h-4 w-4" aria-hidden="true" />
                      QRIS
                    </button>
                    <button
                      type="button"
                      onClick={() => requestPayment(placed.order.id, "bank_transfer", bank)}
                      className="inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary-soft"
                    >
                      <Landmark className="h-4 w-4" aria-hidden="true" />
                      VA {bank}
                    </button>
                    <button
                      type="button"
                      onClick={() => requestPayment(placed.order.id, "xendit_checkout", bank)}
                      className="col-span-2 inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary-soft"
                    >
                      <CreditCard className="h-4 w-4" aria-hidden="true" />
                      E-wallet / kartu
                    </button>
                    {menu.bankTransfer && (
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentError(null);
                          setCopied(false);
                          setManualOpen(true);
                        }}
                        className="col-span-2 inline-flex items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary-soft"
                      >
                        <ImagePlus className="h-4 w-4" aria-hidden="true" />
                        Transfer bank + upload bukti
                      </button>
                    )}
                  </div>
                  <label htmlFor="va-bank-later" className="sr-only">
                    Bank virtual account
                  </label>
                  <select
                    id="va-bank-later"
                    value={bank}
                    onChange={(e) => setBank(e.target.value as Bank)}
                    className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                  >
                    {BANKS.map((code) => (
                      <option key={code} value={code}>
                        Bank {code}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted">Atau bayar tunai di kasir dengan menunjukkan nomor pesanan di atas.</p>
                </div>
              )}

              <ul className="space-y-1 text-left text-sm">
                {placed.items.map((item) => (
                  <li key={item.name} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate">
                      {item.qty}× {item.name}
                    </span>
                    <span className="shrink-0 tabular-nums text-muted">{rupiah.format(item.lineTotal)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-2 border-t border-border bg-surface-2/50 px-6 py-4">
              {showPayment && (
                <p className="text-center text-xs text-muted">
                  Tetap di layar ini sampai pembayaran terkonfirmasi.
                </p>
              )}
              <button
                type="button"
                onClick={closePlaced}
                autoFocus
                className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
              >
                {paid ? "Selesai" : "Kembali ke menu"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
