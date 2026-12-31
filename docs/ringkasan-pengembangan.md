# Ringkasan Pengembangan POS Kasir

Ringkasan seluruh percakapan pengembangan aplikasi portofolio POS (point of sale) untuk kafe dan restoran, dari pemilihan stack sampai fitur terakhir.

Diperbarui: 23 Desember 2026.

---

## 1. Tujuan proyek

Aplikasi kasir untuk portofolio yang mendekati kebutuhan nyata kafe/restoran:

- **Phase 1:** POS kasir (katalog, keranjang, checkout tunai, shift, riwayat).
- **Phase 2:** customer pesan dari meja lewat QR code, dapur dan pembayaran berjalan paralel, pilihan bayar tunai di kasir atau non-tunai.
- **Tambahan:** laporan penjualan, pengaturan outlet dan karyawan, lupa/ganti password, routing dapur per kategori.

---

## 2. Stack dan hosting

| Bagian | Pilihan |
|---|---|
| Runtime dan package manager | Bun (monorepo: `apps/web`, `apps/api`, `packages/db`) |
| Frontend | Next.js 16.5.1 (App Router, Cache Components, Turbopack), Tailwind CSS v4 |
| Backend | Hono di atas Bun, WebSocket bawaan `Bun.serve` |
| Database | Neon Postgres + Drizzle ORM |
| Auth | Better Auth 1.7.30 (email/password, sign-up publik dimatikan) |
| File storage | Neon Object Storage (bucket `uploads`) lewat Files SDK |
| Payment gateway | Xendit (`xendit-node@7.0.0`), mode test |
| Email | SMTP Hostinger lewat `nodemailer`. Di production dikirim dari Vercel (`apps/web/app/internal/mail`), karena Railway memblokir SMTP |
| UI tambahan | `lucide-react`, `qrcode.react`, Radix Select dan Popover, `react-day-picker` 10, `date-fns` |
| Analytics | Vercel Analytics dan Speed Insights |
| Task runner | `Makefile` (`make dev`, `make typecheck`, `make db-generate`, `make db-migrate`, dan lainnya) |

**Hosting:**

- Web di **Vercel**: `https://pos.wisnuaditya.id`
- API dan WebSocket di **Railway**: `https://api.pos.wisnuaditya.id`
- DNS domain `wisnuaditya.id` di **Hostinger**
- Repo publik GitHub `adityaw24/pos`, dengan ruleset `protect-main` (hapus branch dan force push diblokir, hanya admin yang bisa bypass)

**Alasan pemisahan:** Vercel menjalankan fungsi serverless yang tidak cocok untuk koneksi WebSocket yang hidup lama, jadi API dan realtime dipindah ke Railway. Alternatif VPS dibahas, tetapi hosting terkelola dipilih dulu.

---

## 3. Arsitektur singkat

```
Browser kasir/dapur ──HTTPS + cookie──▶ API Hono (Railway) ──▶ Neon Postgres
        ▲                                   │   └──▶ Neon Object Storage
        └────────── WebSocket /ws ──────────┤
HP customer ──HTTPS (tanpa login)──▶ /api/public/*
        ▲                                   │
        └──── WebSocket /ws/public ─────────┘
Xendit ──webhook──▶ /api/webhooks/xendit, /api/webhooks/xendit/invoice
```

- Cookie session Better Auth berlaku di domain `.pos.wisnuaditya.id`, sehingga web dan API di subdomain berbeda tetap berbagi login.
- WebSocket staf (`/ws`) wajib login dan cek origin. Event dikirim per outlet.
- WebSocket customer (`/ws/public?order=<id>`) tanpa login, hanya untuk order dari QR meja, dibatasi per IP, dan hanya meneruskan jenis event serta status.

---

## 4. Fitur yang sudah dibuat

### Phase 1: POS kasir

- Login email/password dengan role `owner`, `admin`, `cashier`, `kitchen`. Tombol show/hide password memakai ikon lucide.
- Akun demo (role kasir) dengan tombol "Coba akun demo". Akun ini tidak bisa mengganti password, membuka halaman kelola, atau mengelola karyawan.
- Kelola produk dan kategori (`/kelola`): CRUD, SKU unik, stok, aktif/nonaktif, upload gambar (JPEG/PNG/WebP, maksimal 5 MB) ke Object Storage.
- Layar kasir (`/kasir`): grid produk, keranjang, checkout tunai dengan pajak dan service, kembalian, struk. Stok dikurangi dengan row lock di server.
- Shift kasir: buka dengan modal awal, tutup dengan rekap (jumlah order, penjualan tunai, uang seharusnya di laci, selisih).
- Riwayat transaksi (`/riwayat`): filter per tanggal atau per shift, detail order, pagination.
- Rate limit (misalnya checkout dan login), header keamanan, CORS hanya untuk origin aplikasi.
- Tema terang, gelap, dan sistem, dengan script anti-kedip.

### Phase 2: order dari meja

- Manajemen meja (`/meja`): QR per meja dengan token acak 24 karakter, regenerasi QR (QR lama tidak berlaku), aktif/nonaktif, cetak satu atau semua QR.
- Menu publik per meja (`/m/[token]`, tanpa login): keranjang, nama dan catatan customer, badge habis.
- **Dapur dan pembayaran paralel:** order langsung masuk dapur, status bayar terpisah. Tidak ada batas waktu bayar.
- Metode bayar:
  - tunai di kasir
  - QRIS dan Virtual Account (Xendit Payment Request API), QR bisa diunduh sebagai PNG
  - e-wallet/kartu lewat halaman checkout Xendit (Invoice API), dibuka di tab baru
  - transfer manual: customer upload bukti, kasir konfirmasi atau tolak
- Antrean kasir untuk order meja belum dibayar: terima tunai, konfirmasi bukti transfer, batalkan dengan alasan (stok dikembalikan).
- Layar dapur (`/dapur`): kolom Diproses dan Siap diantar, update realtime, badge lunas/belum.
- Status pesanan live di HP customer lewat WebSocket publik, dengan polling 30 detik sebagai cadangan.
- Struk digital di HP customer, bisa disimpan sebagai PNG.
- "Pesananku": order disimpan di HP selama 12 jam dan bisa dibuka lagi.
- Beberapa HP boleh memindai QR yang sama. **Setiap perangkat membuat dan membayar bill sendiri** (keputusan akhir: tidak ada satu bill per meja).
- Order kasir juga masuk layar dapur (sudah lunas).

### Laporan

- `/laporan` untuk owner/admin: rentang sampai 92 hari, omzet, rata-rata, pajak, service.
- Grafik omzet per hari dan jam ramai (WIB), rincian metode bayar dan sumber order, 10 produk terlaris.
- Daftar "Perlu refund" (uang masuk untuk order batal atau bayar dobel) dan peringatan order lunas tanpa catatan pembayaran.

### Pengaturan dan akun

- `/pengaturan`:
  - nama outlet, pajak, dan service charge (owner saja), dengan simulasi struk
  - kelola karyawan: tambah akun, ubah role, aktif/nonaktif, reset password oleh owner
  - ganti password sendiri untuk semua role, dengan indikator kekuatan password
- Lupa password lewat email (`/lupa-password`, `/reset-password`), link berlaku 1 jam dan sekali pakai. Respons sama untuk email terdaftar dan tidak, supaya tidak membocorkan akun.
- Perubahan role, nonaktif, dan reset password mencabut semua session akun tersebut.
- Akun role Dapur langsung diarahkan ke `/dapur`.

### Routing dapur per kategori

- Kolom `categories.needs_kitchen` (default `true`) dengan switch "Masuk dapur" di dialog kategori.
- Kalau semua item di order berasal dari kategori non-dapur:
  - order kasir langsung `served`
  - order meja langsung `ready` (muncul di kolom "Siap diantar" supaya tetap diantar)
- Produk tanpa kategori selalu dianggap butuh dapur.

### UI dan tampilan

- Redesign halaman kasir, kelola, meja (dua kolom), pengaturan, riwayat (kartu ringkasan, tab filter Semua/Kasir/Meja/Belum bayar/Batal), dan panel kiri login (ilustrasi struk).
- Komponen `Select` (Radix) dan `DatePicker` (Radix Popover + `react-day-picker`, bahasa Indonesia, minggu mulai Senin) menggantikan elemen bawaan browser.
- Email reset password dengan desain HTML berbasis tabel (aman untuk Gmail/Outlook).
- Favicon baru (struk putih di kotak hijau) dan apple touch icon.

---

## 5. Keputusan teknis penting

- **Pembayaran hanya lunas lewat webhook terverifikasi.** Token `x-callback-token` dicek, nominal dan mata uang harus cocok, webhook ganda diabaikan. Pembayaran untuk order batal atau dobel dicatat sebagai perlu refund, bukan menandai order lunas.
- **Status dapur dan status bayar terpisah** (`orders.status` dan `orders.payment_status`).
- **Endpoint publik dibatasi:** rate limit per IP, maksimal 10 order belum dibayar per meja dalam 12 jam.
- **Bukti transfer disimpan privat**, ditampilkan ke kasir lewat presigned URL yang berlaku 15 menit.
- **Zona waktu:** jam ditampilkan sesuai zona waktu perangkat. "Hari ini", filter tanggal, dan pengelompokan laporan mengikuti hari outlet (WIB), sama seperti API. Chip shift menampilkan jam buka shift beserta nama zonanya, misalnya `15.09 WIB`.
- **Dua branch Neon:** `dev` untuk lokal dan test, `production` untuk Railway. Migrasi dijalankan di dev dulu, lalu production sebelum kode yang memakainya di-push.

---

## 6. Variabel environment (nama saja)

Nilai rahasia tidak pernah dicatat di sini.

**API (Railway dan `apps/api/.env`):**

- `DATABASE_URL`, `DATABASE_URL_UNPOOLED` (dari Neon)
- `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `APP_ORIGIN`, `COOKIE_DOMAIN`
- `DEMO_EMAIL`, `DEMO_PASSWORD`
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` (Object Storage)
- `XENDIT_SECRET_KEY`, `XENDIT_WEBHOOK_TOKEN` (diisi bersamaan)
- `MAIL_RELAY_URL` di Railway, atau `SMTP_*` di lokal

**Web (Vercel):**

- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL`
- `NEXT_PUBLIC_DEMO_EMAIL`, `NEXT_PUBLIC_DEMO_PASSWORD` (sengaja publik, hanya untuk akun demo)

Aturan: secret hanya di Railway atau `apps/api/.env`, tidak pernah di variabel `NEXT_PUBLIC_*`, tidak pernah di-commit, dan tidak pernah ditempel di chat.

---

## 7. Masalah yang ditemukan dan perbaikannya

| Masalah | Penyebab | Perbaikan |
|---|---|---|
| `create-next-app` gagal "path is not writable" | Izin folder | Dibuat ulang di folder yang benar |
| Build Railway gagal `--frozen-lockfile` | `bun.lock` tidak ikut di-commit setelah dependency berubah | Commit `package.json` dan `bun.lock` bersamaan |
| Build Vercel gagal di `/riwayat` (`new Date()` saat prerender) | Cache Components mencoba prerender halaman yang bergantung pada tanggal | Render khusus browser dengan `<Suspense>` + `use(browser(...))` |
| Lint `react-hooks/purity` (`Date.now()` saat render) | Pemanggilan fungsi tidak murni di body komponen | Dipindah ke fungsi modul atau event handler |
| QRIS Xendit `502` | `expires_at is not supported by channel 'QRIS'` | Parameter `expiresAt` hanya dikirim untuk VA |
| Webhook terlambat menandai order batal jadi lunas | Tidak ada cek status order | Order batal tetap batal, pembayaran dicatat untuk refund |
| Akun Dapur terlempar ke `/login` | `403` dari endpoint shift dianggap error login | `/kasir` cek role dulu lalu alihkan ke `/dapur` |
| Esc di dropdown ikut menutup modal | Event keyboard React merambat lewat portal | Modal mengabaikan Esc yang sudah `defaultPrevented` |
| Laporan: total metode bayar tidak sama dengan omzet | Tabel `payments` sempat terhapus di luar aplikasi | Laporan menampilkan "pembayaran tidak tercatat"; disarankan branch `dev` terpisah |
| Kotak "Coba akun demo" tidak tampil di production | `NEXT_PUBLIC_DEMO_*` belum diisi di Vercel | Isi variabel lalu redeploy tanpa build cache |

---

## 8. Status terakhir dan sisa pekerjaan

**Sudah jalan:**

- Web dan API online di domain sendiri, health check dan koneksi DB lolos.
- SMTP production berfungsi (lupa password terkirim).
- Branch Neon `dev` dipakai untuk pengembangan lokal.

**Masih perlu dilakukan:**

1. **Migrasi production `needs_kitchen`:** jalankan `neon checkout production`, `make db-migrate`, lalu `neon checkout dev`. Setelah itu baru push commit routing dapur per kategori.
2. **Xendit production:** isi `XENDIT_SECRET_KEY` dan `XENDIT_WEBHOOK_TOKEN` di Railway bersamaan, lalu daftarkan dua URL webhook:
   - `https://api.pos.wisnuaditya.id/api/webhooks/xendit` (Payment Request)
   - `https://api.pos.wisnuaditya.id/api/webhooks/xendit/invoice` (Invoice)
3. **Akun demo di production:** isi `NEXT_PUBLIC_DEMO_EMAIL` dan `NEXT_PUBLIC_DEMO_PASSWORD` di Vercel, lalu redeploy.
4. **Favicon:** hapus `apps/web/app/favicon.ico` (`git rm`) supaya ikon baru dipakai.
5. **Cek build web:** `bunx tsc --noEmit`, `bun run lint`, `bun run build` di `apps/web` untuk perubahan UI terakhir.
6. **Screenshot README** di `docs/screenshots/`.

---

## 9. Catatan keamanan

- Password akun owner sempat tertulis di percakapan saat test login. **Ganti password owner** lewat `/pengaturan` kalau belum.
- Untuk SMTP, sebaiknya pakai mailbox khusus (misalnya `noreply@`), bukan mailbox pribadi, karena siapa pun yang bisa membaca env Railway bisa memakai mailbox itu.
- Rekening untuk transfer manual tampil ke siapa pun yang membuka QR meja. Pakai rekening usaha.
- Bukti transfer bisa dipalsukan. Kasir wajib mengecek mutasi rekening sebelum konfirmasi.
- Aktifkan 2FA di akun GitHub, karena ruleset `protect-main` hanya sekuat akun admin.
- Jangan menjalankan `make dev` atau test saat `.env.local` menunjuk ke branch `production`. Cek dengan `grep '^NEON_BRANCH=' .env.local`.
