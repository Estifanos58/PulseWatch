# Agent Instructions — PulseWatch

This repository's authoritative product and architecture specification is [`MASTER_PLAN.md`](./MASTER_PLAN.md).

## Required before every task

1. Read the complete `MASTER_PLAN.md` before making plans or code changes.
2. Inspect the current repository and existing conventions before editing.
3. Identify the roadmap phase and acceptance criteria that apply to the task.
4. Follow the documented architecture, data model, status state machine, and security requirements.

## Non-negotiable rules

- Next.js App Router + TypeScript is the only application backend.
- Keep the application as a modular monolith. Do not introduce another application server, worker service, Redis, or message broker without explicit owner approval.
- Supabase provides PostgreSQL, authentication, and scheduled triggering; Resend provides email delivery. Core business logic stays in Next.js.
- Scheduled checks must run server-side every minute without requiring dashboard traffic.
- Never treat a stale monitor result as operational.
- Keep state transitions centralized and tested.
- Persist checks, incidents, and notification events. Do not rely on in-memory state.
- Use a transactional notification outbox and idempotency protection.
- Apply SSRF protections to every monitored URL, redirect, and manual check.
- Keep all service-role keys, cron secrets, and email-provider keys server-only.
- Public APIs expose only explicitly published, sanitized status data.
- Do not use fabricated production data or leave advertised controls nonfunctional.
- Do not silently change approved architecture or product behavior.

## Before marking a task complete

Run the relevant tests, type-check, lint, and production build. Report what changed, what was tested, known limitations, and any master-plan updates. If implementation requires a change to an architecture-level decision, stop short of silently changing it and request owner approval with a concise ADR proposal.
