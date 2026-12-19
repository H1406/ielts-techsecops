# CLAUDE.md — IELTS TeachSecOps

This file is the working spec for everyone (humans and Claude) building this repo. It condenses
the **SRS v1.0 draft (Nov 29, 2026)**:
https://docs.google.com/document/d/17uojlcO7V70YY0BEJEiIuyzEON2cRV8G1-Ie7nJarIo

**The SRS is the source of truth.** Codes such as `BR-05`, `FR-H04`, `NFR-P02`, `G1`, `Q2` refer to it.
When this file and the SRS disagree, the SRS wins and this file must be fixed in the same PR.
Every PR that implements a requirement names its code(s) in the PR title or body.

> SRS status: the draft currently ends at section 8 (NFRs). Sections 9–13 (scale requirements `SC-*`,
> security & privacy `SEC-*`, release plan, traceability, open questions) are referenced but not yet
> written. Where this file states `SEC-*` rules, they are inferred from the places the SRS cites them
> and are marked *(inferred)*. Re-sync when the SRS is updated.

---

## 1. Product in one paragraph

A mobile-first web platform (installable PWA, **no native apps**) that lets an IELTS teacher close the
weekly loop **assign → remind → submit → report** with zero extra manual work. Students get one
"Today" screen and automatic reminders; the teacher gets a 07:00 digest of who is falling behind;
guardians get an automatic weekly report every Sunday evening through a link (no app install).
Progress is always measured **against the student's own baseline, never against peers** (N8, BR-06).

Root problem (SRS §2): students drop weekly challenges because nobody follows up daily; the teacher
can't remind everyone or hand-write reports; parents know nothing. The teacher observed that the
students who work *consistently* improve most (N9) — the system must store enough data to verify that.

## 2. Glossary (domain language — use these names in code)

| Term (VI) | Code name | Meaning |
|---|---|---|
| Tenant | `tenant` | Independent customer: a solo teacher (R1) or a centre (R3). Owns all data below. |
| Challenge tuần | `challenge` | Weekly set of tasks for one class around one theme + vocabulary list. |
| Nhiệm vụ ngày | `task` | One item in a challenge: one day (Mon–Sat), one skill, a due time, estimated minutes. |
| Minh chứng | `evidence` | What proves the work: text/photo (W), audio (S), auto-graded quiz attempt (R/L, vocabulary; FR-HW). |
| Tự đánh dấu | `self_marked` | Student ticks "done" without evidence. Only for self-study/vocab tasks (BR-04). |
| Tỷ lệ hoàn thành | `completionRate` | The single formula in BR-03. Used by every report and dashboard. |
| Baseline | `assessment.kind = 'baseline'` | Entry result; progress is measured against it (BR-07). |
| Người giám hộ | `guardian` | Parent or person nominated to receive reports (0–2 per student). |
| Bài nộp | `submission` | One per (task, student). Has a status (BR-02) and versions. |
| Báo cáo tuần | `weekly_report` | Frozen weekly figures + optional teacher note; immutable once sent (BR-12). |
| Mốc chốt | `cutoff` | Sunday 12:00 local: late submissions stop counting, week figures freeze. |
| Bài tập (về nhà) | `homework` | A task assigned from the web Homework page (FR-HW). Same `tasks` row as a challenge task, so every BR applies. |
| Câu hỏi | `task_questions` | One online question of a homework quiz with its key: `single`, `multi`, `tfng`, `ynng`, `gap`. |
| Lần làm bài | `attempt` | One scored quiz submission = a `submission_versions` row with `answers`, `score`, `max_score`. |

## 3. Releases and scope

| Release | Scope |
|---|---|
| **R1** (now) | 1 teacher, 2–5 classes, 4–8 students/class, **max 40 students**. Accounts & permissions, classes/students/guardians, challenge authoring with templates, submissions (W text/photo, S audio, self-mark), automatic reminders, teacher alerts + 07:00 digest, automatic weekly guardian reports with review screen, basic W/S grading (4 IELTS criteria), assessments/baseline/progress, data export & deletion, audit log. |
| **R1 addition (Dec 2026)** | **Web homework (FR-HW, §6 "HW")**, by product owner request: teachers assign homework from the web with online questions (multiple choice single/multi, True/False/Not given, Yes/No/Not given, gap fill) auto-graded on the server, and/or image uploads as evidence (Writing photos, Task 1 chart images in the prompt). This pulls the basic question types of FR-E02/E04/E05 into R1; uploaded R/L material (PDF/audio, FR-E01), matching/table types, timers and play limits stay R2. |
| **R1 addition (Dec 2026)** | **Personalization impact analysis (PA, §6 "PA")**, by product owner request: a teacher-only before/after view of a class around the week personalization (difficulty levels) started, plus an optional DA agent (DeepSeek) that explains the figures. Pulls a teacher-only slice of FR-I04/I05 into R1. |
| **R2** | Online R/L practice auto-graded from teacher-uploaded material (IELTS question types, FR-E), rich W/S feedback (inline annotation, voice feedback, comment bank), TA draft grading, student & guardian dashboards, engagement analytics (FR-I04/I05), CSV export, end-of-course PDF, streaks, offline drafts. |
| **R3** | Multi-teacher centres: multi-tenant users with role/context switching (FR-A04), centre manager role, centre-wide aggregates. **Must not require a data-model rewrite** — this is why tenancy and permissions exist from R1. |

**Out of scope (W):** payments/billing/payroll, video classes or group chat, AI band scoring of W/S,
native apps, public question banks or cross-tenant content sharing, **leaderboards / rankings of any kind**.

Each FR's release is in §8 below. Do not build R2/R3 features in R1 PRs; do keep the schema ready for them.

## 4. Roles and what each can see

Roles are **sets of permissions stored in the database**, never hard-coded role checks (FR-A02).
Code asks "does this user have permission `X` in tenant `T` (for class `C`)?", never "is this user a teacher?".

| Role (`roles.key`) | Who | Sees |
|---|---|---|
| `owner` (Teacher, tenant owner) | 1 per R1 tenant | All data of their classes. |
| `assistant` (Teaching assistant — "em Cốm", if human, Q3) | 0–1 | Only classes assigned to them (`membership_class_scopes`). **Cannot** see guardian contacts, **cannot** delete classes. |
| `student` | 8–40 | Their own tasks, submissions, grades, progress. Never other students' names, scores, ranks or class averages (BR-06). |
| `guardian` | 0–2 per student | The weekly report and summary of exactly the linked student, via tokenized link (FR-A03); optional account later. No detailed work, no self-reported reasons, no private teacher notes (FR-I03). |
| `teacher` (R3) | Centre teacher | Like `owner` for students, guardians, homework, grading and reports, but **only for classes in their scope** (`roles.class_scoped`); no settings, export, deletion or audit. Not assigned in R1. |
| `centre_manager` (R3) | — | Centre-wide aggregates per granted permissions. Defined in the catalogue, not assigned in R1. |
| Operator (not a role) | dev team | Technical logs only; no submission content without a support request. |

The permission catalogue and role → permission matrix are seeded in `supabase/migrations/*_core_tenancy.sql`
(+ the `teacher` role in `*_class_scoped_roles.sql`) and mirrored by `supabase/functions/_shared/domain/permissions.ts`.
A unit test parses every role seed block and fails if the two diverge. Class scoping is a property of the role
(`roles.class_scoped`, mirrored by `CLASS_SCOPED_ROLES`); `memberships.class_scoped` is copied from it by trigger. FR-A02 requires **100% of matrix cells** to be tested and out-of-permission access to return **403**.

## 5. Business rules (BR) — implement exactly, test exhaustively

All time rules are **per-tenant configuration** (`tenants.settings`, NFR-M02) with these defaults, in the
tenant timezone (default `Asia/Ho_Chi_Minh`, UTC+7). The pure implementations live in
`supabase/functions/_shared/domain/` and are shared by the web app and Edge Functions.

| Code | Rule |
|---|---|
| BR-01 | Week = Monday 00:00 → Sunday 23:59. Tasks only on **Mon–Sat**; teacher picks which days. Sunday is cutoff + authoring day. |
| BR-02 | Submission states: `not_started` → `in_progress` (opened or draft saved) → `submitted` / `late` / `self_marked` → `graded`. Plus `excused` (teacher only) and `missed` (system, after cutoff). **No other states.** |
| BR-03 | Completion rate = count(`submitted`,`late`,`self_marked`,`graded`) ÷ (assigned − `excused`) × 100, **rounded to integer**. On-time rate counts only work submitted before the due time. Reports always show both. One function, used everywhere. |
| BR-04 | Evidence by type: Writing = typed text or photo of handwriting, meeting min words if set; Speaking = recording ≥ min duration (default **30 s**); Reading/Listening = online attempt submitted (web homework quiz, FR-HW); Self-study/vocab = self-mark allowed. **A manual tick never completes a W/S/R/L task.** |
| BR-05 | Default due = 23:59 on the task day. After due but before **Sunday 12:00 cutoff** = `late`. After cutoff = `missed`; student may still submit for practice but frozen weekly figures do not change. Teacher may not set a due time after the cutoff. |
| BR-06 | Student and guardian screens never show another person's name, score, rank or class average. |
| BR-07 | Progress = latest assessment band − baseline, per skill and overall, scale 0–9 step 0.5. No baseline → hide progress and prompt the teacher to enter one. |
| BR-08 | Student reminders: **max 2/day** (07:00 "today's tasks", 20:00 only if not submitted). **Quiet hours 22:00–07:00**: never send. Teacher can move the times but not exceed these limits. |
| BR-09 | Under 18: reports go to a guardian who has **recorded consent**. 18+: only if the student turns it on and names recipients (default **off**); the student always gets their own report. |
| BR-10 | Sunday 12:00 freeze → 12:05 drafts generated → teacher review until 19:00. Mode `auto_send` (default): at 19:00 send every report not held. Mode `review_first`: send only approved reports; remind teacher at 18:00 if any are unreviewed. |
| BR-11 | Alert the teacher when a student has not submitted on **2 consecutive task days**, or when completion by **Thursday 23:59 is < 50%**. Max **1 alert per type per student per week**. Bundled into one **07:00 digest** (FR-G04). |
| BR-12 | A sent weekly report is **immutable**. Grades entered later appear only in next week's report under "graded since last report". |

Derived rules used in code:
- Submission time = time of the **first version that met the evidence rule** (FR-D05), so resubmitting never turns on-time work into late.
- Grading notifications (FR-F04) don't count toward the BR-08 limit but are batched to ≤ 1/day and respect quiet hours.
- Leaving a class (FR-B04) stops reminders and reports from the leave date; history is kept.
- No report is ever sent to a recipient without a consent record (FR-B03).

## 6. Functional requirements by module (with release)

M = must, S = should, C = could. Acceptance criteria are in the SRS; key thresholds repeated here.

**A. Accounts & permissions** — A01 (M,R1) sign-in with email or phone + password, or OTP; student activates via invite link (activation ≤ 2 min; OTP expires 5 min; invite expires 7 days). *Plus Google OAuth, added by product owner request (Dec 2026) for teachers.* A02 (M,R1) four R1 roles as permission sets; 100% matrix tested; 403 outside permission. A03 (M,R1) guardian link: random token ≥ 128 bit, expires 30 days, revocable, opens exactly one student. A04 (S,R3) context switching ≤ 2 actions.

**B. Classes & students** — B01 (M,R1) create/edit/archive class (≤ 1 min; archived keeps history). B02 (M,R1) add students individually or CSV (40 rows ≤ 10 s; bad rows reported by line number, don't block good ones). B03 (M,R1) invite students & guardians; guardian consent before reports. B04 (M,R1) transfer/leave keeps history, stops reminders/reports. B05 (S,R1) private teacher notes (never shown to student/guardian/report).

**C. Challenge authoring** — C01 (M,R1) challenge for 1+ classes: theme, vocab (word, meaning, example), tasks Mon–Sat (Sunday rejected). C02 (M,R1) task = skill, prompt (text/image/link), material, evidence type, est. minutes, due; missing skill/evidence/due or due after cutoff rejected. C03 (M,R1) save as template; new week from template or last week; copy to other class (≤ 5 actions; dates shift). C04 (M,R1) release each task at 00:00 of its day, or the whole week at publish (≤ 1 min drift). C05 (S,R1) warn when a day's estimate is outside 30–60 min (configurable; warn, don't block — Q4). C06 (S,R2) vocab ↔ W/S/R/L linking, target-word count in Writing. C07 (M,R1) editing a released task with submissions → log before/after, editor, time; notify students. C08 (C,R2) preview as student at 360 px.

**D. Doing & submitting (student)** — D01 (M,R1) "Today" is the first screen: today's tasks, overdue tasks this week, time left; notification → task in 1 tap; self-mark ≤ 3 actions. D02 (M,R1) Writing in-app with word count + autosave every 10 s, or ≤ 5 photos compressed to ≤ 2 MB each. D03 (M,R1) Speaking: record in browser or upload m4a/mp3/webm ≤ 5 min ≤ 10 MB; playback before submit; Chrome Android + Safari iOS. D04 (M,R1) self-mark only on self-study tasks, optional note. D05 (M,R1) resubmit before grading; keep all versions; grade the last. D06 (S,R1) one-tap reason when late/missed (busy/exam, forgot, too hard, didn't understand, network/device, other); hidden from guardians. D07 (S,R2) personal streak. D08 (C,R2) offline drafts.

**E. R/L practice (R2)** — *(the basic E02 question types, E04 scoring and E05 reveal ship in R1 through HW below)* E01 upload material (PDF ≤ 20 MB, audio ≤ 50 MB; visible only to assigned classes). E02 IELTS question types (MCQ single/multi, T/F/NG, Y/N/NG, gap fill with word limit, matching headings/info/features, table/note completion); gap fill accepts variants, case/whitespace-insensitive. E03 optional timer; listening play limit (exam = 1, practice = unlimited); auto-submit on timeout. E04 auto-grade ≤ 5 s, 100% correct on answer test set, band marked "reference". E05 show answers after due by default. E06 per-question-type stats.

**HW. Web homework** *(R1 addition, product owner request Dec 2026; not yet in the SRS draft, add it there)* —
HW01 (M,R1) teacher assigns homework to 1+ classes from `/teacher/homework/new`: day Mon–Sat, due time, skill, how to
submit (online questions / text or photos / audio / self-mark per BR-04), title, instructions, ≤ 5 prompt images
(compressed ≤ 2 MB, `task-media` bucket); released now or at 00:00 of the day (C04). A homework is a task in that week's
challenge (created if missing; a draft challenge holds it until published), so BR-01…BR-05, BR-03, BR-11 and reports apply
unchanged. HW02 (M,R1) question builder: `single`, `multi` (all-or-nothing), `tfng`, `ynng`, `gap` (accepted variants,
case/whitespace-insensitive, optional 1–5 word limit), 1–10 points each, ≤ 50 questions, optional explanation; preview as
student; attempts allowed 1–10 or unlimited (default 1); answer reveal `after_due` (default, FR-E05) / `after_submit`
(when no attempts left) / `never`. Editing questions after attempts re-scores every stored attempt after the teacher
confirms; question edits on a released task are logged and notify students (C07). HW03 (M,R1) student answers in the
browser from the task page (Today → task): native radio/checkbox/text inputs, progress "answered x/y", warning before
submitting blanks, answers kept in session storage until submitted. **Keys never reach the browser** before the reveal rule
allows. HW04 (M,R1) server scores at once (`domain/quiz.ts`); the attempt is the BR-04 evidence; status per BR-05
(submitted / late / missed after cutoff, practice only) and FR-D05 (later attempts keep the first status; the last attempt
counts). HW05 (M,R1) teacher results per homework: status chips with text, last score, attempts, submit time; class
completion (BR-03) / on-time / average score; per-question correct rate with the key, "many got it wrong" flag. Teacher
only (BR-06). HW06 (M,R1) Writing homework accepts typed text or ≤ 5 photos of handwriting (FR-D02) and appears in the
grading queue (FR-F01).

**PA. Personalization impact analysis** *(R1 addition, product owner request Dec 2026; not yet in the SRS draft)* —
PA01 (M,R1) `/teacher/analytics?class=`: splits a class's history at the first week in which one exercise was given in two
or more levels (`personalization.task_variants`), or at a week the teacher picks; entrance-exam tasks are in neither
period. Per student, own before vs own after (N8, BR-06): BR-03 completion and on-time rate, quiz score on the
**standard level only** (comparable), quiz score on any level (shown with a "not comparable" caveat), W/S band, latest
mock/real band. Class rows are **paired** over students with data in both periods: mean change, 95% t-interval,
improved/unchanged/declined counts, verdict only with n ≥ 4 and a CI that excludes 0. Caveats: no control group
(correlation, not causation, FR-I04), small sample, unbalanced periods, difficulty changed, cold-start and leavers. Weekly
trend chart with a table view; results by level; students listed **by name, never ranked** (FR-I05). Needs
`report.review` on the class (owner, in-scope R3 teacher; not the assistant). PA02 (S,R1) DA agent:
`POST /api/analytics/personalization/ask` runs a tool loop (≤ 6 steps) on DeepSeek over a **pseudonymised** copy of the
analysis (HS-01…, no ids, contacts or content; student names in the question are replaced too); codes in the answer are
turned back into names for the teacher. Answer in Vietnamese, ≤ 300 words. Off until `DEEPSEEK_API_KEY` is set.

**F. W/S grading** — F01 (M,R1) grading queue filtered by class/skill/day; next item in 1 tap; pending count on teacher home. F02 (M,R1) 4 IELTS criteria (W: TA/TR, CC, LR, GRA; S: FC, LR, GRA, P), 0–9 step 0.5, or comment-only (still → `graded`); overall auto-computed with IELTS rounding. F03 (S,R2) inline annotations, ≤ 2 min voice feedback, comment bank. F04 (M,R1) notify student when graded. F05 (C,R2) TA draft grades, teacher approves.

**G. Reminders & alerts** — G01 (M,R1) reminders per BR-08 via Zalo (Q2 decided; web push/email later); ≥ 99% leave within ±5 min. G02 (M,R1) reminder names the task + deep link; **never contains scores**. G03 (M,R1) student toggles each reminder type; teacher sees who turned them off. G04 (M,R1) BR-11 alerts as one 07:00 digest + dashboard. G05 (S,R1) send a templated message to the student from an alert (≤ 2 actions).

**H. Weekly guardian report** — H01 (M,R1) drafts per BR-10 for every valid recipient; 100% ready by 12:15 Sunday. H02 (M,R1) fixed content: completion + on-time rate, done/assigned by skill, 4-week trend, grades this week, missed tasks, optional 1-line teacher note; ≤ 150 words excluding numbers, exactly 1 chart. H03 (M,R1) template-generated text; every number from the week's frozen snapshot; matches teacher dashboard 100%. H04 (M,R1) review screen: by class, edit note, hold, send one or "send all" (40 reports ≤ 5 min). H05 (M,R1) deliver via guardian channel (**Zalo**, Q2: groups + 1:1; see §8 "Zalo channel") with detail link; track delivered/opened; retry 3× within 2 h, then tell the teacher; ≥ 98% delivered. H06 (S,R1) student gets their own copy. H07 (C,R2) end-of-course PDF.

**I. Dashboards** — I01 (M,R1) teacher: student × day grid of current week, status colours **with text labels**, class completion, alerts, pending grading; "who didn't submit yesterday" ≤ 30 s. I02 (M,R2) student dashboard. I03 (M,R2) guardian dashboard. I04 (S,R2) engagement analytics with sample size and "correlation, not causation". I05 (S,R2) completion vs band progress scatter, teacher only, no ranking. I06 (C,R2) CSV export (UTF-8, Vietnamese-safe in Excel).

**J. Assessments** — J01 (M,R1) baseline/mock/real exam: date, overall + 4 skills; out of 0–9 or not step 0.5 rejected. J02 (M,R1) progress per BR-07 beside completion of the same period. J03 (S,R2) target band + exam date, weeks remaining.

**K. Data governance** — K01 (M,R1) full tenant export (CSV/JSON + files) ≤ 10 min for 40 students. K02 (M,R1) delete a student on request incl. files; confirmed ≤ 30 days incl. backups. K03 (S,R1) audit log of teacher/TA actions on student data, kept ≥ 12 months, not editable.

## 7. Non-functional requirements

| Code | Requirement |
|---|---|
| NFR-P01 | LCP ≤ 2.5 s p75 for "Today" and teacher dashboard (mid-range Android, 4G). Keep bundles small; route-level code splitting. |
| NFR-P02 | API p95 read ≤ 300 ms, write ≤ 500 ms at 100 concurrent users (k6 before each release). |
| NFR-P03 | 3-min audio (~3 MB) upload ≤ 10 s on 4G; ≥ 99% success. |
| NFR-P04 | All weekly reports for an R1 tenant generated ≤ 5 min after cutoff. |
| NFR-R01 | Uptime ≥ 99.5%/month; planned maintenance only 01:00–05:00, never Sunday. |
| NFR-R02 | Scheduled jobs are **idempotent** (exactly-once effect), auto-retry, alert ops ≤ 15 min; 0 duplicate reports. |
| NFR-R03 | A submission is reported "saved" only after durable write. 0 lost submissions. |
| NFR-R04 | Daily backup + PITR; RPO ≤ 1 h, RTO ≤ 4 h; 30-day retention; quarterly restore drill. |
| NFR-U01 | Mobile-first, fully usable from **360 px** width; touch targets ≥ **44×44 px**. |
| NFR-U02 | New student submits first task without help; teacher builds first challenge ≤ 45 min. |
| NFR-U03 | SUS ≥ 70 for teachers and students. |
| NFR-U04 | **WCAG 2.1 AA** on student & report screens; status never conveyed by colour alone (axe-core: 0 serious). |
| NFR-C01 | Last 2 versions of Chrome, Safari (iOS/macOS), Edge, Firefox; **Zalo in-app browser** must open report links. |
| NFR-C02 | Installable PWA; web push on Android and iOS (home-screen installed). |
| NFR-M01 | **≥ 80% automated test coverage** on calculation modules (BR-02, BR-03, BR-05, BR-07, R/L grading) and permissions. Enforced in CI. |
| NFR-M02 | Every time rule is tenant configuration; changing it needs no redeploy. |
| NFR-O01 | Structured JSON logs with `tenant_id` and `request_id`; alert when 5xx > 1% over 5 min. |
| NFR-L01 | All UI strings in translation files; Vietnamese in R1; adding English needs no code change; lint finds 0 hard-coded strings. |
| NFR-K01 | Infra + messaging cost within the teacher's ceiling (Q9); audio older than 12 months → cold storage. |

Legal: comply with **Vietnam Personal Data Protection Law 91/2025/QH15** (in force 01/01/2026) and
**Decree 356/2025/NĐ-CP**. Practical consequences: record consent (who, when, what, channel) before
processing guardian contact data or sending reports; data minimisation; export and deletion on request;
audit trail; host data in a region with acceptable transfer terms (default Supabase region: Singapore
`ap-southeast-1`), and document cross-border transfer in the privacy notice. The DA agent (PA02) sends pseudonymised
class figures (no names, ids, contacts or content) to DeepSeek; list it in the privacy notice before turning it on.

Security *(inferred SEC-*)*: SEC-03 consent before reports; SEC-06 deletion incl. files and backups;
SEC-08 uploaded material visible only to students of assigned classes. Plus: RLS on every table,
service-role key only in Edge Functions, guardian tokens stored **hashed** (SHA-256), never logged.

## 8. Architecture

### Stack decision

| Layer | Choice | Why |
|---|---|---|
| Database | **Supabase Postgres** with **Row Level Security** | Tenant isolation enforced in the DB, not just the API, so a missed check in app code can't leak data across tenants. Managed backups/PITR cover NFR-R04. |
| Auth | **Supabase Auth**: Google OAuth (teachers), email OTP / magic link and phone OTP (FR-A01), invite links | No auth server to run; OTP expiry configurable to 5 min. |
| API (CRUD) | **PostgREST via `supabase-js`**, guarded by RLS | Most R1 screens are permissioned reads/writes; no hand-written CRUD layer to maintain. |
| API (privileged / logic) | **One routed Supabase Edge Function `api`** (Deno, TypeScript) built with **Hono + `@hono/zod-openapi`**; OpenAPI at `/api/openapi.json`, **Swagger UI at `/api/docs`** | A separate route per function (guardian report, invites, scheduler tick, Zalo webhook, linking, delivery tracking, ops). Zod schemas validate input *and* generate the spec, so docs can't drift from code. One function = one cold start and one deploy; Hono runs unchanged on Deno, Node (tests) and Bun. |
| Scheduling | **pg_cron → `POST /api/scheduler/tick`** every 5 min, idempotent via `job_runs` | Meets NFR-R02 without a separate worker. |
| Messaging | **Zalo Bot Platform** (bot token, webhook, `sendMessage`), outbox table + dispatcher | Q2: parents on Zalo in class groups and 1:1. Free (Q9). See "Zalo channel". |
| Files | **Supabase Storage**, private buckets, paths prefixed `tenant_id/` with storage RLS | Audio/photos for W/S; signed URLs only. |
| Frontend | **React 19 + Vite + TypeScript**, React Router, i18next, `vite-plugin-pwa` | Fast mobile PWA; code-split routes for NFR-P01. |
| Tests | **Vitest** (+ coverage v8), SQL RLS tests run against Postgres | NFR-M01. |

Rejected: a separate Node/Express API (more to host and secure for a 1-teacher R1 with a cost ceiling, Q9);
Firebase (no relational model / RLS for the reporting queries).

### Repository layout

```
CLAUDE.md                     ← this file
README.md                     ← quick start
docs/setup-supabase-oauth.md  ← manual console steps (Google Cloud + Supabase dashboard)
docs/setup-zalo-bot.md        ← Zalo research, decision, limits, bot setup
docs/erd-dfd.md               ← ERD + DFD (Mermaid) of the data model and flows, incl. web homework
supabase/
  config.toml                 ← local Supabase config (auth providers, OTP expiry, redirect URLs)
  migrations/                 ← ordered SQL; never edit a migration that has been applied in prod
  seed.sql                    ← demo tenant/classes for local dev only
  mock/personalization/       ← MOCK data for personalization evals (generator, seed/wipe SQL, ground truth,
                                proposed `personalization` schema); dev project only, never prod
  tests/                      ← SQL tests for RLS (run by scripts/test-db.sh)
  functions/
    _shared/domain/           ← PURE business rules (no I/O). Shared with the web app via the `@domain` alias.
                                (config, time, submission, completion, bands, reminders, alerts, challenge,
                                 permissions, report, schedule, zalo, quiz, personalization — each with a *.test.ts;
                                 personalization_demo.ts = made-up demo history, never real data)
    api/                      ← THE Edge Function: Hono app, one route file per function
      index.ts                ← Deno entry: wires Supabase repos + Zalo client from env
      app.ts                  ← createApp(deps): middleware, error shape, OpenAPI doc, Swagger UI
      deps.ts                 ← ports: AdminRepo (service role), UserRepo (caller JWT/RLS), ZaloBot
      routes/                 ← health, guardian, invites, scheduler, zalo_webhook, zalo_links, teacher, homework, analytics, ops
      agent/deepseek.ts       ← DeepSeek (OpenAI-compatible) chat client for the DA agent
      services/               ← scheduler tick, weekly reports + reminders enqueue, outbox dispatcher, bot commands,
                                BR-11 alerts/digest, notification dispatcher, send-now + student deletion, da_agent (PA02)
      notify/                 ← web push (RFC 8291/8292 on Web Crypto) and Resend email senders
      repo/supabase.ts        ← supabase-js implementations of the ports
      zalo/client.ts          ← Zalo Bot API client
      dev/                    ← in-memory ports + fake bot (tests) and `deno task api:dev` Swagger demo
      *.test.ts               ← Vitest route tests (run with npm test)
apps/web/                     ← React + Vite PWA
  src/i18n/locales/vi.json    ← ALL UI strings (NFR-L01)
  src/lib/                    ← supabase client, auth context, data access
  src/pages/                  ← route views
scripts/test-db.sh            ← spins up a throwaway Postgres, applies migrations + RLS tests
deploy/{web,api,migrate}/     ← container images for the lab staging cluster (see "Environments")
deploy/aws/                   ← one EC2 host: web PWA + Caddy (HTTPS) against Supabase Cloud; selfhost/ = whole backend in Compose
.github/workflows/ci.yml      ← typecheck, lint, coverage gate, build, DB tests, deno check
.github/workflows/images.yml  ← builds deploy/* images to GHCR; on main, points staging at the new tag
```

Migrations: `0100` tenancy + permission matrix · `0200` classes/students/guardians/invites/audit ·
`0300` challenges/tasks/submissions/grades/assessments + student RPCs (`save_draft`, `submit_work`,
`self_mark`, `set_late_reason`) · `0400` weekly loop (snapshots, reports, deliveries, notifications, alerts,
`job_runs`, `freeze_week`) · `0500` RLS · `0600` storage buckets + policies · `0700` service-role job API
(`job_claim`, `job_finish`, `job_release_tasks`, `job_freeze_week`) and `issue_guardian_token` · `0800` Zalo bot
(`zalo_link_codes`, `zalo_chats`, `zalo_outbox`, `zalo_inbound_events`; staff RPCs `zalo_create_link_code`,
`zalo_unlink_chat`, `zalo_retry_delivery`; service RPCs for redeem/consent/claim/result/enqueue) · `0900` alert job API
(`job_alert_candidates`, `job_record_alert`, `job_teacher_digest`, `job_review_reminder`), graded-notice batching trigger,
notification dispatch (`notif_claim`, `notif_result`), `deletion_log` + `delete_student_data` (FR-K02, audit redaction) ·
`1000` task-edit notices (FR-C07: trigger on `task_edits`, one per task × student × day) · `1100` web homework (FR-HW:
`task_questions` with staff-only RLS, quiz columns on `tasks` and `submission_versions`, staff RPCs `hw_create_homework`,
`hw_update_homework`, `my_can_class`; service RPCs `hw_student_context`, `hw_record_attempt`, `hw_mark_started`, `hw_cutoff`;
`task-media` bucket with tenant-folder check) · `1200` FK `teacher_alerts (tenant_id, class_id) → classes` (needed for
the dashboard's PostgREST embed `class:classes(name)`).
PA (`20261218000100`): `pa_dataset(class, weeks)` — SECURITY DEFINER, needs `report.review` on the class, returns the
`PaDataset` JSON (students, tasks with variant level / diagnostic flag, statuses, counted quiz score, W/S band,
assessments; never content). Reads the proposed `personalization` schema only when it exists.

DB audit hardening (`20261205000*`, each file's header explains the problem it fixes): `0100` error catalog
(`public.error_catalog`, `app.raise_error`, named constraints) · `0200` `tenants.status` + student revocation (helpers
require an active tenant and the caller's active membership; last owner removed ⇒ tenant suspended; `job_tenants()`) ·
`0300` BR-02 state machine + BR-04 on `submissions` for every writer (clients may only excuse / un-excuse), gradable-work
check · `0400` integrity: grade criteria + IELTS overall, consent before guardian delivery, snapshot ranges, audit of
grades / assessments / notes / excusals, settings hard limits, contact formats · `0500` `roles.class_scoped`, `teacher`
role, class-aware policies (work rows scoped by the task's class) · `0600` `security_invoker` views `v_staff_students`,
`v_my_tasks`, `v_my_grades` · `0700` `submission_files`, `guardian_consent_events` (append-only),
`invitation_class_scopes` · `0800` least-privilege grants derived from policies; default privileges grant nothing ·
`0900` fix: `INSERT … RETURNING` on classes/students was refused by RLS (create class, add students).
Fixes found on staging (`20261208*`): `0100` `notif_claim` returned `auth.users.email` (varchar on Supabase) as
`text` → 42804, the notification dispatcher never sent; the test stub now uses Supabase's column types.

### Environments

| Env | Runs on | Version | Data |
|---|---|---|---|
| prod | Supabase Cloud (Singapore) + Cloudflare Pages, or the web PWA on one AWS EC2 host (`deploy/aws`) | release tag `v*`, manual approval | real |
| staging | home-lab k3s cluster, namespace `staging` | every commit on `main` | demo seed only |
| preview | home-lab k3s, namespace `pr-<n>` (planned) | PRs labelled `preview` | demo seed only |

Staging self-hosts only the Supabase services the app uses (Postgres, GoTrue, PostgREST, Storage, edge-runtime
running `api`; no Realtime, no Studio) behind an nginx gateway that maps `/auth/v1`, `/rest/v1`, `/storage/v1`,
`/functions/v1` like Kong does in Supabase. Images: `deploy/web` (nginx; `/config.js` is written from
`SUPABASE_URL` / `SUPABASE_ANON_KEY` at start, so one image serves every environment — `apps/web/src/lib/supabase.ts`
reads it before the Vite env), `deploy/api` (the function bundled into an eszip, no network needed at start),
`deploy/migrate` (Supabase CLI: `db push` + seed, run by ArgoCD before the apps). Manifests and image tags live in the
private gitops repo `TruongGiang0610/teachsecops-gitops`, synced by ArgoCD; never commit image tags back to `main`.
Never load a prod dump into staging or previews. Cluster architecture: the "Kien-truc-cluster-TeachSecOps" page.

Guardian links have the form `https://<app>/r#<token>`: the token sits in the URL fragment so it never
reaches server, CDN or proxy logs; the page POSTs it to `POST /api/guardian/report`.

### Data model (all tenant data carries `tenant_id`)

Identity & access: `tenants` (settings jsonb holds every time rule) · `profiles` (1:1 `auth.users`) ·
`permissions` (catalogue) · `roles` (system roles have `tenant_id` NULL; R3 can add tenant roles) ·
`role_permissions` · `memberships` (user × tenant × role; one user can be in many tenants, R3) ·
`membership_class_scopes` (limits a TA to classes) · `invitations` (hashed token, 7-day expiry).

Teaching: `classes` · `students` (tenant-level person record; `user_id` set once activated) ·
`enrollments` (student × class, joined/left dates) · `guardians` · `guardian_links` (student × guardian,
consent record, ≤ 2 active per student) · `guardian_access_tokens` (hashed, 30-day expiry, revocable) ·
`teacher_notes` (private, B05).

Challenges: `challenge_templates` · `challenges` (class, `week_start` Monday, theme, status
`draft|scheduled|running|closed`, release mode) · `challenge_vocab` · `materials` (R2) · `tasks`
(day Mon–Sat enforced, skill, evidence type, est. minutes, `due_at`, min words / min audio seconds, `prompt_media`,
`max_attempts`, `answer_reveal`) · `task_questions` (HW: kind, prompt, options, **answer key**, word limit, explanation,
points; stable ids so attempts can be re-scored) · `task_edits` (C07 log).

Work: `submissions` (unique per task × student, status enum BR-02, `evidence_at`) · `submission_versions` (drafts,
text/photos/audio evidence, and quiz attempts: `answers`, `score`, `max_score`) ·
`grades` (criteria jsonb, overall, comment) · `assessments` (baseline/mock/real; band checks).

Loop: `weekly_snapshots` (frozen figures per student × week) · `weekly_reports` (immutable after `sent`,
enforced by trigger) · `report_deliveries` (per recipient/channel, attempts, opened) ·
`notifications` (unique `dedupe_key` ⇒ idempotent, counts for BR-08) · `teacher_alerts`
(unique student × kind × week ⇒ BR-11 cap) · `job_runs` (unique `job` × `run_key` ⇒ exactly-once) ·
`audit_log` (insert-only, K03).

### RLS model

Helper functions (SECURITY DEFINER, `search_path` pinned) in schema `app`. All of them require the tenant to be
`active` and the caller's own membership to be `active`, so a revoke works on the next query:
- `app.has_perm(tenant_id, perm)` — caller holds the permission in that tenant.
- `app.has_perm_unscoped(tenant_id, perm)` — same, through a membership that is not class-scoped (owner).
- `app.can_class(class_id, perm)` — has_perm **and**, if the membership is class-scoped, the class is in scope.
- `app.can_student(student_id, perm)` — reachable through a class in scope (or tenant-wide).
- `app.my_student_ids()` / `app.student_ids_of(user)` — student records of a login with an active `student` membership.

Grants: `anon` has no table access; `authenticated` gets exactly the commands its policies allow (column-level
UPDATE on `tenants (name, settings)`, `submissions (status)`, `profiles`). Default privileges grant nothing, so a
migration that creates a table must also GRANT what its policies need.

Policy pattern: staff access via `has_perm`/`can_class`; students only see rows tied to their own
`student_id` and tasks of classes they're enrolled in; guardians **have no direct table access** —
they read through `POST /api/guardian/report`, which validates the token hash with the service
role and returns only FR-I03-allowed fields. `task_questions` has **no student policy** (answer keys): students get
questions only from `GET /api/homework/{id}/quiz`, which strips keys, and submit to `POST /api/homework/{id}/attempts`,
the only place a quiz is scored. Prompt images in `task-media/<tenant>/…` are readable by a student only when attached to
a task they can see. `audit_log`, `weekly_reports` after send, and `job_runs`
are not updatable by any client role.

### Scheduled jobs (all idempotent, keyed by `job_runs(job, run_key)`)

| Job | When (tenant local) | Effect |
|---|---|---|
| `release_tasks` | 00:00 daily | set `released_at` on today's tasks (daily mode) |
| `remind_morning` | 07:00 | "today's tasks" reminder (BR-08 #1) |
| `remind_evening` | 20:00 | only for unsubmitted tasks (BR-08 #2) |
| `teacher_digest` | 07:00 | bundle undigested BR-11 alerts into one notice per staff member, class scope respected (FR-G04) |
| `detect_alerts` | 00:05 daily | consecutive-missed; low completion once the Thursday 23:59 mark has passed (BR-11) |
| `freeze_week` | Sun 12:00 | mark `missed`, write `weekly_snapshots` (BR-05, BR-10) |
| `draft_reports` | Sun 12:05 | create `weekly_reports` drafts (FR-H01) |
| `review_reminder` | Sun 18:00 | review_first mode only |
| `send_reports` | Sun 19:00 | mark sendable reports `sent` per mode, enqueue Zalo deliveries (BR-09) + group notice |
| *(every tick)* Zalo dispatcher | every 5 min | send due `zalo_outbox` rows; quiet-hour deferral; retry 3× within 2 h (FR-H05) |
| *(every tick)* notification dispatcher | every 5 min | graded / digest / review / report-failed notices: web push → Zalo (student's private chat) → email, whichever is configured and reachable; quiet-hour deferral; 3 retries |

Personal notifications (`notifications` rows other than `reminder_*`, which are BR-08 counters for the Zalo outbox):
graded notices are written by a trigger on `grades`, one per student per local day (later grades join the pending
row; once it was sent they wait for the next morning), sent 15 min after the first grade so a grading session lands as
one notice (FR-F04). Payloads never hold scores; the dispatcher refuses one that does (FR-G02).

The scheduler runs every 5 min, computes which jobs are due per tenant from `tenants.settings`, and
inserts into `job_runs` with `ON CONFLICT DO NOTHING` before doing work.

### Zalo channel (Q2: groups + individuals)

Product: **Zalo Bot Platform** (token bot, like Telegram/Discord). Rejected for now: OA API (paid package, free
messaging only within 48 h of the parent's last interaction, misses Sunday reports) and ZNS (paid templates to a
phone number, no groups). ZNS is the future fallback for parents who never message the bot. Full comparison
and sources: `docs/setup-zalo-bot.md`.

- **Linking**: staff call `POST /api/zalo/link-codes` → one-time code (10 chars, ~49 bits, 72 h, hash stored,
  a new code revokes the old). Parent sends `/link <code>` to the bot privately; a class group sends
  `@bot /link <code>`. Personal codes only redeem in private chats, class codes only in groups (also a DB CHECK).
- **Consent** (FR-B03, BR-09): a guardian linked via Zalo is asked to reply `/dongy`; recorded in
  `guardian_links.consent_record` (`via: 'zalo_bot'`, Zalo user id, display name, text version, time).
- **Privacy rule** (BR-06): a group receives only class-level messages (task titles/due times, "reports were
  sent privately"). A student's report only goes 1:1 to a consenting guardian or the student. A chat counts
  as private only if Zalo says `PRIVATE`; anything else is a group (fail closed). The dispatcher refuses any
  kind/chat mismatch (`kindMatchesChat`).
- **Delivery** (FR-H05, NFR-R02): `zalo_outbox.dedupe_key` makes enqueueing idempotent; rows are leased
  (`locked_until`) so concurrent ticks don't double-send. Quiet hours (tenant ∪ hard 22:00–07:00) defer
  without counting an attempt. 3 retries at +10/+30/+80 min, then `failed` + `report_failed` notification for
  holders of `report.send`. "Sent" = accepted by Zalo (no receipts exist); "opened" = report link opened.
  Residual risk: a crash between Zalo accepting and the result write can resend once after the 2-min lease.
- **Reminders**: student 1:1 reminders share the canonical BR-08 notification key, so the 2/day cap holds
  across channels; group reminders are capped by their own dedupe key (morning/evening once per day).
- **Limits**: Zalo group bots are an internal preview (`ZALO_GROUPS_ENABLED=false` turns groups off);
  proactive group sends and group `chat_type` are undocumented; no rate limits or receipts documented;
  text ≤ 2000 chars (split on lines).

### Implementation status (foundations PR)

Done: schema + RLS for all R1 entities, permission matrix, student submit/self-mark RPCs with BR-04/BR-05
enforcement, weekly freeze, idempotent job runner (release, freeze, draft reports), guardian report and
invite Edge Functions, web views (login with Google/email OTP, onboarding, teacher dashboard grid,
classes list/detail, student "Today", guardian report). Demo mode runs the web app without a backend.
Zalo PR: routed `api` function (Hono + OpenAPI + Swagger UI) replacing the three single-purpose functions;
Zalo bot webhook, linking, consent, reminders (BR-08) and weekly report sending with retries/tracking (FR-H05).

Frontend PR: Google sign-in polish + invite acceptance (`/invite#token`, FR-A01/B03), class calendar
(`/teacher/calendar`, student × day × task status, week/day views) and student calendar (`/calendar`), student task
page (FR-D02 text with 10 s autosave or ≤ 5 compressed photos, FR-D03 in-browser recording/upload, D04, D05, D06),
grading queue + 4-criteria form (FR-F01/F02), challenge authoring with templates / last week / copy to classes
(FR-C01–C05, C07 via DB trigger), class create/edit/archive (B01), add students + CSV import (B02, `domain/csv.ts`),
student profile with assessments/progress (J01/J02), private notes (B05), guardians + consent status, Zalo link codes,
report review (FR-H04: note, hold, approve, approve all), tenant settings (NFR-M02) and export JSON/CSV (FR-K01).
Every screen works in demo mode through the in-memory store in `apps/web/src/lib/demo.ts`.

Server-side PR (same branch): BR-11 `detect_alerts` + 07:00 `teacher_digest` (FR-G04), BR-10 `review_reminder`,
graded notices (FR-F04), notification dispatcher over web push / Zalo / email (FR-G01; each channel off until its secrets
are set), `POST /api/reports/{id}/send` + delivery status and retry on the review screen (FR-H04/H05),
`DELETE /api/students/{id}` removing Storage files, data, orphan guardians and login, redacting the audit trail and
logging a 30-day backup expiry (FR-K02, SEC-06), `GET /api/push/public-key` + opt-in card and `public/push-sw.js`.

Also: task-edit notices to enrolled students with a deep link to the task (FR-C07), and the dashboard alert list with
tenant thresholds, missed days / done-of-assigned, a "new" (not yet digested) badge and a link to the student (FR-G04).

Web homework PR: FR-HW01–HW06 (§6 "HW"): `domain/quiz.ts`, migration `1100`, `/api/homework` routes (create, staff
detail, edit + re-score, results, student quiz, attempts; Swagger tag "Homework"), web pages `/teacher/homework`
(list by day), `/teacher/homework/new` and `/:id/edit` (builder with preview), `/teacher/homework/:id` (results), the
quiz on the student task page, demo data (a seeded reading quiz per class), and `docs/erd-dfd.md`.

Personalization analysis PR: PA01/PA02 (§6 "PA"): `domain/personalization.ts` (+ demo data), migration
`20261218000100`, `GET /api/analytics/personalization` and `POST …/ask` (Swagger tag "Analytics"), DeepSeek client and
DA agent, page `/teacher/analytics` (links from the dashboard and class page). Checked against
`supabase/mock/personalization`: it recovers the faders (completion drop), the late bloomer, the cold-start student and
the leaver.

Next: G05 templated message from an alert, file download in export (K01 lists paths only),
gradedThisWeek / gradedSinceLastReport in drafted reports (FR-H02, BR-12).

## 9. Conventions

- **Language**: UI Vietnamese; lesson content English; code, comments, commits in English.
- **i18n**: every user-visible string goes through `t('key')` with keys in `apps/web/src/i18n/locales/vi.json`.
  No literal JSX text (ESLint `i18next/no-literal-string`; note it only inspects components written as
  `function` declarations or inside JSX trees, so prefer `function Component()` style). Dates/numbers via `Intl` with `vi-VN`.
- **Time**: store `timestamptz` (UTC). Business dates (`task_date`, `week_start`) are `date` in the tenant
  timezone. Never use the server or browser timezone for business rules — always pass the tenant tz
  (default `Asia/Ho_Chi_Minh`) into domain functions.
- **Domain logic** is pure TypeScript in `supabase/functions/_shared/domain/`: no imports from Supabase,
  React or Deno; explicit `.ts` import extensions (Deno-compatible). The web app imports it as `@domain/...`.
  BR formulas are implemented **once** there. SQL may duplicate a rule only for enforcement (e.g. CHECK constraints)
  and then a test must cover both.
- **Statuses** are the exact BR-02 enum: `not_started, in_progress, submitted, late, self_marked, graded, excused, missed`.
- **Mobile-first CSS**: design at 360 px first; touch targets ≥ 44 px; status chips always icon/text + colour.
- **Privacy**: never put scores in notifications (G02); never select other students' data on student/guardian
  screens (BR-06); never log tokens, phone numbers or email bodies; logs carry `tenant_id` + `request_id`.
- **Migrations**: one concern per file, timestamped; additive changes; RLS enabled in the same migration that creates a table.
- **Edge Functions**: validate input, return JSON `{ error: { code, message } }` with proper status (401/403/404/422);
  use the service role only after checking authorisation explicitly. Database errors go through `dbError()` /
  `domain/errors.ts fromPgError()`; every error response is logged once with `request_id`.
- **SQL errors**: raise business errors with `app.raise_error('<area>.<rule>', jsonb_detail)` only; add the code to
  `public.error_catalog` (new migration) **and** `domain/errors.ts` (`errors.test.ts` checks they match). Name every
  CHECK constraint after its rule.
- **New tables / views**: RLS on, explicit GRANTs, views `with (security_invoker = true)`.
- **Commits/PRs**: reference requirement codes; keep PRs small; update this file when a rule changes.

## 10. Testing

- `npm test` — Vitest for domain + web. `npm run coverage` enforces **≥ 80%** lines/branches on
  `supabase/functions/_shared/domain/**` (NFR-M01).
- `scripts/test-db.sh` — creates a throwaway Postgres cluster, stubs the Supabase `auth` schema,
  applies all migrations, and runs `supabase/tests/*.sql` (RLS isolation, BR constraints, report immutability).
- Permission matrix: `permissions.test.ts` checks every role × permission cell against the migration seed.
- Personalization analysis: `personalization.test.ts` (split, BR-03 per period, standard-level quiz, paired CI and
  verdicts, caveats, pseudonymisation), `api/analytics.test.ts` (permission, agent loop, nothing identifying sent to the
  model, DeepSeek client), `supabase/tests/personalization_analytics.test.sql`, `apps/web/src/pages/impact.test.tsx`.
- Web homework: `quiz.test.ts` (validation, grading per kind, reveal), `api/homework.test.ts` (routes),
  `supabase/tests/homework.test.sql` (class scope, keys hidden from students, attempt cap, image tenant check).
- DB hardening: `supabase/tests/db_hardening.test.sql` (revocation, tenant suspension, BR-02 transitions, grades,
  consent, class scope, views, files, grants, INSERT … RETURNING) and `errors.test.ts` (catalog mirror + mapping).
  On a machine without Postgres: `docker run --rm -v "$PWD":/repo:ro postgres:17 bash -c 'cp -r /repo /tmp/r && /tmp/r/scripts/test-db.sh'`.
- Web tests run on a fixed clock (`apps/web/src/test-setup.ts`: Wednesday 10:00 tenant time) because demo data is
  built around "today"; weekend behaviour has its own files in `src/pages/weekend/`, each setting the time in
  `vi.hoisted` before the demo store loads. Never let a web test depend on the real date.
- Required test cases per rule: boundary times (23:59 vs 00:00, Sunday 11:59 vs 12:00), quiet-hour edges,
  excused-only weeks (division by zero → rate `null`, shown as "—"), resubmission keeping on-time status,
  band validation (0, 9, 6.25 rejected), IELTS rounding (.25 → .5, .75 → next whole).
- Before a release: k6 load test (NFR-P02), Lighthouse mobile (NFR-P01), axe-core (NFR-U04), Zalo in-app browser check.

## 11. Commands

```bash
npm install                 # installs workspace deps (apps/web)
npm run dev                 # web app on http://localhost:5173 (demo data if no Supabase env)
npm test                    # unit tests
npm run coverage            # tests + coverage thresholds
npm run typecheck && npm run lint
npm run build
scripts/test-db.sh          # migrations + RLS tests on a throwaway Postgres
npx supabase start          # local Supabase stack (needs Docker)
npx supabase db reset       # re-apply migrations + seed locally
npx supabase functions serve
npx supabase db push        # apply migrations to the linked cloud project
npx supabase functions deploy api --no-verify-jwt   # routes verify JWTs themselves
cd supabase/functions && deno task api:dev          # Swagger UI on in-memory data: http://localhost:8787/api/docs
```

Environment (`apps/web/.env.local`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
Edge Function secrets (`supabase secrets set`): `APP_BASE_URL`, `SCHEDULER_SECRET`, `OPS_SECRET`, `PUBLIC_API_URL`,
`ZALO_BOT_TOKEN`, `ZALO_WEBHOOK_SECRET`, optional `ZALO_GROUPS_ENABLED` (default `true`), `ZALO_BOT_API_BASE`.
Web push (optional): `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (`npx web-push generate-vapid-keys`), `VAPID_SUBJECT`
(`mailto:` contact). Email (optional): `RESEND_API_KEY`, `EMAIL_FROM` (sender on a domain verified in Resend).
DA agent (optional): `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` (default `deepseek-flash`), `DEEPSEEK_API_BASE`
(default `https://api.deepseek.com`; any OpenAI-compatible endpoint). Without the key the analysis works and `/ask` is 503.
A channel without its secrets is simply skipped; the web app reads the push key from `GET /api/push/public-key`.
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase.

## 12. Open questions (unresolved — do not lock scope on these)

| Code | Question | Current assumption in code |
|---|---|---|
| Q1 | Are some learners adults with no guardian? ("chị" in the post) | Yes: BR-09 18+ opt-in path is implemented; `students.birth_year` decides. |
| Q2 | Parent/reminder channel: Zalo vs email (vs web push)? | **Answered (Dec 2026): Zalo, both class groups and individual parents.** Implemented with the Zalo Bot Platform (§8 "Zalo channel"). Channel stays an enum per recipient so email/web push can be added. |
| Q3 | Is "em Cốm" a human teaching assistant? | The `assistant` role exists with class scoping; nobody is forced to use it. |
| Q4 | Is 30–60 min the real daily load? | Warning thresholds are tenant config (`dailyLoadMinutes`), warn-only. |
| Q9 | Operating cost ceiling? | Supabase free/Pro tier + email provider; no paid SMS. Revisit before enabling Zalo ZNS. |

Other assumptions: A1 every student has a smartphone + 4G/Wi-Fi; A3 tasks Mon–Sat, Sunday for cutoff;
A4 teacher has rights to uploaded R/L material; IELTS rounding for W/S criteria overall uses the same
rule as the test overall (confirm with teacher).
