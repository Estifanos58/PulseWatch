import { ImageResponse } from "next/og";
import { SITE_NAME, SITE_TITLE } from "@/lib/seo";

export const alt = SITE_TITLE;
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#09090b",
          color: "#fafafa",
          padding: "64px 72px",
          fontFamily: "sans-serif",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 18,
          }}
        >
          <div
            style={{
              width: 56,
              height: 56,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "#111114",
              borderRadius: 14,
              border: "1.5px solid rgba(255, 255, 255, 0.14)",
            }}
          >
            <svg
              width="34"
              height="34"
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <circle cx="12" cy="12" r="9" stroke="#3b82f6" strokeWidth="2" />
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
          <span
            style={{
              fontSize: 30,
              fontWeight: 700,
              letterSpacing: "-0.02em",
            }}
          >
            {SITE_NAME}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 20,
            maxWidth: 920,
          }}
        >
          <div
            style={{
              fontSize: 56,
              fontWeight: 700,
              lineHeight: 1.12,
              letterSpacing: "-0.03em",
              color: "#fafafa",
            }}
          >
            Private Uptime &amp; Deployment Monitoring
          </div>
          <div
            style={{
              fontSize: 26,
              lineHeight: 1.4,
              color: "#a1a1aa",
            }}
          >
            Automated 1-minute health checks, latency analytics, transactional
            incident alerts, deployment tracking, and service sleep scheduling.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(255, 255, 255, 0.1)",
            paddingTop: 28,
            fontSize: 20,
            color: "#a1a1aa",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 28 }}>
            <span style={{ color: "#10b981", fontWeight: 600 }}>
              1-Min Health Checks
            </span>
            <span>·</span>
            <span>Latency Telemetry</span>
            <span>·</span>
            <span>Incident Outbox</span>
            <span>·</span>
            <span>Deployments &amp; Sleep</span>
          </div>
          <span style={{ color: "#3b82f6", fontWeight: 600 }}>pulsewatch</span>
        </div>
      </div>
    ),
    {
      ...size,
    }
  );
}
