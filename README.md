# PulseWatch

**PulseWatch** is a private, single-owner uptime monitoring and deployment intelligence platform built as a modular Next.js 16 App Router monolith backed by Supabase PostgreSQL, Supabase Auth, Supabase Cron (`pg_cron` + `pg_net`), Supabase Vault, and Resend.

> Designed for monitoring personal or portfolio applications with server-side 1-minute health checks, strict SSRF protections, transactional incident alerting, Vercel/Render deployment correlation, and provider-independent service sleep scheduling.

## Authoritative Documentation

- [`docs/MASTER_PLAN.md`](./docs/MASTER_PLAN.md) — Authoritative product specification, modular monolith architecture, data model, state machine, SSRF & security rules, API contracts, and delivery roadmap
- [`docs/AGENTS.md`](./docs/AGENTS.md) — Non-negotiable engineering rules, decision hierarchy, and completion gates
- [`supabase/cron_setup.sql`](./supabase/cron_setup.sql) — Idempotent `pg_cron`, `pg_net`, Supabase Vault, and 30-day retention setup script
- [`.env.example`](./.env.example) — Environment variable template and visibility boundaries

---

## Key Features

- **1-Minute Server-Side Monitoring**: Autonomous `pg_cron` + `pg_net` execution calling `POST /api/internal/monitor/run` without requiring dashboard traffic, protected by database-backed global and per-monitor execution leases.
- **Centralized State Machine & Conservative Aggregation**: Explicit `unknown`, `operational`, `degraded`, and `down` states with configurable consecutive failure/recovery thresholds, slow-response detection, and `3 × interval` staleness enforcement.
- **Connection-Time SSRF Protection**: Lexical and DNS validation at save time and execution time, connection-time IP pinning via custom Node.js `lookup`, hop-by-hop redirect revalidation (max 3 hops), and a strict wall-clock deadline.
- **Incident Lifecycle & Transactional Email Outbox**: At most one open incident per monitor, atomic incident + outbox persistence in PostgreSQL, `FOR UPDATE SKIP LOCKED` claiming, Resend delivery with idempotency keys, exponential retry backoff, and live test emails.
- **Deployment Tracking (Vercel & Render)**: Bind Vercel projects (`prj_...`) and/or Render services (`srv-...`) to PulseWatch projects with monotonic status progression and incident timing correlation.
- **Scheduled Maintenance Windows**: Project-wide or monitor-specific windows that suppress outage alert emails while continuing health check execution and status recording.
- **Scheduled Service Sleep Management**: Dual-mode quiet-hour scheduling (`daily`, `weekly`, `monthly`, `one_time`) supporting default provider-independent **Passive** check pauses across any hosting platform plus opt-in **Render API** service suspension/resumption (`RENDER_API_KEY` server-only, durable action queue, verified `GET` state transitions, and safe recovery), with global concurrency limits (`max_concurrent_sleeping = 1`), automatic nighttime staggering, warm-up grace windows (`active` -> `suspending` -> `sleeping` -> `resuming` -> `warming_up` -> `active`), and coverage denominator exclusions.
- **24h / 7d / 30d Analytics & Sanitized Public Status API**: SQL-side availability, latency, and monitoring coverage rollups, plus `GET /api/public/v1/status` exposing only explicitly published projects and components.
- **Operational Health Probes**: Public liveness (`/api/health/live`), sanitized readiness (`/api/health/ready`), and owner/cron-authenticated diagnostics (`/api/health`).

---

## Technology Stack

| Layer | Technology |
| --- | --- |
| **Framework & Runtime** | Next.js 16 App Router, React 19, TypeScript, Node.js runtime |
| **UI & Visualization** | Tailwind CSS v4, Radix UI / shadcn/ui, Lucide Icons, Recharts, Motion, Sonner |
| **Database & RPCs** | Supabase PostgreSQL (`supabase/migrations/0001..0007`) with Row Level Security (RLS) |
| **Authentication** | Supabase Auth (`@supabase/ssr`, `@supabase/supabase-js`) bound to single `OWNER_EMAIL` |
| **Scheduler & Secrets** | Supabase `pg_cron`, `pg_net`, and Supabase Vault |
| **Email Delivery** | Resend SDK with transactional outbox & idempotency keys |
| **Validation & Testing** | Zod, Vitest, ESLint, Bun (`bun.lock`) |
| **Deployment** | Vercel |

---

## Architecture & System Flows

### 1. Overall System Architecture

PulseWatch keeps all domain logic inside a single Next.js modular monolith (`src/server/`), using Supabase and Resend strictly as infrastructure providers.

```mermaid
flowchart LR
  Owner["Owner Browser"] -->|"HTTPS + Supabase Session"| NextApp["Next.js 16 App Router (Vercel)"]
  Portfolio["Portfolio / External Consumer"] -->|"GET /api/public/v1/status"| NextApp

  subgraph Supabase["Supabase Platform"]
    Auth["Supabase Auth (Single Owner)"]
    Vault["Supabase Vault (Cron Secret & Base URL)"]
    Cron["pg_cron + pg_net (* * * * *)"]
    PG["PostgreSQL + RLS + Atomic RPCs"]
  end

  Cron -->|"Reads Secrets"| Vault
  Cron -->|"POST /api/internal/monitor/run (Bearer)"| NextApp

  NextApp -->|"Verify Owner Session"| Auth
  NextApp -->|"SUPABASE_SECRET_KEY (Server-Only)"| PG
  NextApp -->|"SSRF-Pinned HTTP(S) Checks"| Targets["Monitored Endpoints (Frontends, APIs, Health)"]
  NextApp -->|"Transactional Outbox Dispatch"| Resend["Resend Email API"]
  Resend -->|"Incident / Recovery / Deploy Alerts"| Owner
```

### 2. Monitoring Lifecycle

Every minute, the internal runner coordinates service sleep windows, acquires execution leases, validates target URLs at connection time, and persists check results and state transitions atomically in PostgreSQL.

```mermaid
flowchart TD
  Trigger["pg_cron + pg_net -> POST /api/internal/monitor/run"] --> AuthCheck["Validate MONITOR_CRON_SECRET & Rate Guard"]
  AuthCheck --> GlobalLease["Acquire Global Runner Lease"]
  GlobalLease -->|"Lease Held"| SkipRun["Record / Return Skipped Run"]
  GlobalLease -->|"Acquired"| SleepSync["processServiceSleepLifecycle()"]
  SleepSync --> SelectDue["Select Due Active Monitors (Not Sleeping)"]
  SelectDue --> BatchLoop["Bounded Batch (<=25) & Concurrency (<=10)"]
  BatchLoop --> MonLease["Acquire Per-Monitor Lease"]
  MonLease --> UrlSafe["SSRF Check + DNS Pinning + Redirect Revalidation"]
  UrlSafe --> HttpCheck["HTTP Check (no-store, Abort Timeout, Monotonic Clock)"]
  HttpCheck --> AtomicRPC["RPC: apply_monitor_check_atomic()"]
  AtomicRPC --> StateEval["State Transition (operational / degraded / down) + Incident + Outbox"]
  StateEval --> ReleaseMon["Release Per-Monitor Lease"]
  ReleaseMon --> Dispatch["Dispatch Due Outbox Notifications"]
  Dispatch --> ReleaseGlobal["Release Global Lease & Finalize monitoring_runs"]
```

```mermaid
stateDiagram-v2
  [*] --> unknown: New monitor or stale (> 3 x interval)
  unknown --> operational: Pass within slow threshold
  unknown --> degraded: Slow pass or transient failure
  operational --> degraded: Slow response or failure < failure_threshold
  degraded --> operational: Pass resets failure streak
  degraded --> down: Consecutive failures >= failure_threshold (Opens Incident)
  down --> down: Continued failures (No duplicate incident)
  down --> operational: Consecutive successes >= recovery_threshold (Resolves Incident)
  down --> degraded: Recovery streak met, response > slow_threshold_ms
```

### 3. Incident & Notification Outbox Flow

Incidents and notification outbox records are created in the same PostgreSQL transaction so email provider errors never lose an incident or halt monitoring.

```mermaid
sequenceDiagram
  autonumber
  participant Runner as Monitoring Runner
  participant DB as PostgreSQL (RPC + Outbox)
  participant Dispatcher as Outbox Dispatcher
  participant Resend as Resend API

  Runner->>DB: apply_monitor_check_atomic()
  alt Threshold reached (down) or recovery confirmed
    DB->>DB: Open or resolve row in incidents
    DB->>DB: Insert notification_outbox (same transaction, idempotency_key)
  end
  Runner->>Dispatcher: dispatchDueNotifications()
  Dispatcher->>DB: RPC claim_due_notifications() (FOR UPDATE SKIP LOCKED)
  loop For each claimed item
    Dispatcher->>Resend: Send email with Idempotency-Key
    alt Delivery succeeded
      Dispatcher->>DB: Mark sent + store provider_message_id
    else Transient failure (< max attempts)
      Dispatcher->>DB: Requeue pending with exponential backoff
    else Max attempts reached
      Dispatcher->>DB: Mark failed + sanitized last_error
    end
  end
```

### 4. Deployment Tracking & Scheduled Service Sleep Management

Deployment intelligence correlates Vercel/Render releases with incidents, while Scheduled Service Sleep pauses checks passively across any platform or optionally suspends/resumes Render services via server-only `RENDER_API_KEY`.

```mermaid
flowchart LR
  subgraph Deployments["Deployment Tracking (Vercel & Render)"]
    Bind["Project Bindings (deployment_integrations)"] --> Sync["Monotonic Status Ingestion"]
    Sync --> DeployRows["deployments Table"]
    DeployRows --> IncidentCorr["Incident Detail Timing Correlation"]
    DeployRows --> DeployAlerts["deployment_failed / succeeded / canceled Outbox"]
  end

  subgraph Sleep["Scheduled Service Sleep (Passive + Opt-In Render API)"]
    Sched["service_sleep_schedules (passive / render_api)"] --> Coord["Sleep Coordinator (max_concurrent_sleeping = 1)"]
    Coord -->|"Render API Mode"| Queue["service_sleep_provider_actions (suspend/resume + GET verify)"]
    Coord -->|"Passive / Verified Suspend"| Sleeping["Monitor: sleeping (Checks Suppressed, Stale Excluded)"]
    Sleeping -->|"Window Ends / Confirmed Resume"| Warmup["Monitor: warming_up (Cold-Start Errors Non-Fatal)"]
    Warmup -->|"now >= warmup_until"| Active["Monitor: active (Normal Monitoring Resumed)"]
    Sleeping --> Coverage["24h/7d/30d Coverage Denominator Excludes Planned Sleep"]
  end
```

### 5. Database Relationships & Security Boundaries

All tables live in `public` with Row Level Security (RLS) enforced against `owner_access_control` (`OWNER_EMAIL`), while background jobs use server-only `SUPABASE_SECRET_KEY` and sanitized projections.

```mermaid
erDiagram
  owner_access_control ||--o{ projects : "RLS single-owner"
  projects ||--o{ monitors : contains
  projects ||--o{ deployment_integrations : binds
  projects ||--o{ maintenance_windows : schedules
  projects ||--o{ service_sleep_schedules : configures
  monitors ||--o{ monitor_checks : records
  monitors ||--o{ incidents : opens
  monitors }o--o{ service_sleep_schedules : "service_sleep_schedule_monitors"
  monitoring_runs ||--o{ monitor_checks : tracks
  incidents ||--o{ notification_outbox : enqueues
  deployment_integrations ||--o{ deployments : ingests
  deployments ||--o{ notification_outbox : notifies
  service_sleep_schedules ||--o{ service_sleep_occurrences : materializes
  service_sleep_schedules ||--o{ service_sleep_lifecycle_events : audits
```

| Boundary | Enforcement Mechanism |
| --- | --- |
| **Dashboard & Mutations** | Supabase Auth session verified against `OWNER_EMAIL` + PostgreSQL RLS (`owner_access_control`) |
| **Internal Cron Trigger** | `POST /api/internal/monitor/run` requires `Authorization: Bearer $MONITOR_CRON_SECRET` stored in Supabase Vault, timing-safe comparison, payload rejection (`> 256` bytes), and database leases |
| **Outbound HTTP Checks** | `src/server/monitoring/url-safety.ts` blocks non-HTTP(S), URL credentials, localhost, loopback, private/link-local/multicast/metadata IPs (IPv4/IPv6), pins DNS-resolved IPs, and revalidates every redirect hop |
| **Server-Only Secrets** | `SUPABASE_SECRET_KEY`, `MONITOR_CRON_SECRET`, `RESEND_API_KEY`, and `RENDER_API_KEY` are never prefixed with `NEXT_PUBLIC_`, never stored in PostgreSQL, and never serialized to client bundles |
| **Public Status API** | `GET /api/public/v1/status` returns only explicitly published projects/components (`is_public = true`) and strips URLs, credentials, owner identity, and raw errors |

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

Copy `.env.example` to `.env.local` and fill in your values:

```bash
cp .env.example .env.local
```

| Variable | Visibility | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase publishable/anon key for browser-safe auth flows |
| `SUPABASE_SECRET_KEY` | Server-only | Canonical server-only Supabase secret key for monitoring & RPCs (`SUPABASE_SERVICE_ROLE_KEY` supported temporarily as a deprecated fallback) |
| `OWNER_EMAIL` | Server-only | Authorized single-owner confirmed email (matches Supabase Auth user + `owner_access_control`) |
| `APP_BASE_URL` | Server-only | Canonical public HTTPS URL (required in production) used in email alert links & canonical metadata |
| `MONITOR_CRON_SECRET` | Server-only | High-entropy secret (`openssl rand -hex 32`, min 16 chars) required in production when scheduling is enabled |
| `ENABLE_SCHEDULED_MONITORING` | Server-only | Set to `false` only to intentionally disable `POST /api/internal/monitor/run` (default: `true`) |
| `RESEND_API_KEY` | Server-only | Resend API key for outage, recovery, deployment, and test emails |
| `ALERT_FROM_EMAIL` | Server-only | Verified sender address in Resend |
| `ADMIN_ALERT_EMAIL` | Server-only | Default alert recipient email (falls back to `OWNER_EMAIL` when omitted) |
| `RENDER_API_KEY` | Server-only | Optional Render API token used solely server-side when opting into Render suspend/resume sleep schedules |

### 3. Apply Supabase PostgreSQL migrations

Execute the sequential SQL migrations in order in the **Supabase SQL Editor** (or via `supabase db push`):

1. [`supabase/migrations/202611280001_initial_schema.sql`](./supabase/migrations/202611280001_initial_schema.sql)
2. [`supabase/migrations/202611280002_rpc_and_rls.sql`](./supabase/migrations/202611280002_rpc_and_rls.sql)
3. [`supabase/migrations/202611280003_hardening_rpc_analytics_rls.sql`](./supabase/migrations/202611280003_hardening_rpc_analytics_rls.sql)
4. [`supabase/migrations/202611290004_deployments_maintenance_organization.sql`](./supabase/migrations/202611290004_deployments_maintenance_organization.sql)
5. [`supabase/migrations/202612060005_service_sleep_management.sql`](./supabase/migrations/202612060005_service_sleep_management.sql)
6. [`supabase/migrations/202612060006_generalize_sleep_scheduling.sql`](./supabase/migrations/202612060006_generalize_sleep_scheduling.sql)
7. [`supabase/migrations/202612120007_render_api_sleep_management.sql`](./supabase/migrations/202612120007_render_api_sleep_management.sql)

Then configure your single-owner account in **Supabase Auth → Users** using the exact email in `OWNER_EMAIL`, confirm the email, and disable public sign-ups in **Supabase Auth → Providers / Settings**.

### 4. Start the development server

```bash
bun run dev
```

Open `http://localhost:3000`. If Supabase environment variables or migrations are not ready yet, PulseWatch automatically routes to `/setup` (the Infrastructure Preflight Console).

---

## Production Deployment (Vercel + Supabase Cron)

1. Push the repository to GitHub and import it in **Vercel** (standard Next.js preset).
2. Add all required production environment variables from `.env.example` in Vercel Project Settings (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `OWNER_EMAIL`, `APP_BASE_URL`, `MONITOR_CRON_SECRET`, and Resend variables). Keep server secrets strictly non-public.
3. Deploy and verify the health probes:
   - `GET https://<your-domain>/api/health/live` returns `200`
   - `GET https://<your-domain>/api/health/ready` returns `200` with `{ "ready": true, "status": "ready" }`
4. Open the **Supabase SQL Editor** and follow [`supabase/cron_setup.sql`](./supabase/cron_setup.sql):
   - Enable `pg_cron` and `pg_net`.
   - Upsert your `OWNER_EMAIL` into `public.owner_access_control`.
   - Upsert `pulsewatch_app_base_url` and `pulsewatch_monitor_cron_secret` in Supabase Vault.
   - Run the idempotent `$do$` scheduling block to register `pulsewatch-monitor-every-minute` (`* * * * *`) calling `POST /api/internal/monitor/run`.
   - Optionally enable the daily 30-day `monitor_checks` retention cleanup job (`pulsewatch-prune-old-checks`).
   - Run the verification queries against `cron.job`, `cron.job_run_details`, `net._http_response`, and `public.monitoring_runs`.
5. Verify authenticated `GET https://<your-domain>/api/health` (using an owner session cookie or `Authorization: Bearer $MONITOR_CRON_SECRET`) reports `scheduler.status: "healthy"` after a real cron run completes, and send a live test email from `/settings` to verify Resend delivery.

---

## Indexing & Privacy Policy

PulseWatch is a private, single-owner monitoring dashboard:

- Private routes (`/dashboard`, `/projects`, `/deployments`, `/scheduling`, `/incidents`, `/settings`, `/setup`, `/login`) and internal/health APIs are excluded from `robots.txt`, omitted from `sitemap.xml`, and configured with `noindex, nofollow`.
- Only `GET /api/public/v1/status` is intentionally public, returning sanitized status summaries for explicitly published projects and components.

---

## Verification Commands

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```
