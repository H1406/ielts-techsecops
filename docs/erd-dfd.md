# Data model (ERD) and data flows (DFD)

Matches the migrations up to `20261204001100_web_homework.sql` and CLAUDE.md §6 (including **HW. Web homework**).
Diagrams are Mermaid; GitHub renders them inline. Every table below carries `tenant_id` and has RLS enabled
(CLAUDE.md §8 "RLS model"); the diagrams leave `tenant_id` and timestamps out unless they matter.

## 1. ERD: identity, tenancy and permissions (FR-A, R3-ready)

```mermaid
erDiagram
  tenants ||--o{ memberships : "has"
  profiles ||--o{ memberships : "user in tenant"
  roles ||--o{ memberships : "grants"
  roles ||--o{ role_permissions : ""
  permissions ||--o{ role_permissions : ""
  memberships ||--o{ membership_class_scopes : "TA scope"
  classes ||--o{ membership_class_scopes : ""
  tenants ||--o{ invitations : ""
  tenants ||--o{ audit_log : "insert-only (K03)"

  tenants {
    uuid id PK
    text name
    jsonb settings "every time rule (NFR-M02)"
  }
  profiles {
    uuid id PK "= auth.users.id"
    text full_name
  }
  roles {
    uuid id PK
    uuid tenant_id "NULL = system role"
    text key "owner / assistant / student / guardian / centre_manager"
  }
  permissions {
    text key PK
  }
  memberships {
    uuid id PK
    uuid user_id FK
    uuid role_id FK
    bool class_scoped
    text status
  }
  invitations {
    uuid id PK
    text kind
    bytea token_hash "SHA-256, 7 days"
  }
```

## 2. ERD: teaching, homework and work (FR-B, FR-C, FR-D, FR-HW, FR-F, FR-J)

```mermaid
erDiagram
  tenants ||--o{ classes : ""
  classes ||--o{ enrollments : ""
  students ||--o{ enrollments : "joined/left (B04)"
  students ||--o{ guardian_links : "0..2 active"
  guardians ||--o{ guardian_links : ""
  guardian_links ||--o{ guardian_access_tokens : "hashed, 30 days"
  students ||--o{ teacher_notes : "private (B05)"
  students ||--o{ assessments : "baseline / mock / exam"

  classes ||--o{ challenges : "one per week"
  challenge_templates |o--o{ challenges : "from template"
  challenges ||--o{ challenge_vocab : ""
  challenges ||--o{ tasks : "Mon-Sat tasks = homework"
  materials |o--o{ tasks : "R2 material"
  tasks ||--o{ task_questions : "quiz + answer key (HW)"
  tasks ||--o{ task_edits : "C07 log"
  tasks ||--o{ submissions : "one per student"
  students ||--o{ submissions : ""
  submissions ||--o{ submission_versions : "drafts, evidence, quiz attempts"
  submissions ||--o| grades : "W/S grade"

  classes {
    uuid id PK
    text name
    date archived_at
  }
  students {
    uuid id PK
    uuid user_id "set on activation"
    text full_name
    int birth_year
  }
  enrollments {
    uuid class_id FK
    uuid student_id FK
    date joined_on
    date left_on
    text status
  }
  challenges {
    uuid id PK
    uuid class_id FK
    date week_start "Monday"
    text theme
    text status "draft / scheduled / running / closed"
  }
  tasks {
    uuid id PK
    date task_date "Mon-Sat (BR-01)"
    text skill
    text evidence_type "text_or_photo / audio / auto_graded / self_mark (BR-04)"
    timestamptz due_at "<= Sunday cutoff (BR-05)"
    jsonb prompt_media "images in task-media bucket, links"
    int min_words
    int max_attempts "HW; NULL = unlimited"
    text answer_reveal "HW: after_due / after_submit / never"
    timestamptz released_at
  }
  task_questions {
    uuid id PK "stable across edits"
    int position
    text kind "single / multi / tfng / ynng / gap"
    text prompt
    jsonb options
    jsonb answer "KEY: no student policy"
    int word_limit
    text explanation
    int points
  }
  submissions {
    uuid id PK
    text status "BR-02 enum"
    timestamptz evidence_at "first qualifying (D05)"
    text late_reason
  }
  submission_versions {
    uuid id PK
    text body_text
    text_array file_paths "photos / audio in submissions bucket"
    int audio_seconds
    bool is_draft
    jsonb answers "HW quiz attempt"
    int score
    int max_score
  }
  grades {
    uuid submission_id FK
    jsonb criteria
    numeric overall
    text comment
  }
```

Storage buckets (private, signed URLs only): `submissions/<tenant>/<student>/<submission>/…` (W photos, S audio),
`task-media/<tenant>/<file>` (homework prompt images; a student can read one only if it is attached to a task they can
see), `materials/<tenant>/<material>/…` (R2).

## 3. ERD: weekly loop, messaging and jobs (FR-G, FR-H, NFR-R02)

```mermaid
erDiagram
  students ||--o{ weekly_snapshots : "frozen Sun 12:00"
  students ||--o{ weekly_reports : "immutable once sent (BR-12)"
  weekly_reports ||--o{ report_deliveries : "per recipient"
  guardian_links |o--o{ report_deliveries : ""
  students ||--o{ notifications : "BR-08 counters, graded, task_edited"
  students ||--o{ teacher_alerts : "BR-11, 1 per kind/week"
  tenants ||--o{ zalo_link_codes : ""
  tenants ||--o{ zalo_chats : "private or group"
  zalo_chats ||--o{ zalo_outbox : "dedupe_key"
  tenants ||--o{ job_runs : "job x run_key exactly-once"
  profiles ||--o{ push_subscriptions : "web push"
  tenants ||--o{ deletion_log : "K02"
```

## 4. DFD level 0 (context)

```mermaid
flowchart LR
  T([Teacher / TA]) -- "classes, challenges, homework + quiz keys, grades, report review" --> P((IELTS TeachSecOps))
  P -- "dashboard, homework results, alerts digest, grading queue" --> T
  S([Student]) -- "text, photos, audio, quiz answers, self-marks" --> P
  P -- "Today, tasks, quiz questions (no keys), score, feedback" --> S
  P -- "weekly report link (consent only)" --> G([Guardian])
  P <-- "bot messages, /link, /dongy" --> Z[(Zalo Bot Platform)]
  P -- "web push / email" --> N[(Push service / Resend)]
  C([pg_cron]) -- "tick every 5 min" --> P
```

## 5. DFD level 1: web homework (FR-HW) inside the weekly loop

Processes are numbered; data stores are the tables above. Trust boundary: the browser never receives
`task_questions.answer` before the reveal rule allows (FR-E05).

```mermaid
flowchart TB
  T([Teacher / TA])
  S([Student browser])
  subgraph API["Edge Function api (Hono, /api/docs)"]
    P1["1 Assign homework<br/>POST /api/homework<br/>validate BR-01/04/05 + questions"]
    P2["2 Edit homework<br/>PUT /api/homework/{id}<br/>re-score attempts"]
    P3["3 Serve quiz<br/>GET /api/homework/{id}/quiz<br/>strip keys"]
    P4["4 Score attempt<br/>POST /api/homework/{id}/attempts<br/>domain/quiz.ts"]
    P5["5 Results<br/>GET /api/homework/{id}/results"]
  end
  P6["6 Upload evidence<br/>save_draft / submit_work RPC<br/>(text, photos, audio)"]
  P7["7 Release tasks 00:00<br/>job_release_tasks"]
  P8["8 Freeze week Sun 12:00<br/>job_freeze_week, reports"]

  D1[(tasks + challenges)]
  D2[(task_questions: keys)]
  D3[(submissions)]
  D4[(submission_versions)]
  D5[(Storage: task-media, submissions)]
  D6[(weekly_snapshots / reports)]

  T -- "classes, day, due, prompt, images, questions + keys" --> P1
  T -- "prompt images" --> D5
  P1 -- "hw_create_homework (can_class check)" --> D1
  P1 --> D2
  T -- "changes" --> P2 --> D2
  P2 -- "new scores" --> D4
  P7 -- "released_at, ensure_submissions" --> D1 & D3
  S -- "open task" --> P3
  D2 -- "questions + keys (service role)" --> P3
  P3 -- "questions WITHOUT keys" --> S
  S -- "answers" --> P4
  D2 --> P4
  P4 -- "hw_record_attempt: answers, score" --> D4
  P4 -- "status submitted/late/missed (BR-05)" --> D3
  P4 -- "score; keys only if reveal allows" --> S
  S -- "typed text, photos ≤5 × 2 MB, audio" --> P6
  P6 --> D5 & D4 & D3
  D3 & D4 & D2 --> P5 -- "status chips, scores, per-question correct %" --> T
  D3 -- "BR-03 completion (one formula)" --> P8 --> D6
```

### Data flow rules that the diagrams encode

- **One completion formula.** A homework is a task; its submission status feeds BR-03 exactly like any other task, so
  quizzes and photo uploads count in the dashboard, alerts (BR-11) and weekly reports with no special case.
- **Keys stay server-side.** `task_questions` has staff-only RLS policies; students reach questions only through process 3,
  which drops `answer` and `explanation`. Process 4 is the only place a score is computed.
- **Students see only their own data (BR-06).** Process 3/4 resolve the student from the caller's JWT; results (process 5)
  are staff-only and class-scoped for a TA.
- **Images.** Prompt images go to `task-media/<tenant>/…`; a path outside the task's tenant is refused. Student evidence
  photos go to `submissions/<tenant>/<student>/…` and are readable by that student and staff who can reach the student.
