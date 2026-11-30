# PulseWatch

PulseWatch is a private, single-owner uptime, availability, and deployment intelligence platform built as a modular Next.js App Router monolith backed by Supabase PostgreSQL, Supabase Auth, Supabase Cron (`pg_cron` + `pg_net`), and Resend email alerts.

Authoritative architecture and product specifications live in:

- [`docs/MASTER_PLAN.md`](./docs/MASTER_PLAN.md)
- [`docs/AGENTS.md`](./docs/AGENTS.md)

---

## Architecture Overview

- **Application Backend & UI**: Next.js 16 App Router + TypeScript (Node.js runtime)
- **Database & RLS**: Supabase PostgreSQL (`supabase/migrations/`) with verified single-owner Row Level Security and atomic PostgreSQL RPC functions for global & per-monitor execution leases, row-locked (`FOR UPDATE`) state transitions, complete SQL-side historical analytics aggregation (24h / 7d / 30d), `FOR UPDATE SKIP LOCKED` outbox claiming, maintenance window suppression, and monotonic deployment webhook ingestion
- **Authentication**: Single-owner confirmed Supabase Auth account bound to `OWNER_EMAIL` (no public registration or multi-tenancy)
- **Scheduled Execution**: Supabase `pg_cron` + `pg_net` calling `POST /api/internal/monitor/run` every minute with a high-entropy bearer secret stored in Supabase Vault (using duplicate-safe loop unscheduling and distinct dollar-quoting delimiters in `supabase/cron_setup.sql`)
- **Outbound SSRF & Timeout Protection**: Lexical + DNS resolution validation at save time and execution time, connection-time IP pinning via custom Node.js `lookup`, hop-by-hop manual redirect revalidation (max 3 hops), and a strict overall wall-clock execution deadline covering DNS, connect, TLS, redirects, and response body reading
- **Deployment Intelligence (Vercel & Render)**:
  - Bind one or more Vercel projects (`prj_...`) and/or Render services (`srv-...`) to any PulseWatch project
  - `POST /api/webhooks/vercel` — verified via `x-vercel-signature` (HMAC-SHA1 hex digest over exact raw body bytes using `VERCEL_WEBHOOK_SECRET`)
  - `POST /api/webhooks/render` — verified via Standard Webhooks / Svix (`webhook-id`, `webhook-timestamp`, `webhook-signature` HMAC-SHA256 base64 using `whsec_...` `RENDER_WEBHOOK_SECRET`, with 5-minute replay tolerance)
  - Idempotent event tracking (`deployment_webhook_events`), monotonic status progression safe against repeated/out-of-order deliveries, normalized storage (never persists raw secrets/payloads), full deployment dashboard (`/deployments`), and timing correlation on incident detail pages
- **Scheduled Maintenance Windows**: Project-wide or monitor-specific maintenance windows suppress outage email alerts while continuing honest health check execution and status recording
- **Email Alerts**: Resend SDK with a transactional outbox, idempotency keys, exponential retry backoff, checked outbox status updates, stuck-item visibility, deployment failure/release alerts, and a live test-email action
- **Public Status API**: `GET /api/public/v1/status` exposing only explicitly published projects and components (status, 24h & 30d availability, 24h & 30d monitoring coverage, `dataCompleteness`, average latency, last checked timestamp — never URLs, credentials, or raw errors)
- **Operational Health Probes**:
  - `GET /api/health/live` — lightweight public runtime liveness probe (`200`)
  - `GET /api/health/ready` — sanitized public readiness probe (`200` ready / `503` not_ready; never leaks environment variable names, DB error messages, or internal metrics)
  - `GET /api/health` — owner-authenticated (or `Authorization: Bearer $MONITOR_CRON_SECRET`) operational diagnostics covering DB latency, scheduler status & missed-interval estimate, stale monitor counts, email outbox health, and deployment webhook failures

---

## Package Manager & Lockfile Standard

PulseWatch standardizes on **Bun** (`bun.lock` + `"packageManager": "bun@1.4.4"` in `package.json`). All verification scripts (`typecheck`, `lint`, `test`, `build`) also work with `npm run <script>`.

---

## Local Setup

### 1. Install dependencies

```bash
bun install
```

### 2. Configure environment variables

Copy `.env.example` to `.env.local` and fill in your real values:

```bash
cp .env.example .env.local
```

| Variable | Visibility | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase publishable/anon key |
| `SUPABASE_SECRET_KEY` | Server-only | Canonical server-only Supabase secret key for monitoring & RPCs (`SUPABASE_SERVICE_ROLE_KEY` supported temporarily as a deprecated fallback) |
| `OWNER_EMAIL` | Server-only | Authorized single-owner confirmed email (matches Supabase Auth user + PostgreSQL RLS) |
| `APP_BASE_URL` | Server-only | Canonical public HTTPS URL (required in production) used in email alert links |
| `MONITOR_CRON_SECRET` | Server-only | High-entropy secret (`openssl rand -hex 32`, min 16 chars) required in production when scheduling is enabled |
| `ENABLE_SCHEDULED_MONITORING` | Server-only | Set to `false` only to intentionally disable `POST /api/internal/monitor/run` (default: enabled) |
| `RESEND_API_KEY` | Server-only | Resend API key for outage/recovery/deployment/test emails |
| `ALERT_FROM_EMAIL` | Server-only | Verified sender address in Resend |
| `ADMIN_ALERT_EMAIL` | Server-only | Default alert recipient email (falls back to `OWNER_EMAIL` when omitted) |
| `VERCEL_WEBHOOK_SECRET` | Server-only | Optional Vercel webhook signing secret (HMAC-SHA1) for `POST /api/webhooks/vercel` |
| `RENDER_WEBHOOK_SECRET` | Server-only | Optional Render webhook signing secret (`whsec_...`, Standard Webhooks HMAC-SHA256) for `POST /api/webhooks/render` |

### 3. Apply Supabase PostgreSQL migrations

Execute the sequential SQL migrations in order in the Supabase SQL Editor (or via Supabase CLI `supabase db push`):

1. `supabase/migrations/202611280001_initial_schema.sql`
2. `supabase/migrations/202611280002_rpc_and_rls.sql`
3. `supabase/migrations/202611280003_hardening_rpc_analytics_rls.sql`
4. `supabase/migrations/202611290004_deployments_maintenance_organization.sql`

Then configure your single-owner account in **Supabase Auth → Users** using the exact email configured in `OWNER_EMAIL`, ensure the account email is confirmed, and disable public sign-ups in **Supabase Auth → Providers / Settings**.

### 4. Start the development server

```bash
bun run dev
```

Open `http://localhost:3000`. If Supabase environment variables are not configured yet, PulseWatch automatically opens `/setup`.

---

## Deployment Webhooks Setup (Vercel & Render)

1. In PulseWatch, open **Deployments** (`/deployments`) or any **Project Detail** page and click **Connect Integration**.
2. Register your Vercel Project ID (`prj_...`) and/or Render Service ID (`srv-...`). A single PulseWatch project supports multiple providers (e.g., Vercel frontend + Render backend API).
3. Configure webhooks in each provider:
   - **Vercel**: Team/Project Settings → Webhooks → add `POST https://<your-domain>/api/webhooks/vercel` subscribed to `deployment.created`, `deployment.succeeded`, `deployment.error`, and `deployment.canceled`. Store the generated signing secret in `VERCEL_WEBHOOK_SECRET`.
   - **Render**: Workspace Settings → Webhooks → add `POST https://<your-domain>/api/webhooks/render` subscribed to `deploy_started`, `deploy_ended`, `build_started`, and `build_ended`. Store the `whsec_...` signing secret in `RENDER_WEBHOOK_SECRET`.
4. Note on provider differences: Vercel signs webhooks with `x-vercel-signature` (HMAC-SHA1 hex), whereas Render follows the Standard Webhooks (Svix) specification (`webhook-id`, `webhook-timestamp`, `webhook-signature` HMAC-SHA256 base64 with replay timestamp validation). Unsigned or invalid requests are rejected with HTTP `401`.

---

## Production Deployment (Vercel + Supabase Cron)

1. Push the repository to GitHub and import it in **Vercel** (standard Next.js preset).
2. Add all required production environment variables from `.env.example` in Vercel Project Settings (`SUPABASE_SECRET_KEY`, `OWNER_EMAIL`, `APP_BASE_URL`, `MONITOR_CRON_SECRET`, plus Resend and optional webhook secrets). Keep server secrets strictly non-public.
3. Deploy and verify:
   - `GET https://<your-domain>/api/health/live` returns `200`
   - `GET https://<your-domain>/api/health/ready` returns `200` with `{ "ready": true, "status": "ready" }`
4. Open the **Supabase SQL Editor** and follow [`supabase/cron_setup.sql`](./supabase/cron_setup.sql):
   - Enable `pg_cron` and `pg_net`.
   - Upsert your `OWNER_EMAIL` into `public.owner_access_control`.
   - Upsert `pulsewatch_app_base_url` and `pulsewatch_monitor_cron_secret` in Supabase Vault.
   - Run the idempotent `$do$` scheduling block to register `pulsewatch-monitor-every-minute` (`* * * * *`) calling `POST /api/internal/monitor/run`.
   - Run the verification queries against `cron.job`, `cron.job_run_details`, `net._http_response`, and `public.monitoring_runs`.
5. Verify authenticated `GET https://<your-domain>/api/health` (using owner session cookie or `Authorization: Bearer $MONITOR_CRON_SECRET`) reports `scheduler.status: "healthy"` after at least one real cron run completes, and send a live test email from `/settings` to verify Resend delivery.

---

## Verification Commands

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```
