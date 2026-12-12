# PulseWatch — Master Plan

> **Status:** Authoritative project specification  
> **Version:** 1.0  
> **Last updated:** 2026-11-28  
> **Working name:** PulseWatch (the product name may change without changing the architecture)

This document is the source of truth for product scope, architecture, engineering decisions, and delivery priorities. Every human or AI agent working on PulseWatch must read this document before making changes.

---

## 0. Agent entry point and authority

### Mandatory context

Before planning, coding, reviewing, refactoring, or changing configuration, an agent must:

1. Read this complete `MASTER_PLAN.md`.
2. Read the repository's `AGENTS.md` and any more-specific agent instructions.
3. Inspect the existing code, package scripts, dependencies, migrations, and deployment configuration before proposing changes.
4. Identify which phase and acceptance criteria the requested task belongs to.
5. Preserve the established architecture unless the project owner explicitly approves an Architecture Decision Record (ADR) that changes it.

### Decision hierarchy

When information conflicts, use this order:

1. The project owner's latest explicit instruction.
2. This `MASTER_PLAN.md` and approved ADRs.
3. Existing implementation and established repository conventions.
4. An agent's own preference or assumptions.

An agent must not silently change a technology, data contract, security rule, status definition, or product requirement. If a necessary change is not covered here, propose the smallest reasonable decision, explain its impact, and record it in an ADR or an approved update to this document.

### Required agent behavior

- Do not implement future-phase features unless the task explicitly requests them.
- Do not replace working architecture merely because another stack is familiar or fashionable.
- Do not introduce a separate application backend, microservice, worker process, Redis, or message broker for the initial product.
- Do not invent environment variables, provider capabilities, or package APIs. Verify them against current official documentation and the installed package version.
- Do not weaken security controls to make a demo work.
- Do not leave mock data, fake uptime values, placeholder success states, or nonfunctional controls in production paths.
- Do not claim a feature is complete unless its acceptance criteria and tests pass.
- Keep this plan accurate. When an approved decision changes, update the plan and the relevant tests in the same change.

---

## 1. Product definition

### 1.1 Product vision

PulseWatch is a private, single-owner uptime and availability monitoring platform for the project owner's deployed applications. It continuously checks each project's frontend and backend endpoints, records response and availability history, detects incidents, sends email alerts, and exposes a carefully limited public status API for future portfolio integration.

The initial use case is monitoring a personal portfolio of deployed projects, including applications such as ForgeLAB, Gebeya, Kasina, and SocialHub. These are examples, not hardcoded product dependencies. Projects and monitors must be manageable through the dashboard.

### 1.2 Primary problem

Some hosted application backends become idle or suspended when they receive little organic traffic. The owner needs a reliable way to:

- Check whether deployed frontends and backends are reachable.
- Measure basic response time and HTTP health.
- Detect an outage without manually visiting each project.
- Receive one actionable email when a failure is confirmed and another when the service recovers.
- Inspect previous checks and incidents.
- Later display trustworthy project status on a developer portfolio.

Monitoring requests may incidentally wake some sleeping services, but PulseWatch must **not promise that a request prevents hosting-provider suspension**. Host behavior is provider-specific. A successful check means only that the configured endpoint passed the configured test at that time.

### 1.3 Product principles

1. **Next.js-only application backend:** all application and domain logic lives in the Next.js codebase.
2. **Scheduled, server-side execution:** checks run without a browser session or dashboard visitor.
3. **Conservative status reporting:** stale or missing monitoring data must never be represented as healthy.
4. **Low-noise alerting:** alert on meaningful state transitions, not every failed request.
5. **Durable records:** checks, incidents, and notification attempts are stored, not held only in process memory.
6. **Security before convenience:** private dashboard access, secret handling, and SSRF protections are mandatory.
7. **Modular monolith:** keep one deployable Next.js application with clear internal modules; do not split into services prematurely.
8. **Public by explicit choice:** no project or component is public unless the owner enables public visibility.

---

## 2. Scope and non-goals

### 2.1 MVP — required

The first production-capable release must include:

- Private dashboard authentication for one owner.
- Project create, edit, archive, and delete operations.
- Multiple monitors per project.
- Frontend, backend/API, and health-endpoint monitor types.
- HTTP GET monitoring, with HEAD available only where it is genuinely useful and tested.
- One-minute default monitoring interval.
- Per-monitor timeout and expected HTTP status configuration.
- Response-time measurement.
- Persisted monitoring results.
- Operational, degraded, down, and unknown states.
- Consecutive-failure and consecutive-recovery thresholds.
- Incident creation, one open incident per affected monitor, and recovery tracking.
- Email alerts for confirmed incidents and recovery.
- Durable retry of failed email deliveries.
- Dashboard overview, project detail, monitor detail, incident history, and settings.
- A versioned, read-only public status API that exposes only explicitly public information.
- Basic uptime and response-time summaries.
- Secure scheduled execution through a managed scheduler calling a protected Next.js route.
- Automated tests for the state machine, URL safety, and critical data transitions.

### 2.2 Later releases — not MVP blockers

- Public status-page website with custom branding.
- Portfolio embed/widget and more advanced portfolio integration.
- Telegram, Discord, or other notification providers.
- Maintenance windows and scheduled maintenance announcements.
- SSL certificate expiration monitoring.
- Domain expiration monitoring.
- Regional or multi-location checks.
- Custom request headers or authenticated endpoint checks, after secure secret storage is designed.
- Advanced content assertions and JSONPath assertions.
- Service dependency maps.
- Team accounts and multi-tenancy.
- Exportable reports and long-term analytics.
- Optional external monitor of PulseWatch itself.

### 2.3 Explicit non-goals for the initial architecture

- Building a general-purpose commercial monitoring SaaS.
- Replacing the hosting provider's health checks or infrastructure monitoring.
- Browser automation, synthetic user journeys, load testing, or distributed tracing.
- Monitoring arbitrary internal/private network resources.
- Running a separate Express, Fastify, Go, Python, or other application backend.
- Maintaining a self-hosted always-on worker on the owner's laptop.
- Depending on dashboard polling to initiate checks.
- Guaranteeing that monitored hosts will not suspend or throttle their services.

---

## 3. Fixed architecture decisions

These are the default decisions. They should not be revisited without a concrete requirement and an approved ADR.

| Area | Decision | Responsibility |
|---|---|---|
| Application | Next.js App Router + TypeScript | UI, route handlers, domain logic, monitoring execution |
| Runtime | Node.js runtime for server-side monitoring | HTTP checks, database access, email integration |
| Styling | Tailwind CSS + shadcn/ui | Dashboard interface and reusable components |
| Database | Supabase PostgreSQL | Durable application and monitoring data |
| Database access | Server-only data-access/repository layer; use the project's selected typed ORM or Supabase server client consistently | Queries and transactions |
| Authentication | Supabase Auth, single-owner access | Private dashboard login/session |
| Scheduler | Supabase Cron (`pg_cron`) with `pg_net` HTTP invocation | Trigger the Next.js monitoring route every minute |
| Email | Resend | Incident and recovery messages |
| Charts | Recharts or an equivalent already approved in the repository | Uptime and latency visualizations |
| Hosting | Vercel for the Next.js application | Application deployment |
| Validation | Zod or an already established equivalent | Request, form, and configuration validation |
| Testing | Unit + integration + end-to-end tests | Reliability and regression protection |

### 3.1 Meaning of “Next.js-only”

“Next.js-only” means there is one application codebase and one application backend: Next.js. It does **not** mean that the project must implement its own database server, cron scheduler, or email delivery infrastructure.

Supabase and Resend are infrastructure providers. They must not contain the product's main business logic. Monitoring decisions, state transitions, authorization rules, notification orchestration, public API shaping, and application behavior belong in TypeScript modules within the Next.js repository.

### 3.2 Scheduler decision

Supabase Cron is the primary scheduler because it can run recurring jobs at minute-level or finer intervals and can invoke HTTP endpoints using `pg_net`. It runs independently of the Next.js process and user traffic.

The scheduled job must call the protected Next.js route:

`POST /api/internal/monitor/run`

The intended schedule is once per minute (`* * * * *`). The scheduler must send a server-side secret in an authorization header. Store the secret in a secure secret store such as Supabase Vault or the scheduler's supported secret configuration. Never commit it to a migration, source file, or repository.

The Next.js endpoint performs the checks. The scheduler does not implement monitoring rules or incident logic.

A different scheduler may be considered only if the project owner approves an ADR. Before changing providers, verify current schedule precision, retry behavior, request timeouts, plan restrictions, and deployment runtime limits against official provider documentation.

### 3.3 Modular monolith rule

The application must remain a modular monolith. Keep clear boundaries between:

- Presentation/UI.
- Authentication and authorization.
- Project management.
- Monitor configuration.
- Check execution.
- Status/incident state machine.
- Notification outbox and delivery.
- Public status API.
- Persistence and migrations.

A module boundary is not a separate service. Do not introduce service-to-service networking for internal application features.

---

## 4. Core domain concepts

### 4.1 Project

A project represents one deployed application, such as ForgeLAB or Gebeya. A project can have multiple monitors. It has a stable slug for dashboard routing and public status references.

Project-level visibility is private by default. Public status exposure requires explicit opt-in.

### 4.2 Monitor

A monitor represents one endpoint or component belonging to a project. Examples:

- Frontend: `https://example.com`
- Backend API: `https://api.example.com`
- Health endpoint: `https://api.example.com/health`

A monitor owns its URL, HTTP method, interval, timeout, expected response rules, latency threshold, failure threshold, recovery threshold, current status, and check schedule.

Monitors are independent. A frontend can be operational while its backend is down.

### 4.3 Check

A check is one attempt to evaluate one monitor at one scheduled time. Every completed attempt must produce a durable result, including failed attempts and timeouts. A check result must include timing, HTTP status when available, outcome classification, and a sanitized error summary when it fails.

### 4.4 Incident

An incident represents a confirmed period of unavailability for one monitor. A transient failure below the configured threshold is not an incident. A monitor can have at most one unresolved incident at a time.

### 4.5 Notification event

A notification event is a durable request to send a message for a meaningful state transition, such as incident opened or incident resolved. It is persisted before delivery so provider failures do not erase alerts.

---

## 5. Status model and state machine

### 5.1 Allowed monitor states

| State | Meaning |
|---|---|
| `unknown` | No valid check exists yet, or the latest result is too old to trust |
| `operational` | The endpoint passed its configured availability checks and is within its latency threshold |
| `degraded` | The endpoint is responding slowly or has a transient failure that has not yet met the down threshold |
| `down` | The endpoint has met its consecutive-failure threshold |

Do not introduce alternative status strings in UI, API responses, or database values without updating this section and the tests.

### 5.2 Initial defaults

Defaults must be configurable per monitor where appropriate:

| Setting | Default |
|---|---:|
| Monitoring interval | 60 seconds |
| Request timeout | 10,000 ms |
| Maximum configurable timeout | 20,000 ms for MVP |
| Slow-response threshold | 2,000 ms |
| Consecutive failures to confirm down | 3 |
| Consecutive successes to confirm recovery | 2 |
| Stale threshold | 3 × configured interval |
| HTTP method | GET |
| Expected status | Any 2xx response |
| Redirect behavior | Do not blindly follow redirects; any allowed redirect hop must be revalidated for destination safety |

The values above are product defaults, not universal reliability guarantees. Expose them in monitor settings only where the MVP requires configuration.

### 5.3 State transition rules

1. A new monitor begins as `unknown`.
2. A successful response with an acceptable status and valid configured assertion resets its failure streak.
3. A successful response above the slow-response threshold is `degraded`; a successful response within the threshold is eligible for `operational`.
4. A failed check increments the consecutive-failure count. Before the down threshold is reached, the monitor is `degraded` rather than immediately `down`.
5. When the failure threshold is reached, transition to `down` and open an incident if one is not already open.
6. The incident's `started_at` should represent the first failure in the confirmed consecutive-failure streak; `detected_at` represents when the threshold was reached.
7. When a down monitor starts succeeding, do not resolve the incident after the first successful check. Require the configured recovery streak (default two consecutive successes).
8. When recovery is confirmed, close the incident, transition to `operational` or `degraded` based on latency, and enqueue one recovery notification.
9. A monitor with no recent check must become effectively `unknown`, even if its last stored status was `operational`.
10. A scheduler or monitoring-engine failure must not be written as a successful target check.

State transition logic must live in one tested domain module or one equivalent transactional database operation. It must not be separately reimplemented in the UI, public API, and cron route.

### 5.4 Project-level status aggregation

Project status is derived from its active monitors. Do not maintain a manually editable project status.

Use conservative aggregation:

- `down` if any active monitor is `down`.
- `degraded` if none is down and at least one is `degraded` or `unknown`.
- `operational` only when at least one active monitor exists and every active monitor is `operational`.
- `unknown` when the project has no active monitors or no trustworthy results.

Public status must use the same aggregation logic as the private dashboard.

### 5.5 Freshness and scheduler gaps

The system must compute freshness using the most recent completed check and the monitor interval. A result older than three intervals is stale and must be represented as `unknown` until new evidence arrives.

A missing check is a monitoring-data gap, not evidence that the target is healthy. The dashboard should display the time of the last completed check and distinguish a target outage from a stale monitoring pipeline wherever possible.

### 5.6 Scheduled Service Sleep & Warm-Up Grace Lifecycle

PulseWatch supports durable **Scheduled Service Sleep Management** (distinct from Maintenance Windows) with two execution modes:

- **Passive Mode (Default, Provider-Independent):** Stops sending health checks to targeted monitors during quiet hours across any hosting platform (Render, Fly.io, Railway, Cloud Run, Vercel, or custom servers) without requiring provider API keys or OAuth. Because external user/webhook traffic is outside PulseWatch control, host idle spin-down is not guaranteed if real traffic continues.
- **Render API Mode (Opt-In for Render Services):** Calls the official Render REST API (`POST /v1/services/{id}/suspend`, `POST /v1/services/{id}/resume`, verified via `GET /v1/services/{id}`) using a strictly server-only `RENDER_API_KEY`. Selected monitors are validated against the bound active Render integration so unrelated frontends or non-Render targets cannot be suspended accidentally.
- **Separation from Maintenance Windows:** Maintenance Windows keep active monitoring checks running and suppress outage alert emails; Scheduled Service Sleep stops sending scheduled checks altogether during the configured sleep window.
- **States:** `active` -> (`suspending` ->) `sleeping` -> (`resuming` ->) `warming_up` -> `active`. Render API schedules never enter `sleeping` or `warming_up` from an HTTP `202` alone—an explicit `GET /v1/services/{id}` verification confirms `suspended` / `not_suspended` first.
- **Sleeping & Transitioning monitors:** Evaluated conservatively as `unknown` with `is_stale = false`, suppressed from scheduled cron checks, excluded from stale-monitor watchdog warnings, and excluded from falsely degrading mixed awake/sleeping projects.
- **Warm-up Grace Window:** Upon sleep completion or confirmed Emergency Resume, monitoring checks resume immediately under a configurable `warmup_grace_seconds` deadline (`warmup_until`). Cold-start errors within `[sleep_ended_at, warmup_until)` record diagnostic check rows without opening outage incidents or incrementing failure streaks toward false outages. Normal outage detection resumes once `now >= warmup_until`.

---

## 6. Monitoring execution design

### 6.1 Scheduled execution flow

Each scheduler invocation follows this flow:

1. Validate the internal scheduler secret.
2. Acquire a database-backed execution lease. If another run owns a valid lease, exit safely without starting a duplicate run.
3. Create a `monitoring_runs` record with a unique run ID.
4. Select active monitors whose `next_check_at` is due, ordered by oldest due time.
5. Process a bounded batch using controlled concurrency.
6. Execute each HTTP check with an explicit timeout and safe redirect policy.
7. Persist the check and apply the state transition atomically or through a transactionally safe operation.
8. Create incident and notification-outbox events only for real state transitions.
9. Attempt delivery of due notification-outbox items with retry limits/backoff.
10. Update monitor scheduling fields and the monitoring run summary.
11. Release the execution lease in a `finally` path.

A failed target request must not abort checks for unrelated monitors. A failed database write or corrupted run state must be logged as an engine error and must not be represented as a target result.

### 6.2 Execution limits

Initial operating assumptions:

- Expected early scale: personal portfolio with approximately 5–20 projects and 10–40 monitors.
- Default batch target: up to 25 due monitors per invocation.
- Default concurrency: up to 10 simultaneous outbound checks.
- Default timeout: 10 seconds per outbound request.
- The route must have an explicit execution budget compatible with the actual deployment provider's current function duration limits.
- Work that cannot fit in the execution budget remains due and is prioritized on the next invocation.
- Do not start more checks than the route can reasonably finish.

These are initial capacity settings, not hard-coded product limits. Tune them using observed run duration and provider limits. Add load tests before increasing them substantially.

### 6.3 Duplicate and overlapping execution protection

A cron invocation may be duplicated, delayed, or overlap with a previous invocation. The system must be safe under these conditions.

Use a database-backed lease/lock with:

- A stable lock key for the monitoring runner.
- An owner/run identifier.
- An expiration time so a crashed invocation cannot lock the system forever.
- Atomic acquisition and release.
- A lease duration longer than normal execution but bounded by the actual function limit.

Also make check persistence idempotent. A unique key based on monitor and scheduled check slot (or an equivalent design) must prevent duplicate result rows for the same scheduled attempt.

### 6.4 HTTP check behavior

For each check:

- Use the configured HTTP method.
- Disable framework or fetch caching (`no-store`).
- Measure elapsed time with a monotonic clock.
- Apply an abort timeout.
- Validate the response status against the monitor's expected status configuration.
- Optionally inspect a strictly size-limited response body for a configured plain-text assertion.
- Do not download large response bodies or media files.
- Do not store complete response bodies.
- Do not log authorization headers, cookies, query-string secrets, or response bodies.
- Classify timeout, DNS, TLS, connection, HTTP-status, content-mismatch, redirect, and internal-monitor errors separately where practical.

Use a bounded response read. If response-body assertions are implemented, cap bytes read and use simple substring matching for MVP; do not evaluate arbitrary user-supplied regular expressions.

### 6.5 Redirect behavior

Redirects must not bypass URL safety checks. The default should be conservative. If redirects are supported, process them with a small maximum hop count and revalidate every destination before connecting. Do not rely on an HTTP client's automatic redirect behavior unless it is proven to enforce the same destination rules on every hop.

### 6.6 Manual checks

The owner must be able to request a manual check from the dashboard. Manual checks use the same validation and check-execution service as scheduled checks, but require an authenticated owner session and are rate-limited. Manual checks must not bypass URL security or create duplicate incidents/notifications for an already-open incident.

### 6.7 Scheduled Service Sleep Coordination

Before selecting due monitors on each one-minute cron invocation, the runner executes `processServiceSleepLifecycle` (`src/server/scheduling/lifecycle.ts`) using persisted schedules, occurrences, and the global coordinator configuration (`sleep_coordinator_settings`):

1. **Global Concurrency Limit:** Defaults to `max_concurrent_sleeping = 1` (configurable `1..20`) so services never enter sleep windows simultaneously unless explicitly raised.
2. **Automatic Nighttime Staggering:** Schedules in `automatic` mode receive conflict-free slots inside configurable quiet hours (default `23:00`–`07:00`) using the user's IANA timezone, accounting for custom schedules already placed across a 7-day horizon.
3. **Recurrence & DST Handling:** Supports `daily`, `weekly`, `monthly` (clamping days `29..31` to shorter months), and `one_time` windows, evaluating calendar wall times through `Intl.DateTimeFormat` (`src/server/scheduling/timezone.ts`).
4. **Atomic & Idempotent Occurrences:** Sleep window entry creates one idempotent row in `service_sleep_occurrences` keyed by `(schedule_id, idempotency_key)` and emits an audit row in `service_sleep_lifecycle_events`. Runtime concurrency saturation logs a single `skipped_conflict` occurrence per window instead of triggering simultaneous sleeps.

---

## 7. Security requirements

Security requirements apply to every phase; they are not optional polishing tasks.

### 7.1 Authentication and authorization

- The dashboard is private and requires authentication.
- MVP is single-owner. Do not add public registration or multi-tenancy.
- Only the configured owner may create, edit, pause, or delete projects and monitors, view private incident details, or change alert settings.
- Use server-side authorization checks for every mutation and private read path. Hiding UI controls is not authorization.
- Use Supabase Auth session handling appropriate for Next.js server components and route handlers.
- Enforce database Row Level Security (RLS) for browser/user-context access.
- Keep service-role database access server-only and use it only for trusted internal jobs where required.

### 7.2 Internal scheduler route

`POST /api/internal/monitor/run` is not a public trigger.

- Require a high-entropy secret.
- Compare secrets safely and reject missing/invalid values.
- Do not accept an owner-controlled job payload that can override monitor URLs or state thresholds.
- Do not return secrets or internal diagnostic details in responses.
- Rate-limit or otherwise protect the route in addition to secret authentication where practical.
- Ensure the secret is not exposed through client bundles, logs, analytics, or public API responses.

### 7.3 SSRF and outbound URL validation

The monitoring engine makes server-side requests to stored URLs. This creates a Server-Side Request Forgery (SSRF) risk.

At monitor creation/update and again before execution:

- Permit only `http:` and `https:` URLs.
- Reject URL user-info credentials (username/password embedded in URLs).
- Reject localhost names and loopback addresses.
- Reject private, link-local, multicast, reserved, and cloud metadata destinations for IPv4 and IPv6.
- Normalize IPv4, IPv6, IPv4-mapped IPv6, and other relevant representations before comparing addresses.
- Resolve hostnames and verify that resolved addresses are permitted public destinations.
- Defend against DNS rebinding by ensuring the actual outbound connection uses a validated destination address, or use a vetted outbound-request mechanism that provides equivalent protection. A hostname-only pre-check is insufficient.
- Revalidate every redirect destination.
- Apply the same protections to manual checks and scheduled checks.
- Never allow a monitor to reach the platform's database, internal services, localhost, or cloud metadata endpoints.

If the chosen runtime or HTTP client cannot reliably enforce connection-time destination validation, do not claim the SSRF defense is complete. Choose a safer implementation or constrain MVP monitoring to a vetted public-host policy until connection pinning is in place.

### 7.4 Secrets and sensitive data

- Keep service-role keys, Resend API keys, cron secrets, and other credentials in server-only environment variables or a managed secret store.
- Never prefix server secrets with `NEXT_PUBLIC_`.
- Never commit `.env` files containing real secrets.
- Do not store arbitrary credentials in monitor configuration in MVP.
- If authenticated monitors are added later, design encryption, access control, redaction, rotation, and secret injection before implementing them.
- Sanitize error messages and redact tokens, cookies, credentials, and query-string values.

### 7.5 Public API data minimization

The public status API may expose only:

- Public project name and slug.
- Public project/component state.
- Public component display name and type.
- Carefully selected uptime summaries.
- Optional response-time summaries.
- Last updated timestamp.

It must not expose:

- Private project names or components.
- Full monitor URLs or private hostnames.
- Query strings, request headers, credentials, or API keys.
- Raw internal exceptions, stack traces, IP addresses, or detailed failure diagnostics.
- Owner email or account information.

---

## 8. Data model

The following is the logical data model. Agents may refine column names or indexes during implementation, but must preserve the relationships and guarantees. All primary keys should use UUIDs unless the existing repository has a well-justified convention. Use UTC timestamps in storage.

### 8.1 `projects`

Purpose: registered applications.

Suggested fields:

- `id`
- `name`
- `slug` (unique)
- `description` (nullable)
- `is_public` (default false)
- `sort_order`
- `created_at`, `updated_at`
- `archived_at` (nullable, if soft archive is implemented)

### 8.2 `monitors`

Purpose: independently monitored application components.

Suggested fields:

- `id`
- `project_id` (foreign key)
- `name`
- `type` (`frontend`, `backend`, `health`, or `custom`)
- `target_url`
- `http_method`
- `expected_status_codes` (default 2xx semantics)
- `expected_body_text` (nullable, size-limited; no arbitrary regex)
- `interval_seconds` (default 60)
- `timeout_ms` (default 10000)
- `slow_threshold_ms` (default 2000)
- `failure_threshold` (default 3)
- `recovery_threshold` (default 2)
- `is_active`
- `is_public` or equivalent component-level publication flag
- `current_status`
- `consecutive_failures`
- `consecutive_successes`
- `last_checked_at` (nullable)
- `next_check_at`
- `created_at`, `updated_at`

Do not store computed project aggregate status as an independently editable value.

### 8.3 `monitor_checks`

Purpose: durable history of every executed check.

Suggested fields:

- `id`
- `monitor_id`
- `run_id`
- `scheduled_for`
- `started_at`, `completed_at`
- `outcome` (`success`, `slow`, `failure`, `timeout`, or another documented normalized result)
- `http_status` (nullable)
- `response_time_ms` (nullable)
- `error_code` (nullable)
- `error_summary` (nullable, sanitized)
- `created_at`

Add indexes for monitor/time history and run lookup. Enforce idempotency for the same monitor/check slot.

### 8.4 `incidents`

Purpose: confirmed failure periods.

Suggested fields:

- `id`
- `monitor_id`
- `state` (`open`, `resolved`)
- `started_at` (first failure in confirmed streak)
- `detected_at` (threshold confirmation time)
- `resolved_at` (nullable)
- `reason_code`
- `summary` (sanitized)
- `created_at`, `updated_at`

Enforce at most one open incident per monitor, preferably with a database constraint/index as well as application logic.

### 8.5 `notification_outbox`

Purpose: durable, retryable notification delivery.

Suggested fields:

- `id`
- `incident_id`
- `event_type` (`incident_opened`, `incident_resolved`, or later event types)
- `channel` (MVP: `email`)
- `recipient`
- `idempotency_key` (unique)
- `delivery_status` (`pending`, `sending`, `sent`, `failed`)
- `attempt_count`
- `next_attempt_at`
- `sent_at` (nullable)
- `provider_message_id` (nullable)
- `last_error` (sanitized, nullable)
- `created_at`, `updated_at`

Create the outbox event in the same database transaction as the incident state transition. Email delivery must not be the transaction that determines whether an incident exists.

### 8.6 `monitoring_runs`

Purpose: operational history for the monitoring engine.

Suggested fields:

- `id`
- `started_at`, `finished_at`
- `status` (`running`, `completed`, `partial`, `failed`, `skipped`)
- `monitors_due`, `monitors_processed`, `checks_succeeded`, `checks_failed`
- `error_summary` (sanitized, nullable)

### 8.7 `monitoring_leases` or equivalent lock table

Purpose: prevent overlapping monitoring runs.

Suggested fields:

- Stable lock key.
- Lease owner/run ID.
- Lease expiration timestamp.
- Updated timestamp.

Acquisition must be atomic. An expired lease must be recoverable after a crashed function.

### 8.8 `notification_settings`

Purpose: owner notification preferences.

MVP fields may include:

- Alert recipient email.
- Incident-open notifications enabled.
- Incident-resolved notifications enabled.
- Optional test/verification metadata.
- Updated timestamp.

Avoid adding elaborate multi-user preference models in the single-owner MVP.

### 8.9 Retention and indexes

- Keep detailed monitor checks for an initial 30-day retention window.
- Keep incidents and notification history longer than raw checks; initial target is 12 months or more.
- Make retention configurable before introducing automated deletion.
- Add indexes for `monitor_id + completed_at`, active/due monitors, open incidents, notification retry eligibility, and public project lookup.
- Do not add time-series infrastructure for the initial workload.
- Do not store redundant derived values unless there is a documented performance reason and a clear refresh strategy.

### 8.10 Service Sleep Management tables (Migrations `0005`, `0006` & `202612120007_render_api_sleep_management.sql`)

- `sleep_coordinator_settings`: singleton `'owner'` coordinator configuration (`max_concurrent_sleeping`, quiet hours, `default_timezone`, `default_warmup_grace_seconds`).
- `service_sleep_schedules`: project target (`project_id`), `sleep_mode` (`passive` / `render_api`), optional nullable `deployment_integration_id` (`ON DELETE SET NULL` per Migration 0006; required when `sleep_mode = 'render_api'`), scheduling mode (`automatic` / `custom`), recurrence (`daily` / `weekly` / `monthly` / `one_time`), IANA timezone, duration (`30..1440` minutes), `warmup_grace_seconds`, durable `lifecycle_state` (`active` / `suspending` / `sleeping` / `resuming` / `warming_up`), provider sync snapshot (`last_provider_state`, `last_provider_sync_at`, `last_provider_error`), and conflict warning metadata.
- `service_sleep_schedule_monitors`: many-to-many join mapping each schedule to specific `monitors` owned by `project_id`.
- `service_sleep_occurrences`: idempotent executed, transitioning, skipped, canceled, or emergency-resumed sleep windows (`idempotency_key`, `sleep_mode`, `checks_suppressed_count`, `warmup_ends_at`, optional nullable `deployment_integration_id`).
- `service_sleep_provider_actions` (Migration `0007`): durable, lease-safe (`claim_due_sleep_provider_actions` RPC) queue for Render suspend/resume API calls and state verification (`action_type`, `trigger_source`, `idempotency_key`, `status`, `attempt_count`, `next_attempt_at`, `last_http_status`, `last_provider_state`, `last_suspenders`, `last_error`, `accepted_at`, `confirmed_at`), preserving safe resume actions via `ON DELETE SET NULL` even if a sleeping schedule is deleted.
- `service_sleep_lifecycle_events`: chronological scheduler, Render API, and owner audit log (`schedule_created`, `sleep_started`, `sleep_ended`, `warmup_completed`, `provider_suspend_*`, `provider_resume_*`, `provider_state_reconciled`, `emergency_resumed`, `window_canceled`, `schedule_paused`, `schedule_resumed`, etc.).

---

## 9. Incident and email notification design

### 9.1 Alert conditions

Create an incident and enqueue an alert only when a monitor transitions into confirmed `down` state. Do not send an alert on every failing check.

When an open incident reaches confirmed recovery, close the incident and enqueue exactly one recovery email.

### 9.2 Outbox delivery

The outbox dispatcher runs as part of the scheduled monitoring route after check processing, or through another approved Next.js-triggered execution path. It must:

- Claim pending messages safely so concurrent invocations cannot send the same item simultaneously.
- Use a stable idempotency key.
- Retry transient provider/network errors with exponential backoff and a maximum attempt count.
- Keep permanent failures visible in the dashboard/logs.
- Never roll back a valid incident because email delivery failed.
- Record provider message IDs when available.

A provider timeout can be ambiguous: the provider may have accepted the message even when the client did not receive confirmation. Use provider idempotency support where available and keep application-level duplicate protection. Do not promise exactly-once email delivery unless the provider contract makes that guarantee possible.

### 9.3 Email content

Incident email should include:

- Project and component name.
- Current state.
- Detection time and incident start time.
- Public-safe target label (not necessarily the full URL).
- Failure category and sanitized summary.
- Consecutive failure count.
- Link to the authenticated incident detail page.

Recovery email should include:

- Project and component name.
- Recovery time.
- Incident duration.
- Current state and latest response time when available.
- Link to incident history.

Do not include credentials, full request headers, raw exception stacks, or sensitive query parameters.

### 9.4 Test email

Settings should provide a test-email action. It must report the actual provider result and must not create a fake incident.

---

## 10. Uptime, latency, and history calculations

### 10.1 Availability percentage

For an interval:

`availability = successful availability checks / completed availability checks × 100`

A response that passes the configured availability test but is slow counts as available, while being classified as `degraded` for status display.

A failed check counts as unavailable. Missing checks are not silently counted as successes.

### 10.2 Monitoring coverage

Display coverage/data completeness separately where possible:

`coverage = completed checks / expected checks outside planned sleep × 100`

Merged non-canceled `service_sleep_occurrences` (`sleeping`, `warming_up`, `completed`, `emergency_resumed`) clipped to each reporting window (`24h`, `7d`, `30d`) are subtracted from the window's active elapsed denominator and surfaced separately as `planned_sleep_seconds` / `plannedSleepMinutes`. This ensures intentional service sleep never falsely penalizes Monitoring Coverage or Data Completeness, while preserving unmanipulated Availability over actual executed checks.

This prevents a scheduler outage from making a low-volume history look healthier than it is. If a complete expected-check denominator is not yet implemented, label uptime calculations clearly as being based on recorded checks and expose the last-check timestamp.

### 10.3 Time windows

MVP windows:

- Last 24 hours.
- Last 7 days.
- Last 30 days.

Use UTC for persisted time and calculations. Convert to the user's local timezone only in the UI. Show timezone-aware timestamps consistently.

### 10.4 Response-time statistics

At minimum calculate average and latest response time. Minimum, maximum, and percentile statistics may be added when the query design supports them without excessive cost. Never show a made-up latency value when a measurement is missing.

---

## 11. API contracts

All route handlers must validate inputs, authorize access, and return predictable error formats. The exact JSON schema should be implemented with shared TypeScript types and runtime validation.

### 11.1 Internal scheduler endpoint

`POST /api/internal/monitor/run`

- Authenticated only by the scheduler secret.
- No browser or dashboard session required.
- No caller-supplied monitor URL list or state configuration.
- Returns a compact execution summary: run ID, result, processed count, and skipped reason where applicable.
- Does not reveal stack traces or secrets.

### 11.2 Public status endpoint

`GET /api/public/v1/status`

Returns only explicitly published data. Conceptual response:

```json
{
  "generatedAt": "2026-11-28T08:50:00.000Z",
  "overallStatus": "operational",
  "projects": [
    {
      "slug": "example-project",
      "name": "Example Project",
      "status": "operational",
      "components": [
        {
          "name": "Frontend",
          "type": "frontend",
          "status": "operational",
          "lastCheckedAt": "2026-11-28T08:49:30.000Z"
        }
      ]
    }
  ]
}
```

This is a shape example, not real project data. Do not include exact monitor URLs or private error diagnostics.

Use a short cache policy appropriate to a one-minute check interval, such as a small shared cache with stale-while-revalidate. Ensure the cache cannot expose unpublished projects or stale `operational` status beyond the system's freshness policy. The API should be versioned from the start.

### 11.3 Dashboard operations

Project and monitor CRUD, manual checks, incident views, and notification settings require an authenticated owner session. Prefer Server Actions for form mutations where appropriate and Route Handlers for external/API workflows. Regardless of mechanism, server-side authorization and validation are mandatory.

---

## 12. UI and user experience requirements

The dashboard should be modern, responsive, information-dense without being cluttered, and optimized for quickly answering: “Which project is failing, what part failed, and when did it last work?”

### 12.1 Main dashboard

Required information:

- Overall monitoring state.
- Total projects and active monitors.
- Operational, degraded, down, and unknown counts.
- Active incidents.
- Project list with aggregated status.
- Component-level status and latest response time.
- Last successful/last completed check timestamps.
- Clear stale-data indication.

### 12.2 Project detail

- Project metadata and visibility.
- Each configured monitor and its state.
- Recent response-time trend.
- Recent check history.
- Open and historical incidents.
- Add/edit/pause monitor actions.

### 12.3 Monitor detail

- Current state and last check.
- Endpoint display label; protect sensitive URL details where needed.
- Configuration and thresholds.
- Latest HTTP status and response time.
- Check history and latency chart.
- Incident history.
- Manual check action.

### 12.4 Incident views

- Active and resolved incidents.
- Incident start, detection, and resolution times.
- Duration.
- Failure reason and sanitized diagnostic context.
- Related notification delivery status.

### 12.5 Settings

- Owner alert email.
- Email notification toggles.
- Test email.
- Basic account/session controls.

### 12.6 UI correctness

- Use real database-backed values in production.
- Loading, empty, error, and stale states must be designed explicitly.
- Status color must never be the only signal; include text/icon labels.
- Use accessible labels and keyboard-operable controls.
- Destructive actions require clear confirmation.
- Do not render fake live charts or fabricated uptime percentages.

---

## 13. Recommended repository organization

Adapt to the repository's actual conventions, but preserve these responsibility boundaries. Do not move or rename existing code gratuitously.

```text
src/
  app/
    (auth)/
    (dashboard)/
      dashboard/
      projects/
      incidents/
      settings/
    api/
      internal/monitor/run/route.ts
      public/v1/status/route.ts
  components/
    ui/
    layout/
    shared/
  features/
    projects/
    monitors/
    incidents/
    notifications/
    analytics/
  server/
    auth/
    db/
    repositories/
    monitoring/
      runner.ts
      check-executor.ts
      state-machine.ts
      aggregation.ts
      url-safety.ts
    notifications/
      outbox.ts
      dispatcher.ts
      providers/resend.ts
    security/
  lib/
    validation/
    formatting/
    constants/
  types/

supabase/
  migrations/
  seed.sql                 # optional, development-safe sample data only

tests/
  unit/
  integration/
  e2e/

AGENTS.md
MASTER_PLAN.md
```

The exact names may change to fit the existing codebase. The architectural boundary must not: UI components should not contain monitoring state-machine logic or direct privileged database access.

---

## 14. Environment configuration

Use `.env.example` with names and safe placeholders only. Actual values belong in local ignored environment files or provider secret managers.

Expected server/public configuration (names may be adapted to current provider conventions):

| Variable | Visibility | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public | Supabase publishable/anonymous key for browser-safe auth flows |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Trusted server-side database operations when required |
| `MONITOR_CRON_SECRET` | Server-only | Authenticate scheduled invocations |
| `RESEND_API_KEY` | Server-only | Email provider credential |
| `ALERT_FROM_EMAIL` | Server-only | Verified sender identity |
| `ADMIN_ALERT_EMAIL` | Server-only or protected settings | Initial owner notification address |
| `APP_BASE_URL` | Server-only | Canonical application URL for links in emails |

Rules:

- Keep `.env.example` synchronized with actual usage.
- Validate required environment variables at application startup or at the boundary where they are used.
- Fail clearly when a required production secret is missing; never silently fall back to a fake value.
- Never expose the service-role key, Resend key, cron secret, or private environment variables to the client.
- Use separate credentials for local, preview, and production environments.

---

## 15. Testing and quality gates

### 15.1 Unit tests — mandatory

Test at least:

- All monitor state transitions.
- Failure and recovery streak thresholds.
- Slow-response classification.
- Stale-monitor calculation.
- Project status aggregation.
- Uptime and coverage calculations.
- URL validation for valid and invalid schemes, localhost, private IPv4/IPv6, link-local, metadata destinations, and redirects.
- Error classification and sanitization.
- Notification idempotency-key generation.
- Retry/backoff calculation.

### 15.2 Integration tests — mandatory

Test at least:

- Project and monitor persistence.
- Check result persistence.
- Atomic incident creation and resolution.
- Unique open-incident behavior.
- Concurrent or duplicate run protection.
- Outbox creation in the same transaction as state changes.
- Outbox retry and delivery state updates.
- Owner authorization and RLS assumptions.
- Public API filtering and data minimization.

Use a test database or isolated test schema. Never point automated tests at production data.

### 15.3 End-to-end tests — required before production release

Cover:

1. Owner logs in.
2. Owner creates a project and monitor.
3. Owner triggers a manual check.
4. Dashboard shows the real check result.
5. Simulated consecutive failures create one incident.
6. Exactly one incident-open notification event is created.
7. Simulated recovery resolves the incident.
8. Exactly one recovery notification event is created.
9. An unpublished project does not appear in the public API.
10. An unauthorized user cannot access dashboard data or mutate resources.

### 15.4 Quality gates

Before a task is marked complete:

- TypeScript type-check passes.
- Lint passes.
- Relevant unit and integration tests pass.
- Production build passes.
- Database migrations apply cleanly to a fresh database.
- No secrets are present in tracked files.
- No critical accessibility or responsive regressions are introduced.
- New behavior is documented where needed.

Do not hide test failures or weaken tests only to get a green pipeline.

---

## 16. Observability and operational behavior

PulseWatch must monitor its own monitoring process at the application level.

Record for every scheduler run:

- Run ID.
- Start and finish timestamps.
- Run outcome.
- Number of due, processed, successful, and failed checks.
- Whether the run was skipped due to an active lease.
- Sanitized error summary when relevant.

Log structured events with a correlation/run ID. Do not log secrets, raw headers, response bodies, or unredacted URLs with sensitive query parameters.

The dashboard should surface:

- Last scheduler run.
- Last successful scheduler run.
- Scheduler run duration.
- Checks delayed or skipped.
- Pending/failed notification deliveries.

Later, configure an independent external uptime check for PulseWatch itself. This is a deliberate future feature because a system cannot fully verify its own availability when it is completely offline.

---

## 17. Delivery roadmap and acceptance criteria

Implementation should proceed in the order below. An agent may split a phase into smaller pull requests, but should not skip foundational acceptance criteria.

### Phase 0 — Repository and technical foundation

Deliver:

- Next.js App Router + TypeScript project scaffold (or documented adaptation if a repository already exists).
- Formatting, linting, type-checking, and test scripts.
- Environment validation and `.env.example`.
- Supabase project connection and initial migration structure.
- `AGENTS.md` and this master plan committed at repository root.

Acceptance:

- Local development starts from documented instructions.
- Production build succeeds.
- No real secrets are committed.

### Phase 1 — Authentication and data foundation

Deliver:

- Single-owner Supabase Auth flow.
- Protected dashboard routes and server-side authorization.
- Initial schema and RLS policies.
- Project and monitor CRUD.
- Form/request validation.

Acceptance:

- Only the owner can access private dashboard data or mutate it.
- Projects can contain multiple monitors.
- Monitor configuration persists across restarts/deployments.

### Phase 2 — Monitoring engine

Deliver:

- Safe URL-validation module.
- HTTP check executor.
- Timeout, status-code, and response-time measurement.
- Check history persistence.
- Central state machine and project aggregation.
- Manual check flow.

Acceptance:

- A manual check produces a durable result.
- Known HTTP success, HTTP failure, timeout, slow response, and invalid URL cases are correctly classified.
- Failure/recovery thresholds behave exactly as specified.
- No monitor can reach prohibited internal destinations.

### Phase 3 — Scheduled monitoring

Deliver:

- Protected internal scheduler route.
- Supabase Cron + `pg_net` configuration documented and deployed.
- Database-backed lock/lease.
- Due-monitor selection, bounded batch, and controlled concurrency.
- Monitoring-run history and stale-check handling.

Acceptance:

- Checks run automatically every minute without dashboard traffic.
- Duplicate or overlapping triggers do not duplicate check results or corrupt state.
- A failed scheduler run is visible as a monitoring gap, not a healthy check.
- The execution fits the chosen deployment runtime's current limits.

### Phase 4 — Incidents and email

Deliver:

- Incident lifecycle.
- Transactional notification outbox.
- Resend integration.
- Email templates for outage and recovery.
- Retry/backoff and delivery history.
- Test email action.

Acceptance:

- Three consecutive failed checks create one incident by default.
- Repeated failures do not spam repeated outage emails.
- Two consecutive successful checks resolve an incident by default.
- Recovery produces one recovery event/email.
- Email provider failure does not lose an incident or stop monitoring.

### Phase 5 — Dashboard analytics and history

Deliver:

- Main overview.
- Project and monitor detail pages.
- Check-history views.
- Incident list/detail pages.
- 24-hour, 7-day, and 30-day uptime/latency summaries.
- Clear loading, empty, error, and stale states.

Acceptance:

- Dashboard values come from persisted data.
- Project status uses the same aggregation rules everywhere.
- Stale data is never rendered as current operational status.
- No mock production values remain.

### Phase 6 — Public status API

Deliver:

- Public project/component visibility controls.
- Versioned read-only public status endpoint.
- Strict field filtering and safe caching.
- API contract tests.

Acceptance:

- Only explicitly published projects/components appear.
- Private URLs, diagnostics, and secrets are never returned.
- Public status uses the canonical state/aggregation logic.
- Consumers can determine when the public data was generated.

### Phase 7 — Production hardening

Deliver:

- Load testing at expected personal-project scale.
- Scheduler and outbox failure simulations.
- Database backup/retention plan.
- Production deployment checklist.
- Independent self-monitoring plan.
- Updated operational documentation.

Acceptance:

- Critical tests pass in CI.
- Monitoring execution stays within actual provider limits under expected load.
- Secrets and RLS are reviewed.
- A documented recovery procedure exists for scheduler, database, and email failures.

### Phase 8 — Scheduled Service Sleep Management

Deliver:

- Dual sleep modes: default provider-independent **Passive** sleep (pauses checks across any hosting platform without provider credentials) plus opt-in **Render API** suspend/resume (`RENDER_API_KEY` server-only, bound to verified Render service integrations with strict non-Render frontend guards).
- Daily, weekly, monthly, and one-time recurrence with IANA timezone & DST support and duration presets/custom hours.
- Global sleep coordinator (`max_concurrent_sleeping = 1` default), automatic nighttime slot staggering, and 7-day conflict detection.
- Durable cron-driven lifecycle (`active` -> `suspending` -> `sleeping` -> `resuming` -> `warming_up` -> `active`) backed by an advisory-locked, lease-enforced provider-action queue (`claim_sleep_provider_action` / `claim_due_sleep_provider_actions`), pre-suspend inspection to avoid overwriting manual or admin suspensions, explicit `GET` state verification (`not_suspended` + no blockers), persistent 15-minute failed-resume reconciliation, rate-limit backoff, and owner `sleep_provider_failed` email alerts.
- Dedicated `/scheduling` Service Scheduling workspace with 7-day preview timeline, Render Provider Action Queue, failure alerts, verify/retry controls, emergency resume, pause/resume, skip next window, and lifecycle audit log.
- Analytics coverage exclusion and `plannedSleepMinutes` reporting.

Acceptance:

- Sleeping and transitioning monitors do not receive scheduled checks or trigger false outage incidents/stale warnings.
- Render API schedules inspect existing Render suspenders before suspending, confirm actual provider state before entering `sleeping` or `warming_up`, serialize all owner/cron provider transitions through atomic queue leases, count `resuming` services against the global concurrency cap, and never abandon failed resumes or leave services suspended on pause, disable, deletion, or window expiration.
- Concurrency limits are enforced both at slot planning time and atomically at runtime.
- Planned sleep periods are accounted for separately in coverage denominators and UI labels.

---

## 18. Definition of done for every agent task

Every task or pull request must include:

1. A short description of what changed and why.
2. The relevant master-plan section/phase.
3. Files and modules changed.
4. Database migration impact, if any.
5. Security implications, especially for URLs, secrets, auth, and public data.
6. Tests run and their results.
7. Known limitations or deferred work.
8. Confirmation that this plan remains accurate, or a proposed plan update/ADR.

A UI-only task must not be used as an excuse to add mock APIs that conflict with the planned domain model. A backend task must not introduce UI or schema behavior that contradicts the documented state machine.

---

## 19. Decisions requiring explicit approval before changing

The following are architecture-level decisions and require the owner’s approval before replacement:

- Replacing Next.js as the sole application backend.
- Introducing another application server, worker service, queue, or broker.
- Replacing Supabase PostgreSQL or the primary scheduler.
- Changing the one-minute default monitoring interval.
- Changing monitor status names or state transition thresholds.
- Changing the single-owner MVP into a multi-tenant product.
- Exposing monitor URLs or private diagnostics publicly.
- Adding storage of authenticated monitor credentials.
- Switching away from the transactional notification-outbox pattern.

Small implementation details may be chosen by the agent when they preserve these product and architecture contracts.

---

## 20. External technical references

Agents must re-check current provider documentation when implementing provider-specific behavior. The following official references informed the initial architecture; they are not substitutes for checking current limits at implementation time.

- [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers) — server-side HTTP entry points in the App Router.
- [Next.js Route Segment Config](https://nextjs.org/docs/app/api-reference/file-conventions/route-segment-config) — runtime and function duration configuration.
- [Supabase Cron](https://supabase.com/docs/guides/cron) — scheduled database jobs and HTTP invocation capabilities.
- [Supabase Cron Quickstart](https://supabase.com/docs/guides/cron/quickstart) — recurring schedules and `pg_net` invocation examples.
- [Supabase `pg_net`](https://supabase.com/docs/guides/database/extensions/pg_net) — asynchronous outbound HTTP requests from Postgres.
- [OWASP SSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) — safe outbound request design and destination validation.
- [Resend Documentation](https://resend.com/docs) — email API and provider behavior.
- [Supabase Auth Documentation](https://supabase.com/docs/guides/auth) — authentication and session management.

---

## 21. Current project baseline

As of this plan's creation:

- Product: private uptime-monitoring platform for the owner's deployed projects.
- Working name: PulseWatch.
- Main requirement: check frontend and backend endpoints every minute.
- Alert channel for MVP: email.
- Future integration: public project status in the owner's portfolio.
- Required application framework: Next.js for the full stack.
- Architecture: one Next.js modular monolith with managed infrastructure services.
- Initial user model: one owner, not a public multi-user SaaS.
- No existing repository URL or implementation details have been designated in this plan. Agents must inspect the actual repository before scaffolding or changing files.

**End of master plan.**
