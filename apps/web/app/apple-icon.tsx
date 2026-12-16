import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #10b981, #047857)",
        }}
      >
        <svg width="132" height="132" viewBox="0 0 64 64">
          <path
            d="M20 14H44a2 2 0 0 1 2 2V50l-4-3-4 3-4-3-4 3-4-3-4 3-4-3V16a2 2 0 0 1 2-2z"
            fill="#ffffff"
          />
          <path
            d="M25 24h14M25 31h14M25 38h8"
            stroke="#059669"
            strokeWidth="3.5"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      </div>
    ),
    { ...size },
  );
}
