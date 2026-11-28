import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationOutboxRecord } from "@/types/database";

const mockRpc = vi.fn();
const mockFrom = vi.fn();

vi.mock("@/server/db/supabase-server", () => ({
  createSupabaseServiceClient: () => ({
    rpc: mockRpc,
    from: mockFrom,
  }),
}));

import { runScheduledMonitoringCycle } from "@/server/monitoring/runner";
import { dispatchDueNotifications } from "@/server/notifications/dispatcher";

describe("Integration: Duplicate Lease Protection & Outbox Retry Handling", () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockFrom.mockReset();
  });

  it("skips execution safely when another run holds the database lease", async () => {
    const insertedRuns: unknown[] = [];
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "acquire_monitoring_lease") {
        return { data: false, error: null };
      }
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "monitoring_runs") {
        return {
          insert: async (row: unknown) => {
            insertedRuns.push(row);
            return { data: null, error: null };
          },
        };
      }
      return {};
    });

    const summary = await runScheduledMonitoringCycle();

    expect(summary.status).toBe("skipped");
    expect(summary.skippedReason).toBe("lease_held");
    expect(summary.monitorsProcessed).toBe(0);
    expect(insertedRuns).toHaveLength(1);
    expect((insertedRuns[0] as { status: string }).status).toBe("skipped");
  });

  it("requeues transient email failures with backoff and marks permanent failures after max attempts", async () => {
    const updates: Array<{ id: string; payload: Record<string, unknown> }> = [];

    const claimedItems: NotificationOutboxRecord[] = [
      {
        id: "outbox-retry",
        incident_id: "inc-1",
        event_type: "incident_opened",
        channel: "email",
        recipient: "owner@example.com",
        idempotency_key: "incident_opened:inc-1",
        delivery_status: "sending",
        attempt_count: 1,
        next_attempt_at: new Date().toISOString(),
        sent_at: null,
        provider_message_id: null,
        last_error: null,
        payload: {
          project_name: "ForgeLAB",
          monitor_name: "API",
          monitor_type: "backend",
          safe_target_label: "https://api.example.com",
          reason_code: "timeout",
          summary: "Request timed out",
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: "outbox-permanent",
        incident_id: "inc-2",
        event_type: "incident_resolved",
        channel: "email",
        recipient: "owner@example.com",
        idempotency_key: "incident_resolved:inc-2",
        delivery_status: "sending",
        attempt_count: 5, // At OUTBOX_MAX_ATTEMPTS
        next_attempt_at: new Date().toISOString(),
        sent_at: null,
        provider_message_id: null,
        last_error: null,
        payload: {
          project_name: "Gebeya",
          monitor_name: "Frontend",
          monitor_type: "frontend",
          safe_target_label: "https://gebeya.example.com",
          reason_code: "http_status_mismatch",
          summary: "Recovered",
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: "outbox-ok",
        incident_id: "inc-3",
        event_type: "incident_opened",
        channel: "email",
        recipient: "owner@example.com",
        idempotency_key: "incident_opened:inc-3",
        delivery_status: "sending",
        attempt_count: 1,
        next_attempt_at: new Date().toISOString(),
        sent_at: null,
        provider_message_id: null,
        last_error: null,
        payload: {
          project_name: "Kasina",
          monitor_name: "Health",
          monitor_type: "health",
          safe_target_label: "https://kasina.example.com/health",
          reason_code: "connection_error",
          summary: "Connection refused",
        },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];

    mockRpc.mockResolvedValueOnce({ data: claimedItems, error: null });

    mockFrom.mockImplementation((table: string) => {
      if (table === "notification_outbox") {
        return {
          update: (payload: Record<string, unknown>) => ({
            eq: async (_col: string, id: string) => {
              updates.push({ id, payload });
              return { data: null, error: null };
            },
          }),
        };
      }
      return {};
    });

    const summary = await dispatchDueNotifications({
      sender: async (req) => {
        if (req.idempotencyKey === "incident_opened:inc-3") {
          return { ok: true, messageId: "re_msg_123", error: null, retryable: false };
        }
        return {
          ok: false,
          messageId: null,
          error: "Provider 503 temporary outage",
          retryable: true,
        };
      },
    });

    expect(summary.claimed).toBe(3);
    expect(summary.sent).toBe(1);
    expect(summary.requeued).toBe(1);
    expect(summary.permanentlyFailed).toBe(1);

    const retryUpdate = updates.find((u) => u.id === "outbox-retry");
    expect(retryUpdate?.payload.delivery_status).toBe("pending");

    const permanentUpdate = updates.find((u) => u.id === "outbox-permanent");
    expect(permanentUpdate?.payload.delivery_status).toBe("failed");

    const sentUpdate = updates.find((u) => u.id === "outbox-ok");
    expect(sentUpdate?.payload.delivery_status).toBe("sent");
    expect(sentUpdate?.payload.provider_message_id).toBe("re_msg_123");
  });
});
