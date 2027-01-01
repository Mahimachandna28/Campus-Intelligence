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
card for each demo role. Phase 11 adds `sunita@malwainstitute.example` (campus
administrator), `vikram@malwainstitute.example` (placement officer) and
`aarav@student.example` (student STU-27-0001, the PRD's placement example D).

## Tests

```bash
npm test
```

The API tests run against a real PostgreSQL database called `campus_test`, which is
rebuilt on every run. CI runs the same tests on every push.

### The PRD's P0 tests

```bash
npm run test:p0
```

This prints the test map of PRD §17: each P0 row (T-01 … T-21), the test that
covers it, and the P1 rows still open. It then runs only those tests. Every P0
test carries its ID in its title, so `npx vitest run -t "T-09"` runs one of them.
The command fails if a P0 row has no test.

### Browser tests

```bash
npm run e2e
```

These run against the running app (API, worker and web, as in "Run it") and
change data, so start from a fresh seed. Playwright needs its browser once:
`npx playwright install chromium`.

- `e2e/journey.spec.ts` follows Riya through the screens, each step by the person whose job it is. Ritu verifies her last document, checks eligibility and recommends her. Dr. Trivedi offers a seat in DCA-B with MERIT-10. Farida matches the ₹28,600 UPI line by hand. The worker enrols her. Manoj repairs the timetable to 0 hard conflicts and submits it, and Dr. Trivedi publishes it.
- `e2e/layout.spec.ts` opens every screen at 390, 768 and 1440 pixels. Each must show its heading, raise no script error and never scroll sideways.
- `e2e/states.spec.ts` makes the API fail and checks that every screen says so, with a way to try again.

CI runs all three on a fresh database (`e2e` job). On a failure it keeps the
screenshots and server logs.

## Layout

| Path | What |
|---|---|
| `apps/web` | React + Vite + Tailwind + Motion front end |
| `apps/api` | Fastify API, SQL migrations, background worker |
| `apps/api/migrations` | Numbered SQL files, applied in order and never edited afterwards |
| `apps/api/test` | API tests (Vitest) |
| `e2e` | Browser tests (Playwright) |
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

## Master data (Phase 2)

The Setup screen (`/app/setup`) and `/api/v1/masters/{kind}` hold what every
module stands on. The seed loads the PRD case study: DCA January 2027,
sections DCA-A (60) and DCA-B (40), Lab 1 and Lab 2 (30 seats each), the
Seminar Hall (120) and the Auditorium (200), six term-1 courses including the
2-hour Database laboratory, Dr. Neha Kulkarni, Arjun Rao, Leena D'Souza (not
qualified for databases), a 5 × 6 week, the approved fee structure, the
MERIT-10 scholarship and the eligibility rules.

| PRD rule | Where it lives |
|---|---|
| One description per kind gives list, read, create, change, history and events | `src/modules/masters/spec.ts`, `engine.ts`, `resources.ts` |
| A link to another institution's record is refused as missing (foreign keys ignore row-level security) | `checkRefs` in `src/modules/masters/engine.ts` |
| CSV import is all or nothing, with a dry run and problems by spreadsheet row | `src/lib/csv.ts`, `src/modules/masters/import.ts` |
| Fee plan in paise, whole rupees, the last instalment takes the difference | `src/modules/fees/plan.ts` |
| Fee structures: accounts prepare, the finance head approves, never the same person; approved ones are frozen | `src/modules/fees/structures.ts`, `migrations/013_fee_structures.sql` |
| Eligibility and scholarship rules carry a source and dates; approved versions cannot overlap | `src/modules/rules/index.ts`, `migrations/014_rules.sql` |
| Time slots on one day cannot overlap | `migrations/012_time_slots.sql` |
| Database rule refusals become clear 409 / 422 errors | `src/lib/db-errors.ts` |

Try it: sign in as Farida Sheikh (accounts), open Setup → Fee structures, and
the live plan shows ₹62,000 − ₹4,800 = ₹57,200 in ₹28,600, ₹14,300 and ₹14,300.
Save a draft for DCA 2027-01, then sign in as Rakesh Jain (finance head) to
approve it.

## Admissions desk (Phase 3)

The board (`/app/admissions`, CI-S9), the application page
(`/app/admissions/:no`, CI-S2) and the public form (`/apply/malwa`, CI-S10).
The seed puts 58 applications on the board, with DCA-B at 33 of 40 enrolled
and 4 seats held, and Riya Verma's APP-2026-0187 waiting on her new transfer
certificate.

| PRD rule | Where it lives |
|---|---|
| Enquiry → application → documents → eligibility → recommend → offer → accept → enrol | `src/modules/admissions/` |
| A status moves only along the path; any other move is a 409 the screen explains | `setStatus` in `common.ts` |
| Same programme, intake, mobile and birth date is a duplicate; similar names are a warning | `createApplication` in `applications.ts` |
| Under 18 needs a guardian; PIN codes are six digits not starting with 0 | `applications.ts` |
| Files are checked by their bytes (PDF, JPEG, PNG, 10 MB), kept by random key, shown only through 5-minute signed links | `src/lib/storage.ts`, `src/lib/files.ts` |
| The Class 12 result counts only from a verified mark sheet; returning a file needs a reason in simple words | `documents.ts` |
| Rules give a result and a reason for each rule; a failed rule waits for the registrar, the system never rejects alone | `eligibility.ts`, `review.ts` |
| Free seats = capacity − enrolled − active holds; the section is locked while an offer is saved, so two offers cannot take the last seat | `offers.ts` |
| Holds end at the reply date (worker sweep every 5 minutes) and free the seat | `expireHolds` in `offers.ts`, `src/worker/worker.ts` |
| Public form: a mobile code (3 per 15 minutes, 5 tries), then an applicant token kept on the phone | `public.ts`, `apps/web/src/pages/ApplyPage.tsx` |

Try it: sign in as Ritu Saxena (admissions), open Riya Verma, verify the
transfer certificate, check eligibility and recommend. Then sign in as Dr. Alok
Trivedi (registrar): choose DCA-B and MERIT-10 and watch the free seats drop
from 3 to 2 as the offer holds a seat.

## Campus Finance (Phase 4)

Matching (`/app/finance`, CI-S3), approvals (CI-S13), student ledgers and the
collection summary. The seed imports two statements of the SBI fees account
(****4471): an earlier one where all 33 enrolled students paid with their
application number (matched by rule, receipts up to RCT-2026-1128), and this
week's, where ₹28,600 came by UPI from "SANJAY K VERMA" with no reference.

| PRD rule | Where it lives |
|---|---|
| A statement is imported only if opening + credits − debits = closing; a bad row names its line; nothing is half-imported | `importStatement` in `src/modules/finance/core.ts`, `readStatement` in `payments.ts` |
| A line already imported (same account and bank reference) is never paid twice | unique key on `payment`, `ON CONFLICT DO NOTHING` |
| Score = amount 40 + reference 30 + name 20 + date 10 (formula `match-1.2`); automatic only from 90 with a 15-point lead | `src/modules/finance/match.ts` |
| Every score has its reasons in words; the queue shows them signal by signal | `scoreCandidate`, `MatchingDesk.tsx` |
| Allocations never exceed the payment or an instalment (checked in code and by a database trigger); the rest of a payment becomes credit | `allocate` in `core.ts`, `allocation_within_payment` in `016_finance.sql` |
| Entries are never changed or deleted: a reversal adds negative entries, reopens the instalments and cancels the receipt | `reversePayment` in `core.ts`; `UPDATE` revoked from the app role |
| Refunds, waivers and reversals need a second person; asking for your own approval is refused and audited | `requests.ts`, `CHECK (decided_by <> created_by)` |
| Paying the first instalment enrols the student, through the `first_instalment_paid` event | `src/modules/admissions/events.ts` (run by the worker) |
| One receipt per student per payment, numbered RCT-year-NNNN without gaps | `allocate`, `next_number` |

Try it: sign in as Farida Sheikh (accounts) and open Finance. Choose the
₹28,600 line: Riya Verma 68, Rahul Verma 59, Kavita Jain 50, and no automatic
match. Press *Ask guardian* for Sanjay Kumar Verma's number, add a note and press
**M**. The receipt prints in, and once the worker runs (`npm run dev:worker`)
it says "Riya Verma is enrolled". (Make her offer first, as in Phase 3:
a payment from an applicant without an offer cannot enrol anyone.) Then propose a
waiver from her ledger and approve it as Rakesh Jain (finance head).

Statements to try are in `samples/`: `sbi-4471-demo.csv` (balances in its
`.truth.json`), `sbi-4471-demo-repeat.csv` (lines already imported) and
`sbi-4471-wrong-total.csv` (refused). Make more with
`npm run mock:statement -w @ci/api -- --lines 40 --with-reference 50 --name-variation 30 --repeat-lines 3 --wrong-total 0`.

## Faculty workload (Phase 5)

The workload board (`/app/faculty`, CI-S5), exceptions, errors reported by
teachers, and each teacher's own week. The seed gives the January 2027 DCA
intake a teaching group per section and course, with Section B's Database
laboratory split into B1 and B2 (17 students each; Lab 2 has 30 seats).
Everything is assigned except B1 and B2, so the board opens on the case
study: Dr. Neha Kulkarni 16 of 18 hours, Arjun Rao 14, Leena D’Souza 10 (not
qualified for databases), and Sameer Joshi from Commerce shown as a total only.

| PRD rule | Where it lives |
|---|---|
| Total load = teaching hours + other duties; remaining = limit − total | `src/modules/workload/load.ts` |
| An assignment above the limit is refused (422 `LOAD_LIMIT` with the new total and the limit); an unqualified teacher is refused (422 `NOT_QUALIFIED`) | `blocker` in `load.ts`, `assign` in `core.ts` |
| Checks run in one transaction with the teachers' rows locked; several groups at once are all or nothing | `assign` in `core.ts` |
| One main teacher per group | partial unique index `teaching_assignment_one_main` |
| Proposal by the rule (most hours left, then whoever already teaches the section), and a second one with one group per teacher; neither is saved | `propose` in `load.ts` |
| Above the limit only with an exception: a reason, extra hours and an end date; the head asks, the registrar decides, never the same person | `load_exception`, `routes.ts` |
| When an exception ends, the teacher is listed above the limit again and the allocation cannot be sent | `loadTeachers` in `core.ts` |
| A head sees their own department; a teacher shared with another department shows the total only | `scope` and the board query in `routes.ts` |
| The approved allocation goes to the timetable as `allocation_approved` | `POST /workload/allocations` |
| Load, not performance: teachers are listed by name, and no feedback or medical detail is stored | the board |

Try it: sign in as Dr. Neha Kulkarni (head of department) and open Faculty.
Choose B1: Arjun and Dr. Kulkarni light up and their bars show what their week
would become. Press **Propose** to see the rule (both groups to Arjun, 14 → 18)
beside one group each (B1 to Dr. Kulkarni, B2 to Arjun: highest 18, lowest 10).
Hover Dr. Kulkarni once she is at 18: the extra block turns red and the limit
line shakes. Sign in as Arjun Rao to see his own week and report an error.

## Timetable (Phase 6)

The timetable studio (`/app/timetable`, CI-S4), the registrar's approvals, and
everyone's own week. The seed publishes version 3 of the January 2027 DCA
timetable and opens draft version 4 on the case study: Section B's whole Database
laboratory (34 students) is in Lab 2 (30 seats) on Tuesday 10:00, while Faculty
has given Section A's Programming in Python to Dr. Kulkarni at the same time.

| PRD rule | Where it lives |
|---|---|
| Hard rules: one teacher, room and group of students in one place at a time (a whole section shares students with its own lab groups); capacity, room type and equipment; qualified, available, within the hour limit | `check` in `src/modules/timetable/solver.ts`, a function separate from the generator |
| No double booking in a submitted or published version, enforced by the database | exclusion constraints `meeting_teacher_once`, `meeting_room_once`, `meeting_group_once`; frozen meetings cannot change (`meeting_frozen` trigger) |
| Quick check before generating: "Laboratory hours needed: 34. Available: 30" | `feasibility` |
| Generator: hardest meeting first (fewest rooms, fewest teachers, largest group), lowest-penalty cell, backtracking, stops after 60 seconds with the best draft; published cells are kept first | `generate` |
| Penalty = 5 × changed + 3 × teacher runs over 3 h + 2 × student gaps + 1 × preferences | `penalty` |
| Repair changes as few meetings as possible; a room too small splits the group into lab groups that fit | `repair` |
| A move that breaks a hard rule is refused with the reason; a second coordinator's stale save gets 409 with the changed cells | `PATCH /timetables/:id/meetings/:meeting` |
| Submit → registrar approves (never the person who submitted) → publish; people see the published version until then | `/submit`, `/decision`, `GET /me/timetable` |
| `student_enrolled` checks room capacity for that section only; a conflict on the live version makes a new draft, never a silent change | `sectionGrew` in `core.ts` |
| Publishing tells only the affected sections and teachers | event `timetable_published` |
| Exports: a calendar file (ICS) and a PDF per section | `export.ics`, `sections/:section/pdf` |

Try it: sign in as Manoj Patel (timetable coordinator) and open Timetable. Two
conflicts pulse red. Choose the lab: the free cells glow, and a meeting can be
dragged onto one. **Repair all** shows B1 (17) Tuesday 14:00 Lab 2 with
Dr. Kulkarni and B2 (17) Wednesday 10:00 Lab 2 with Arjun Rao, 0 hard conflicts and
2 of 35 meetings changed. Apply, then **Submit**. Arjun's own week still shows
version 3 until Dr. Alok Trivedi (registrar) approves version 4 under Approvals.

## ParentConnect (Phase 7)

Notices to guardians and the guardian portal (`/app/parents`, CI-M3 and CI-S6).
The seed gives Section B's 33 students a guardian each: 28 have agreed to
timetable messages (21 in Hindi, 7 in English), 3 have not, and 2 links are not
verified. Riya Verma's father, Sanjay Kumar Verma, signs in to the portal.

| PRD rule | Where it lives |
|---|---|
| Recipients: students, then guardians; leave out, with the reason, blocked contacts, unverified links, topics the guardian has not agreed to, adult students who have not chosen to share, and missing e-mail | `recipients` in `src/modules/parents/core.ts` |
| Consent is opt-in per topic and never edited: each change is a new row; the latest row counts | table `guardian_consent` (INSERT only), `PUT /portal/children/:no/consents` |
| Preview before sending: 29 to send, 5 not sent, 22 Hindi, 7 English, a sample in each language | `POST /notices/preview` |
| A text with an empty placeholder cannot be sent | `render`, 422 `EMPTY_PLACEHOLDER` |
| More than 100 people, or urgent, needs the registrar; never the person who asked | `/send` → `needs_approval`, `/approve` |
| The worker checks consent again just before each message (withdrawn → `skipped_consent`), keeps normal messages for 08:00 during 20:00–08:00 IST, holds a fourth normal message in seven days for the weekly summary, and retries with "Email delayed" when the provider is down | `deliverBatch`, job `notice.deliver` |
| Every message also waits in the portal | `GET /portal/children/:no` |
| A guardian sees only children linked and verified to them; anyone else is 404, never 403 | `child` in `routes.ts` |
| Replies (up to 1000 characters) go to the right office with a due time; a wrong-number report stops all messages and opens a task | `/replies`, `/guardians/:id/block` |
| A published timetable becomes a draft notice for the affected sections only | `timetable_published` handler in `events.ts` |
| Delivery report with masked contacts | `GET /notices/:id/report.csv` |

E-mail goes out over SMTP when `MAIL_SMTP_URL` is set; without it, the API logs
each message. Try it: sign in as Ritu Saxena, open Guardians → New notice, choose
TT-CHANGE-02, Section B and APP-2026-0187, and Preview. Then sign in as
`sanjay@guardian.example` on a phone: the portal speaks Hindi, and **मुझे क्या मिले, बदलें**
changes what he receives.

## Overview, approvals and admin (Phase 8)

The overview (`/app`, CI-S1) is built from live records by `GET /overview`
(`src/modules/overview/routes.ts`). Each office sees only what its role allows.

- **Pipeline:** real counts per stage; click a stage for the people in it.
- **Stuck today:** what has waited longer than it should, longest first, each with its next step. That covers applications idle for 3 days or more, money not matched after a day, timetable drafts with conflicts, delayed e-mails, overdue guardian replies and teachers' reports.
- **Waiting for you:** swipe right to approve, left to send back. Timetables, load exceptions, refunds, waivers, reversals and large notices are decided here with the same rules as their own screens. Offers open the application, because they need a section and fee plan. Your own requests show as waiting for someone else.
- **Reports:** free seats in the busiest section, fees collected over 30 days, and unmatched money by age.

Admin & audit (CI-S8):

- An invitation e-mails a one-time link, valid for 7 days. Only its hash is stored, and the person chooses their own password at `/accept/:token`.
- Access ends on the given date.
- Nobody can change their own role.
- The audit search exports to CSV, and each export is itself recorded.

## AI assistance (Phase 9)

Every model call goes through one gateway (`apps/api/src/ai/gateway.ts`). It
uses the official Anthropic SDK, with model `claude-opus-5-6` by default
(`AI_MODEL`). The gateway applies the controls of PRD §13.3:

- **Versioned prompts:** they live in `src/ai/prompts.ts`, each with a name, a version, a JSON schema and a timeout. The version is saved with every call.
- **Checked output:** structured output is checked again against the schema. Bad JSON gets one repair attempt. Each task then runs its own business checks (a percentage of 140 or an issue date in the future fails).
- **A person takes over:** anything that fails, times out, is refused or is not reachable goes back to a person with a plain reason. Nothing is guessed.
- **Fallback on a refusal:** server-side fallback (`fallbacks: "default"`) retries a refused request on another model.
- **Daily limit:** a rupee limit per organisation (`AI_DAILY_LIMIT_PAISE`). An `ai_limit_warning` event is raised at 80%, and `429 DAILY_AI_LIMIT` is returned at 100%.
- **Call log:** a row in `ai_call` for each call holds the task, prompt version, model, tokens, cost in paise, time taken, the result of the checks and the person's decision (kept, changed or rejected).

Two assistants use it:

- **Document Reader:** on the document check, "Suggest values from the file" reads a class 12 mark sheet. Lilac boxes on the image show where each value was found, and hard-to-read fields are marked. The values are only suggestions: they reach the application when the officer verifies them. A percentage that is not printed is worked out from the totals by code, not by the model.
- **Reply Sorter:** files a guardian's reply with the right office. Only the message text is sent, never names or contacts. A wrong choice is moved with one click, and the sorter's choice is then recorded as rejected.

Admin & audit has an **AI use** tab: today's spend against the limit, how often
people keep each assistant's suggestions, and the latest calls.

To turn AI on, set the key in `.env` (`ANTHROPIC_API_KEY=...`). The default
model needs 30-day data retention; under zero data retention, set
`AI_MODEL=claude-opus-5-5`. Without a key, AI is off and people type every value.
`AI_PROVIDER=demo` gives fixed sample readings, so the screens can be tried
without a key; it is refused in production.

## Campus desk (Phase 11, P1)

Rooms, bookings and service requests (CI-M5, screen CI-S11 at `/app/campus`).

- **Day view:** rooms down the side, 08:00 to 21:00 across. Classes from the published timetable show in lilac. Every booking is followed by 15 striped minutes for cleaning. Drag across a free part of a row to book it.
- **Bookings:** the database refuses overlaps itself, with an exclusion constraint on the booking plus its cleaning time. A refusal says when the room is free and by how many minutes the request overlaps, and offers two ways out: the same room later, or the smallest other room that fits at the same time. For example, the Seminar Hall is blocked until 14:15, so the choices are the Seminar Hall from 14:15 or the Auditorium at 13:30. Classrooms are confirmed at once. Halls and labs wait for the campus administrator. A new timetable that takes a booked room marks that booking *at risk*.
- **Service requests:** reported in three steps (place, problem, send). Fixed rules set the priority. A danger word such as spark, smoke or gas makes a request critical and shows the campus security number at once. The rules also set the response and resolution targets, counted in working hours (Monday to Saturday, 09:00 to 17:00) except for critical requests. A similar open request in the same place is offered to join instead of duplicating it. The administrator assigns a technician, starts work and marks it solved with a note. The person who reported it confirms, or reopens it within 3 days. Each request shows a line from Received to Solved and its full history.
- **Privacy:** other people's booking purposes show as "Booked"; only the administrator sees them.

## Campus Knowledge (Phase 11, P1)

Answers from approved policies (CI-M6, screen CI-S7 at `/app/policies`).

- **Only what you may read, valid today:** each policy version has an audience (student, guardian, staff) and dates. The search filters by role and date *before* it ranks, so a staff-only rule never reaches a student's prompt (T-14).
- **Every sentence cites a source:** the model writes from the passages found and must give each sentence a source. A number in the answer must appear in the passage it cites; an answer that fails these checks is replaced by plain search results. Without AI, the matching sections are shown to read.
- **Nothing invented:** a question with no matching passage gets "I could not find this in the approved policies" and the Registrar office contact (T-17). Questions about harassment, ragging, self-harm or an emergency get fixed phone numbers at once, without a model.
- **Versions:** the registrar pastes a policy with numbered headings (`## 4.2 Refund after the course starts`); it is split into sections and saved as a draft. Approving it with a start date ends the previous version the day before.
- **Feedback:** "Did this help?" on every answer. The registrar sees the questions asked, with the role but no names, and which ones found nothing (CSV too).

## Placement (Phase 11, P1)

Skills against openings, with consent (CI-M8, screen CI-S12 at `/app/placement`).

- **A formula you can read:** points = weight × level ÷ 4 × trust (verified 1.0, the student's own statement 0.5), and match = Σ points ÷ Σ weights. Aarav has SQL 3/4 verified, Spreadsheet 4/4 verified, Python 2/4 stated and no customer communication, so he matches the Junior Database Assistant opening at (3 + 3 + 0.5 + 0) ÷ 10 = 65%. He sees "You have 2 of 2 required skills. To improve: Python".
- **Consent first:** only students who agreed, until a date they choose, are matched, counted or shared. Withdrawing removes a student from every list at once.
- **No proxies:** an opening cannot ask for photo, age, gender, religion or caste; the request is refused with the reason. Gender is kept only for the fairness totals, and two students with equal skills get the same match (T-19).
- **Reasons:** every shortlist change needs a reason, which is kept. The fairness panel shows the shortlist rate by programme and gender, and flags a group far below the rest for a person to look into.
- **Employers:** the registrar approves an employer before its openings are published. Sharing a shortlist sends only student number, name, programme, match and skills, and the date of each share is kept.

## Online payment sandbox (Phase 11, P1)

Guardians can pay the next instalment from the portal ("Pay online", in Hindi
or English). In `GATEWAY_MODE=sandbox` (the default outside production) a
practice checkout stands in for the provider. It signs its own event and sends
it through the same webhook a real provider would use:

- `POST /api/v1/payments/gateway/webhook` checks `x-gateway-signature: t=<unix>,v1=<HMAC-SHA256(secret, t + "." + body)>` before reading anything. A wrong signature, or an event older than 5 minutes, gets `401` and changes nothing (T-15).
- An event ID seen before is answered and ignored.
- The right amount makes a payment and a receipt at once. Any other amount is never receipted automatically; it waits in the accounts queue.
- Set `GATEWAY_WEBHOOK_SECRET` to a long random value in production; the API refuses to start with the development default.

## Deploy on Vercel

Live demonstration: https://campus-intelligence-mu.vercel.app (demo logins below, password `campus-demo-2026`). Functions run in Singapore (sin1), beside the Neon database.

The whole system runs on one Vercel project: the web app as static files, the API as one Node function (`apps/api/src/vercel.ts`), and PostgreSQL from Neon (added from the Vercel Marketplace, which sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`).

- `node scripts/vercel-build.mjs` (the build command in `vercel.json`) builds the web app, migrates the database, lets the `campus_app` role sign in with `APP_DB_PASSWORD`, loads the demo data once into an empty database (only with `DEMO_SITE=true`), and bundles the API.
- No process runs between requests, so the worker loop is replaced: pending events and jobs run right after each request that changes something, and a daily cron (`/api/v1/cron/tick`, protected by `CRON_SECRET`) catches what is left, such as notices held for quiet hours.
- Uploaded files are kept in PostgreSQL (`STORAGE_BACKEND=db`), behind the same signed links.
- Timetable generation runs inside the request (at most 40 seconds) and its result is kept with the version.
- `DEMO_SITE=true` marks a public demonstration with fictional data: it shows the mobile verification code on screen and allows the sample AI provider. Turn it off, and set `ANTHROPIC_API_KEY` with `AI_PROVIDER=claude`, for real use.
- Other settings: `NODE_ENV=production`, `COOKIE_SECURE=true`, `WEB_ORIGIN` (the site address; each deployment's own address is also accepted), `GATEWAY_MODE=sandbox`, and random `FILE_SIGNING_SECRET` and `GATEWAY_WEBHOOK_SECRET`.
- Limits: rate limits are counted per function instance, and Hobby plans run the cron once a day.

## Design language: "One Thread"

Midnight ink and warm paper, marigold for the student record, teal for healthy flow,
coral for conflicts, lilac for AI suggestions. Fraunces (variable) for display,
Space Grotesk for text, JetBrains Mono for data.

Motion shows real state changes (a document verified, a payment scored, a clash
repaired). Everything respects `prefers-reduced-motion`.

## Status

- [x] Phase 0: monorepo, front-end design system, local services
- [x] Phase 1: sign-in, roles, tenant isolation, audit, API conventions, outbox and jobs, Admin & audit screen (CI-S8)
- [x] Phase 2: master data by form or CSV, fee structures with a live plan, eligibility and scholarship rules, Setup screen
- [x] Phase 3: admissions desk: enquiries, applications, document check, rules, offers with seat holds, enrolment, public form
- [x] Phase 4: Campus Finance: statement import, scored matching, receipts, credit, refunds, waivers, reversals with two people, ledgers, collection summary, journal CSV
- [x] Phase 5: Faculty workload: teaching groups, load board with limit checks, proposals, exceptions with two people, teacher's own page, allocation handed to the timetable
- [x] Phase 6: Timetable: feasibility check, generator with backtracking, separate checker, repair by splitting lab groups, compare, submit and approve, capacity check on enrolment, ICS and PDF
- [x] Phase 7: ParentConnect: recipients with reasons, opt-in consent history, Hindi and English, preview, approval for large or urgent notices, delivery worker with quiet hours and a weekly limit, guardian portal, replies
- [x] Phase 8: live overview with stuck items and approvals for every office, invitation links, audit export
- [x] Phase 9: AI gateway with versioned prompts, schema and business checks, daily rupee limit and a log of every call; Document Reader and Reply Sorter; AI use report
- [x] Phase 10: P0 test map with every P0 test passing, browser journey, layout checks at three widths, error state on every screen
- [x] Phase 11 (P1): Campus desk (rooms, bookings, service requests), Campus Knowledge (policy answers with sources), Placement (consented skill matching with reasons and fairness totals), online payment sandbox with signed webhooks

Every module in the PRD now has its screen. All data is illustrative seed data
from the PRD case study. P1 tests T-14, T-15, T-17 and T-19 pass; T-22 (400
users on the last application day) needs a load test that is not written yet.

## Ready for the student demonstration (PRD §18.1)

- [x] Works at 390, 768 and 1440 pixels (`e2e/layout.spec.ts`)
- [x] Each demo role sees only what its role allows (`permissions`, `overview`, `tenancy` tests)
- [x] Records are in PostgreSQL and survive a restart
- [x] Enquiry to timetable end to end (`e2e/journey.spec.ts`, `case-study` test)
- [x] Riya's plan is ₹57,200 in ₹28,600, ₹14,300 and ₹14,300, and the timetable has no hard conflict
- [x] AI output is checked against a schema; an invalid output goes back to a person, on screen
- [x] Loading, empty and error states (`e2e/states.spec.ts`)
- [x] Audit history of who did what and when (Admin & audit)
- [x] All P0 tests pass (`npm run test:p0`)
- [x] Setup from this README, with seed data in one command (`npm run seed`)
- [x] Known limitations are written down (below)

## Known limitations

- Rate limits are kept in memory, which is right for one API container only.
- Notices go by e-mail and the portal only; SMS and WhatsApp are not built.
  The weekly summary that collects held messages is shown in the portal, not
  yet sent as its own e-mail.
- Master lists show up to 100 records per kind on the Setup screen; the API pages
  beyond that, the screen does not yet.
- A CSV row cannot refer to a record created earlier in the same file (import
  programmes before their intakes).
- Teacher unavailability cannot be deleted yet; change its times instead.
- Paying the first instalment of an offer that was not accepted yet counts as
  accepting it. If the offer has expired, nobody is enrolled and a
  `payment_needs_attention` event is raised for the finance team.
- Statements are imported in one request (fine for a few thousand lines); the
  "Scoring N lines" bar is shown while it runs, not streamed from the server.
- Online payment is a sandbox: the signed webhook is real, but no payment
  provider is connected yet.
- The timetable checks one intake at a time; a teacher shared with another
  intake's timetable is not checked across both yet.
- Generation runs inside the API process (polled for progress), so it is not
  shared between several API instances.
- Workload counts planned hours. Replaced or cancelled classes (actual hours)
  arrive with the timetable in Phase 6.
- A change to a teacher's weekly limit applies at once; limits with a start
  date are not stored yet. The board lists who is above the new limit.
- Teaching groups are created with the API (`POST /teaching-groups`) or the
  seed; there is no screen to split a section yet.
- Receipt PDFs write "Rs." because the built-in PDF font has no ₹ sign.
- Approved refunds are recorded and announced (`refund_approved`); paying them
  out at the bank is outside the system.
- The mobile code is shown on screen outside production; SMS arrives in Phase 7.
- Possible duplicates are flagged, not merged.
- The Document Reader reads class 12 mark sheets only. Identity documents and
  transfer certificates are still typed by hand.
- Rupee costs use a fixed exchange rate (`AI_INR_PER_USD`, default 85).
- If more than one fee structure is approved for an intake, the offer form picks
  the newest; the registrar can change it.
- A second factor for administrators is planned for the pilot stage (PRD §15.1).
- Campus Knowledge finds passages by words (PostgreSQL full-text search with a
  short synonym list), not by meaning. Policy text is pasted, not read from a
  PDF, and contradictions between two policies are not detected.
- Service requests cannot carry a photo yet, and technicians are records, not
  users who sign in.
- The guardian checkout shows its result in the guardian's language. Other
  gateway messages are in English.
- The load test for the last application day (PRD T-22) is not written yet.
