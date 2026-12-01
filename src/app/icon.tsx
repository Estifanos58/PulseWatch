import { ImageResponse } from "next/og";

export const size = {
  width: 48,
  height: 48,
};

export const contentType = "image/png";

export default function Icon() {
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
          borderRadius: 12,
          border: "1.5px solid rgba(255, 255, 255, 0.14)",
        }}
      >
        <svg
          width="30"
          height="30"
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <circle
            cx="12"
            cy="12"
            r="9"
            stroke="#3b82f6"
            strokeWidth="2"
            strokeOpacity="0.9"
          />
          <circle
            cx="12"
            cy="12"
            r="5"
            stroke="#fafafa"
            strokeWidth="1.75"
            strokeOpacity="0.65"
          />
          <path
            d="M12 12L17.5 6.5"
            stroke="#fafafa"
            strokeWidth="2"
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
