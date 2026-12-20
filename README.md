# Campus Intelligence

One student record that admissions, timetable, fees, faculty and placement can all trust.
Built from the AI Mill PRD (v1.0, December 2026).

## Run it

```bash
npm install
npm run dev          # web app on http://localhost:5173
```

Optional, for the API and local services:

```bash
docker compose up -d # Postgres + pgvector, MinIO, Mailpit
cp .env.example .env
npm run dev:api      # API on http://localhost:4000/api/v1/health
```

## Layout

| Path | What |
|---|---|
| `apps/web` | React + Vite + Tailwind + Motion front end |
| `apps/api` | Fastify API (Phase 0 stub: health check) |
| `docker-compose.yml` | Postgres 16 with pgvector, MinIO, Mailpit |

## Design language: "One Thread"

Midnight ink and warm paper, marigold for the student record, teal for healthy flow,
coral for conflicts, lilac for AI suggestions. Fraunces (variable) for display,
Space Grotesk for text, JetBrains Mono for data.

Motion is part of the product, not decoration: every animation shows a real state
change (a document verified, a payment scored, a clash repaired). Everything respects
`prefers-reduced-motion`.

- Landing: preloader, kinetic headline (letters respond to the cursor), live "one record"
  constellation, scroll-driven story of the case study, tilt cards, marquee event stream
- Sign in: fanned deck of demo roles, colour flood transition
- App shell: magnetic dock, ⌘K command palette, page transitions, live event toasts
- Overview (CI-S1): flowing admission pipeline, stuck list, swipe-to-approve, seat gauge

## Status

- [x] Phase 0: monorepo, front-end design system, API stub, local services
- [ ] Phase 1: auth, roles, tenant isolation, audit, API conventions, outbox
- [ ] Phases 2–11: see the implementation plan

Screens other than the overview are animated placeholders that describe what each
module will do. All data is seed data from the PRD case study and is illustrative.
