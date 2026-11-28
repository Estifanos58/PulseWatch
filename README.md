# PulseWatch

PulseWatch is a private, single-owner uptime and availability monitoring platform built as a modular Next.js App Router monolith backed by Supabase PostgreSQL, Supabase Auth, Supabase Cron (`pg_cron` + `pg_net`), and Resend email alerts.

Authoritative architecture and product specifications live in:

- [`docs/MASTER_PLAN.md`](./docs/MASTER_PLAN.md)
- [`docs/AGENTS.md`](./docs/AGENTS.md)

---

## Architecture Overview

- **Application Backend & UI**: Next.js 16 App Router + TypeScript (Node.js runtime)
- **Database & RLS**: Supabase PostgreSQL (`supabase/migrations/`) with verified single-owner Row Level Security and atomic PostgreSQL RPC functions for global & per-monitor execution leases, row-locked (`FOR UPDATE`) state transitions, complete SQL-side historical analytics aggregation (24h / 7d / 30d), and `FOR UPDATE SKIP LOCKED` outbox claiming
- **Authentication**: Single-owner confirmed Supabase Auth account bound to `OWNER_EMAIL` (no public registration or multi-tenancy)
- **Scheduled Execution**: Supabase `pg_cron` + `pg_net` calling `POST /api/internal/monitor/run` every minute with a high-entropy bearer secret stored in Supabase Vault
- **Outbound SSRF & Timeout Protection**: Lexical + DNS resolution validation at save time and execution time, connection-time IP pinning via custom Node.js `lookup`, hop-by-hop manual redirect revalidation (max 3 hops), and a strict overall wall-clock execution deadline covering DNS, connect, TLS, redirects, and response body reading
- **Email Alerts**: Resend SDK with a transactional outbox, idempotency keys, exponential retry backoff, checked outbox status updates, stuck-item visibility, and a live test-email action
- **Public Status API**: `GET /api/public/v1/status` exposing only explicitly published projects and components (status, 24h & 30d availability, 24h & 30d monitoring coverage, `dataCompleteness`, average latency, last checked timestamp — never URLs, credentials, or raw errors)
- **Operational Health Probes**:
  - `GET /api/health/live` — lightweight runtime liveness probe
  - `GET /api/health/ready` — environment configuration + live PostgreSQL connectivity probe (`200` ready / `503` not ready)
  - `GET /api/health` — operational health summary separating environment configuration from live DB connectivity, actual cron run history, and notification delivery health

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
| `RESEND_API_KEY` | Server-only | Resend API key for outage/recovery/test emails |
| `ALERT_FROM_EMAIL` | Server-only | Verified sender address in Resend |
| `ADMIN_ALERT_EMAIL` | Server-only | Default alert recipient email (falls back to `OWNER_EMAIL` when omitted) |

### 3. Apply Supabase PostgreSQL migrations

Execute the sequential SQL migrations in order in the Supabase SQL Editor (or via Supabase CLI `supabase db push`):

1. `supabase/migrations/202611280001_initial_schema.sql`
2. `supabase/migrations/202611280002_rpc_and_rls.sql`
3. `supabase/migrations/202611280003_hardening_rpc_analytics_rls.sql`

Then configure your single-owner account in **Supabase Auth → Users** using the exact email configured in `OWNER_EMAIL`, ensure the account email is confirmed, and disable public sign-ups in **Supabase Auth → Providers / Settings**.

### 4. Start the development server

```bash
bun run dev
```

Open `http://localhost:3000`. If Supabase environment variables are not configured yet, PulseWatch automatically opens `/setup`, which clearly separates environment variable configuration from live integration verification.

---

## Production Deployment (Vercel + Supabase Cron)

1. Push the repository to GitHub and import it in **Vercel** (standard Next.js preset).
2. Add all required production environment variables from `.env.example` in Vercel Project Settings (`SUPABASE_SECRET_KEY`, `OWNER_EMAIL`, `APP_BASE_URL`, `MONITOR_CRON_SECRET`, plus Resend variables). Keep server secrets strictly non-public.
3. Deploy and verify:
   - `GET https://<your-domain>/api/health/live` returns `200`
   - `GET https://<your-domain>/api/health/ready` returns `200` with `database.status: "connected"`
4. Open the **Supabase SQL Editor** and follow [`supabase/cron_setup.sql`](./supabase/cron_setup.sql):
   - Enable `pg_cron` and `pg_net`.
   - Upsert your `OWNER_EMAIL` into `public.owner_access_control`.
   - Upsert `pulsewatch_app_base_url` and `pulsewatch_monitor_cron_secret` in Supabase Vault.
   - Schedule `pulsewatch-monitor-every-minute` (`* * * * *`) to `POST /api/internal/monitor/run`.
   - Run the verification queries in `supabase/cron_setup.sql` against `cron.job`, `cron.job_run_details`, `net._http_response`, and `public.monitoring_runs` to confirm live execution.
5. Verify `GET https://<your-domain>/api/health` reports `scheduler.status: "healthy"` after at least one real cron run completes, and send a live test email from `/settings` to verify Resend delivery.

---

## Verification Commands

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```
