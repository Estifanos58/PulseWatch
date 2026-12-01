import { ImageResponse } from "next/og";

export const size = {
  width: 180,
  height: 180,
};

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
          backgroundColor: "#09090b",
          borderRadius: 40,
          border: "3px solid rgba(255, 255, 255, 0.14)",
        }}
      >
        <svg
          width="112"
          height="112"
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <circle
            cx="12"
            cy="12"
            r="9"
            stroke="#3b82f6"
            strokeWidth="1.85"
            strokeOpacity="0.95"
          />
          <circle
            cx="12"
            cy="12"
            r="5"
            stroke="#fafafa"
            strokeWidth="1.65"
            strokeOpacity="0.7"
          />
          <path
            d="M12 12L17.5 6.5"
            stroke="#fafafa"
            strokeWidth="1.85"
            strokeLinecap="round"
          />
          <circle cx="12" cy="12" r="2" fill="#3b82f6" />
        </svg>
      </div>
    ),
    {
      ...size,
    }
  );
}
