// Password reset email. Table layout and inline styles only, so it renders the same in
// Gmail, Outlook and Apple Mail. The details block is styled like a POS receipt.

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const mono = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

const timeFormat = new Intl.DateTimeFormat("id-ID", {
  timeZone: "Asia/Jakarta",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export function resetPasswordEmail({
  name,
  email,
  link,
  logoUrl,
  ttlSeconds,
}: {
  name: string;
  email: string;
  link: string;
  logoUrl: string;
  ttlSeconds: number;
}) {
  const now = new Date();
  const requested = `${timeFormat.format(now)} WIB`;
  const expires = `${timeFormat.format(new Date(now.getTime() + ttlSeconds * 1000))} WIB`;
  const ttlLabel = ttlSeconds % 3600 === 0 ? `${ttlSeconds / 3600} jam` : `${Math.round(ttlSeconds / 60)} menit`;

  const safe = {
    name: escapeHtml(name),
    email: escapeHtml(email),
    link: escapeHtml(link),
    logoUrl: escapeHtml(logoUrl),
  };

  const row = (label: string, value: string) => `
              <tr>
                <td style="padding:5px 0;font-family:${mono};font-size:13px;color:#64748b;">${label}</td>
                <td align="right" style="padding:5px 0;font-family:${mono};font-size:13px;color:#0f172a;font-weight:600;">${value}</td>
              </tr>`;

  const subject = "Atur ulang password POS Kasir";

  const html = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background:#eef2f1;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#eef2f1;">Buat password baru untuk akun POS Kasir kamu. Link berlaku ${ttlLabel}.&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef2f1;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #dfe7e4;">

  <!-- Header -->
  <tr><td bgcolor="#059669" style="padding:28px 32px;background:#059669;background-image:linear-gradient(135deg,#10b981 0%,#047857 100%);">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td width="44" valign="middle"><img src="${safe.logoUrl}" width="44" height="44" alt="POS" style="display:block;border:0;border-radius:12px;"></td>
      <td valign="middle" style="padding-left:12px;font-family:${font};font-size:18px;font-weight:700;color:#ffffff;">POS Kasir</td>
    </tr></table>
    <h1 style="margin:24px 0 6px;font-family:${font};font-size:26px;line-height:1.25;font-weight:700;color:#ffffff;">Atur ulang password</h1>
    <p style="margin:0;font-family:${font};font-size:15px;line-height:1.5;color:#d1fae5;">Satu klik lagi untuk kembali masuk ke kasir.</p>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px 32px 8px;font-family:${font};">
    <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#334155;">Halo <strong style="color:#0f172a;">${safe.name}</strong>,</p>
    <p style="margin:0;font-size:15px;line-height:1.6;color:#334155;">Kami menerima permintaan untuk mengatur ulang password akun POS Kasir kamu. Tekan tombol di bawah untuk membuat password baru.</p>
  </td></tr>

  <tr><td align="center" style="padding:24px 32px 8px;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      <td align="center" bgcolor="#059669" style="border-radius:12px;background:#059669;">
        <a href="${safe.link}" target="_blank" style="display:inline-block;padding:15px 36px;font-family:${font};font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;">Buat password baru</a>
      </td>
    </tr></table>
  </td></tr>

  <!-- Receipt-style details -->
  <tr><td style="padding:24px 32px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f8faf9;border:1px dashed #b7c9c2;border-radius:12px;">
      <tr><td style="padding:16px 18px 6px;font-family:${mono};font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#059669;font-weight:700;">Detail permintaan</td></tr>
      <tr><td style="padding:0 18px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${row("Akun", safe.email)}${row("Diminta", requested)}${row("Berlaku sampai", expires)}${row("Pemakaian", "Sekali saja")}
        </table>
      </td></tr>
      <tr><td style="padding:10px 18px 16px;"><div style="border-top:1px dashed #b7c9c2;font-size:0;line-height:0;">&nbsp;</div></td></tr>
    </table>
  </td></tr>

  <tr><td style="padding:20px 32px 0;font-family:${font};">
    <p style="margin:0 0 8px;font-size:13px;color:#64748b;">Tombol tidak berfungsi? Salin link ini ke browser:</p>
    <div style="padding:10px 12px;background:#f1f5f9;border-radius:8px;font-family:${mono};font-size:12px;line-height:1.5;word-break:break-all;"><a href="${safe.link}" target="_blank" style="color:#047857;text-decoration:none;">${safe.link}</a></div>
  </td></tr>

  <tr><td style="padding:24px 32px 32px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td width="4" style="background:#f59e0b;border-radius:4px 0 0 4px;font-size:0;">&nbsp;</td>
      <td style="padding:14px 16px;background:#fffbeb;border-radius:0 10px 10px 0;font-family:${font};font-size:13px;line-height:1.6;color:#92400e;">
        <strong style="color:#78350f;">Bukan kamu yang meminta?</strong><br>Abaikan email ini. Password kamu tidak berubah, dan jangan teruskan link ini ke siapa pun.
      </td>
    </tr></table>
  </td></tr>

</table>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
  <tr><td align="center" style="padding:20px 16px 0;font-family:${font};font-size:12px;line-height:1.6;color:#94a3b8;">
    Email otomatis dari POS Kasir, mohon tidak membalas.
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const text = [
    `Halo ${name},`,
    "",
    "Kami menerima permintaan untuk mengatur ulang password akun POS Kasir kamu.",
    "Buka link berikut untuk membuat password baru:",
    "",
    link,
    "",
    `Akun: ${email}`,
    `Diminta: ${requested}`,
    `Berlaku sampai: ${expires} (sekali pakai)`,
    "",
    "Bukan kamu yang meminta? Abaikan email ini. Password kamu tidak berubah, dan jangan teruskan link ini ke siapa pun.",
    "",
    "POS Kasir (email otomatis, mohon tidak membalas)",
  ].join("\n");

  return { subject, html, text };
}
