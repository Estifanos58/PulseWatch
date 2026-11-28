# Agent Instructions — PulseWatch

Before planning, editing, refactoring, or modifying configuration in this repository, every human engineer and AI agent **must** read both authoritative specification documents in full:

1. [`docs/MASTER_PLAN.md`](./docs/MASTER_PLAN.md) — Authoritative product specification, modular monolith architecture, database model, state machine, SSRF & security rules, API contracts, and delivery roadmap.
2. [`docs/AGENTS.md`](./docs/AGENTS.md) — Non-negotiable engineering rules, decision hierarchy, and completion gates.

## Quick Mandatory Checklist

- Preserve the Next.js App Router + TypeScript modular monolith architecture.
- Keep Supabase PostgreSQL/Auth/Cron and Resend as infrastructure providers only; all business logic lives in `src/server/`.
- Never treat stale monitoring results (`> 3 × interval`) as operational.
- Keep all status transitions and project aggregations centralized in `src/server/monitoring/state-machine.ts` and `src/server/monitoring/aggregation.ts`.
- Enforce connection-time SSRF validation (`src/server/monitoring/url-safety.ts`) on every saved URL, manual check, scheduled check, and redirect hop.
- Keep all private keys (`SUPABASE_SECRET_KEY`, legacy `SUPABASE_SERVICE_ROLE_KEY`, `MONITOR_CRON_SECRET`, `RESEND_API_KEY`) strictly server-only.
- Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` before finishing any task.
