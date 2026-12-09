# Personalization eval mock data

**MOCK DATA ONLY.** One tenant, `[MOCK] Personalization eval` (`7e570000-0000-4000-8000-000000000001`), built to test
a personalization framework (per-student learning paths): an entrance exam as baseline, skill tags on questions,
a per-student skill map, and three shared difficulty levels per exercise. Never load it into a database with real users.

| File | What it is |
|---|---|
| `content.mjs` | Skill tags, reading passages, listening scenarios, grammar/vocabulary bank, writing/speaking prompts |
| `build.mjs` | Pure builder: the simulated students, their latent abilities and every row (fixed seed `20261209`) |
| `generate.mjs` | `node supabase/mock/personalization/generate.mjs` writes the three files below |
| `schema.sql` | **Proposed** `personalization` schema (not a migration yet: review it first) |
| `seed.sql` | Generated. One transaction: schema, wipe of the previous mock run, all rows, week freeze |
| `wipe.sql` | Generated. Removes the mock tenant and its teacher login only |
| `ground_truth.json` | Generated. What the framework should recover. **Not in the database**, so it cannot leak into the framework |
| `verify.sql` | Read-only sanity checks, including a naive per-tag accuracy baseline |

Same commit ⇒ byte-identical `seed.sql` and `ground_truth.json`. Running `seed.sql` again replaces the mock tenant and
touches nothing else (it refuses to run if that tenant id exists without the `[MOCK]` name).

## Load it

```bash
node supabase/mock/personalization/generate.mjs          # only after editing content/build
psql "$DEV_DATABASE_URL" -f supabase/mock/personalization/seed.sql
psql "$DEV_DATABASE_URL" -f supabase/mock/personalization/verify.sql
psql "$DEV_DATABASE_URL" -f supabase/mock/personalization/wipe.sql   # remove it again
```

Needs the repo migrations applied first and a role that owns `public.audit_log` (e.g. `postgres`): the audit log is
append-only, so the wipe disables that trigger inside its own transaction to delete the mock tenant's audit rows.
Loaded into the Supabase project `ielts-teachsecops-dev` (Singapore), never into `ielts-teachsecops-prod`.

To see it in the web app, make your account an owner of the mock tenant (SQL editor):

```sql
insert into public.memberships (tenant_id, user_id, role_id)
select '7e570000-0000-4000-8000-000000000001', u.id, r.id
  from auth.users u, public.roles r where u.email = '<your email>' and r.key = 'owner' and r.tenant_id is null;
```

## What is in it

- **Calendar (fixed dates, all weeks frozen):** entrance week from Mon 2 Nov 2026 (reading, listening and
  grammar/vocabulary diagnostics, a Writing Task 2 and a Speaking Part 2), then four regular weeks 9 Nov – 5 Dec.
  Baseline assessment 7 Nov, mock tests 21 Nov and 5 Dec.
- **Regular week:** Mon Writing Task 2 · Tue grammar & vocabulary quiz · Wed Speaking Part 2 · Thu reading quiz ·
  Fri listening quiz · Sat self-study (self-mark).
- **Variants:** each quiz is a `personalization.variant_groups` row. Week 1: everyone gets the standard version.
  Weeks 2–4: easier / standard / harder versions; the teacher picks a level from the entrance score (week 2) and moves
  it up at ≥ 85 % or down at ≤ 40 % (weeks 3–4). Every pick is in `variant_assignments` with its reason.
- **3 classes, 17 students** (R1 scale), 141 tasks, 837 tagged questions, 476 submissions covering every BR-02 status
  (submitted, late, self_marked, graded, excused, missed; `in_progress` drafts become `missed` at the freeze),
  quiz attempts with answers and scores (some second attempts, some practice after the cutoff), essays whose text
  shows the student's weakness, W/S grades on the 4 IELTS criteria with teacher comments, late/missed reasons,
  private teacher notes, weekly snapshots.
- Audio submissions store only their length: there are no files in Storage.

## Ground truth and the model behind it

Each student has a base band and a weakness profile over 21 tags (`r.*` reading, `l.*` listening, `w.*` writing
criteria, `s.*` speaking criteria, `g.*` grammar, `v.*` vocabulary):

```
theta[tag, week] = 1.1 * (base_band - 5.5) + severity[tag] + growth(trajectory, tag, week) + small fixed noise
severity: weak -1.5, mild -0.8, strong +0.6
P(correct) = guess + (1 - guess - 0.02) * sigmoid(1.4 * (theta - item difficulty))
W/S criterion band = round_half(base_band + 0.65 * severity + 0.6 * growth + noise)
```

| Student | Class | Intended weak tags | Trajectory | Pattern to notice |
|---|---|---|---|---|
| Nguyễn Hoàng Anh | A | l.numbers_spelling, l.distractor | improving | |
| Trần Minh Khang | A | g.tenses, w.GRA, (s.GRA mild) | plateau | same weakness in quizzes and essays |
| Lê Thu Trang | A | r.tfng, r.inference | improving | |
| Phạm Đức Long | A | v.collocation, v.word_form, w.LR, (s.LR mild) | declining | engagement fades in weeks 3–4 |
| Võ Ngọc Hân | A | none (control) | plateau | |
| Đặng Quốc Việt | A | s.P, s.FC | plateau | skips Speaking tasks |
| Bùi Gia Bảo | B | w.CC, (w.TA mild) | improving | essays lose paragraphs and linkers |
| Hoàng Mai Phương | B | l.distractor, (l.detail mild) | plateau | often late, busy |
| Ngô Thanh Tùng | B | g.articles, g.agreement, (w.GRA mild) | declining | fades |
| Đỗ Khánh Linh | B | (r.vocab_in_context mild); strong r.main_idea, l.detail, w.CC | improving | |
| Huỳnh Tấn Phát | B | r.main_idea, r.detail | late bloomer | low engagement weeks 1–2 |
| Phan Bảo Ngọc | B | s.P | improving | **cold start:** joins week 2, no entrance exam |
| Trịnh Hà My | C | (w.LR, v.collocation mild) | plateau | adult; week 3 excused |
| Lý Nhật Minh | C | s.FC, (s.P mild) | improving | |
| Mai Xuân Thịnh | C | l.numbers_spelling | plateau | |
| Cao Thảo Vy | C | r.tfng, r.inference, (l.distractor mild) | declining | fades |
| Tạ Quang Huy | C | none (control) | plateau | leaves the class after week 3 |

`ground_truth.json` also has `true_mastery_by_week` (per tag, per week: chance of getting a standard single-tag item
right) for rank-correlation scoring, and the observed outcome counts and late reasons per student.

## Suggested evals

- **Weak-tag recovery:** precision/recall@k of the framework's lowest tags vs `weak_tags` (+ `mild_weak_tags`).
- **Calibration:** Spearman between the framework's mastery and `true_mastery_by_week` at week 4.
- **Trajectory:** classify improving / plateau / declining / late_bloomer.
- **Level choice:** weak skills should get `easier`, strong ones `harder`.
- **Traps a naive approach falls into:** `l.distractor` and `r.inference` items are mostly hard-level, so raw accuracy
  is low for everyone (the controls included): a framework must account for item difficulty (`verify.sql` section 4
  shows the naive baseline). The cold-start student must come out as "unknown" before evidence exists; excused weeks
  and the student who left are not weaknesses; skipping Speaking is avoidance, visible in statuses and late reasons.
