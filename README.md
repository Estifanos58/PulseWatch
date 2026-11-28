# PulseWatch

PulseWatch is a private, single-owner uptime and availability monitoring platform built as a modular Next.js App Router monolith backed by Supabase PostgreSQL, Supabase Auth, Supabase Cron (`pg_cron` + `pg_net`), and Resend email alerts.

Authoritative architecture and product specifications live in:

- [`docs/MASTER_PLAN.md`](./docs/MASTER_PLAN.md)
- [`docs/AGENTS.md`](./docs/AGENTS.md)

---

## Architecture Overview

- **Application Backend & UI**: Next.js 15 App Router + TypeScript (Node.js runtime)
- **Database & RLS**: Supabase PostgreSQL (`supabase/migrations/`) with Row Level Security and atomic PostgreSQL RPC functions for execution leases, check + incident + outbox transactions, and `FOR UPDATE SKIP LOCKED` outbox claiming
- **Authentication**: Single-owner Supabase Auth bound to `OWNER_EMAIL` (no public registration or multi-tenancy)
- **Scheduled Execution**: Supabase `pg_cron` + `pg_net` calling `POST /api/internal/monitor/run` every minute with a high-entropy bearer secret stored in Supabase Vault
- **Outbound SSRF Protection**: Lexical + DNS resolution validation at save time and execution time, with connection-time IP pinning via custom Node.js `lookup` and hop-by-hop manual redirect revalidation (max 3 hops)
- **Email Alerts**: Resend SDK with a transactional outbox, idempotency keys, exponential retry backoff, and a live test-email action
- **Public Status API**: `GET /api/public/v1/status` exposing only explicitly published projects and components (status, 24h & 30d availability, average latency, last checked timestamp — never URLs, credentials, or raw errors)

---

## Local Setup

### 1. Install dependencies

```bash
npm install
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
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Trusted server-side database & RPC operations |
| `OWNER_EMAIL` | Server-only | Authorized single-owner email (matches Supabase Auth user + RLS) |
| `MONITOR_CRON_SECRET` | Server-only | High-entropy secret (`openssl rand -hex 32`) authenticating the scheduler route |
| `RESEND_API_KEY` | Server-only | Resend API key for outage/recovery/test emails |
| `ALERT_FROM_EMAIL` | Server-only | Verified sender address in Resend |
| `ADMIN_ALERT_EMAIL` | Server-only | Default alert recipient email |
| `APP_BASE_URL` | Server-only | Canonical URL used for incident links in alert emails |

### 3. Apply Supabase PostgreSQL migrations

Execute the SQL migrations in order in the Supabase SQL Editor (or via Supabase CLI `supabase db push`):

1. `supabase/migrations/202611280001_initial_schema.sql`
2. `supabase/migrations/202611280002_rpc_and_rls.sql`

Then configure your single-owner account in **Supabase Auth → Users** using the exact email configured in `OWNER_EMAIL`, and disable public sign-ups in **Supabase Auth → Providers / Settings**.

### 4. Start the development server

```bash
npm run dev
```

Open `http://localhost:3000`. If Supabase environment variables are not configured yet, PulseWatch automatically opens the `/setup` readiness checklist instead of rendering fake data.

---

## Production Deployment (Vercel + Supabase Cron)

1. Push the repository to GitHub and import it in **Vercel** (standard Next.js preset).
2. Add all environment variables from `.env.example` in Vercel Project Settings (keep server secrets non-public).
3. Deploy and verify `GET https://<your-domain>/api/health` shows `dashboard: true`, `scheduler: true`, `email: true`.
4. Open the **Supabase SQL Editor** and follow [`supabase/cron_setup.sql`](./supabase/cron_setup.sql):
   - Enable `pg_cron` and `pg_net`.
   - Insert your `OWNER_EMAIL` into `public.owner_access_control`.
   - Store `pulsewatch_app_base_url` and `pulsewatch_monitor_cron_secret` in Supabase Vault.
   - Schedule `pulsewatch-monitor-every-minute` (`* * * * *`) to `POST /api/internal/monitor/run`.
5. Optionally enable the daily 30-day check retention job in `supabase/cron_setup.sql`.

---

## Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run build
```
