# Campus Intelligence

One student record that admissions, timetable, fees, faculty and placement can all trust.
Built from the AI Mill PRD (v1.0, December 2026).

## Run it

You need Node 22 and PostgreSQL 16 (Docker Compose starts one for you).

```bash
npm install
docker compose up -d   # Postgres 16 + pgvector, MinIO, Mailpit
cp .env.example .env
npm run db:setup       # migrations, and lets the app role sign in
npm run seed           # demo institution and users
```

Then, in three terminals:

```bash
npm run dev:api        # API on http://localhost:4000
```

```bash
npm run dev:worker     # background events and jobs
```

```bash
npm run dev            # web app on http://localhost:5173
```

Every seeded account uses the password `campus-demo-2026`. The sign-in page has a
card for each demo role.

## Tests

```bash
npm test
```

The API tests run against a real PostgreSQL database called `campus_test`, which is
rebuilt on every run. CI runs the same tests on every push.

## Layout

| Path | What |
|---|---|
| `apps/web` | React + Vite + Tailwind + Motion front end |
| `apps/api` | Fastify API, SQL migrations, background worker |
| `apps/api/migrations` | Numbered SQL files, applied in order and never edited afterwards |
| `apps/api/test` | API tests (Vitest) |
| `docker-compose.yml` | Postgres 16 with pgvector, MinIO, Mailpit |

## Foundations (Phase 1)

| PRD rule | Where it lives |
|---|---|
| Argon2id passwords, 10-hour sessions in an HttpOnly cookie | `src/lib/password.ts`, `src/auth/routes.ts` |
| Five failed sign-ins in 15 minutes lock the email | `src/auth/routes.ts` |
| Permissions from §4, deny by default | `src/auth/permissions.ts`, `src/auth/plugin.ts` |
| Tenant isolation with row-level security | `migrations/005_security.sql`, `src/db/tx.ts` |
| Append-only audit history, sensitive values masked | `migrations/005_security.sql`, `src/lib/audit.ts` |
| One error shape, request ids | `src/lib/errors.ts`, `src/app.ts` |
| `If-Match` versions, 409 on conflicting edits | `src/lib/versioning.ts` |
| `Idempotency-Key` for safe retries | `src/lib/idempotency.ts` |
| Cursor pagination, unknown filters return 400 | `src/lib/pagination.ts` |
| Outbox events and a jobs table, two retries | `src/lib/outbox.ts`, `src/lib/jobs.ts`, `src/worker/` |
| CSRF origin check and rate limits | `src/lib/csrf.ts`, `src/lib/rate-limit.ts` |

The API connects as `campus_app`, a role that owns nothing and cannot bypass
row-level security. Migrations and the seed run as the owner role.

## Design language: "One Thread"

Midnight ink and warm paper, marigold for the student record, teal for healthy flow,
coral for conflicts, lilac for AI suggestions. Fraunces (variable) for display,
Space Grotesk for text, JetBrains Mono for data.

Motion shows real state changes (a document verified, a payment scored, a clash
repaired). Everything respects `prefers-reduced-motion`.

## Status

- [x] Phase 0: monorepo, front-end design system, local services
- [x] Phase 1: sign-in, roles, tenant isolation, audit, API conventions, outbox and jobs, Admin & audit screen (CI-S8)
- [ ] Phase 2: master data (programmes, sections, rooms, teachers, courses, fee structures)
- [ ] Phases 3–11: see the implementation plan

Screens other than the overview and Admin & audit are animated placeholders that
describe what each module will do. All data is illustrative seed data from the PRD
case study.

## Known limitations

- Rate limits are kept in memory, which is right for one API container only.
- Invited users cannot set a password yet; the invitation e-mail arrives with
  ParentConnect's e-mail adapter in Phase 7.
- A second factor for administrators is planned for the pilot stage (PRD §15.1).
