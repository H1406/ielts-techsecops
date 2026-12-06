-- Local development seed ONLY (`npx supabase db reset`). Never run in production.
--
-- Demo tenant "Lớp IELTS cô Linh" with sign-in accounts (magic link: open Mailpit http://127.0.0.1:54324):
--   giaovien@demo.local   owner (teacher)           trogiang@demo.local  assistant, class A only
--   hs.minh@demo.local    student, class A (diligent) hs.bao@demo.local   student, class A (erratic)
--   hs.hoa@demo.local     student, class B (adult, diligent)
-- Guardian report link (Minh's mother): http://localhost:5173/r#DemoGuardianLinkMinh0123456789abcdef
--
-- Every date is relative to "today" in Asia/Ho_Chi_Minh: three closed weeks (frozen, with snapshots and
-- reports), the current week (daily release, mixed statuses, grading queue, BR-11 alerts) and a draft
-- challenge for next week. Re-run `db reset` any day and the data still lines up with the calendar.

-- ---------------------------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                        confirmation_token, recovery_token, email_change_token_new, email_change)
select '00000000-0000-0000-0000-000000000000', u.id::uuid, 'authenticated', 'authenticated', u.email, '', now(),
       '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', u.name), now(), now(), '', '', '', ''
  from (values
    ('aaaaaaaa-0000-4000-8000-000000000001', 'giaovien@demo.local', 'Cô Linh'),
    ('aaaaaaaa-0000-4000-8000-000000000002', 'trogiang@demo.local', 'Cốm (trợ giảng)'),
    ('aaaaaaaa-0000-4000-8000-000000000011', 'hs.minh@demo.local', 'Nguyễn Văn Minh'),
    ('aaaaaaaa-0000-4000-8000-000000000012', 'hs.bao@demo.local', 'Lê Quốc Bảo'),
    ('aaaaaaaa-0000-4000-8000-000000000021', 'hs.hoa@demo.local', 'Trần Thị Hoa')
  ) u(id, email, name);

insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select u.id::text, u.id, jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true), 'email', now(), now(), now()
  from auth.users u where u.email like '%@demo.local';

-- ---------------------------------------------------------------------------------------------
-- Tenant, people, classes
-- ---------------------------------------------------------------------------------------------
insert into public.tenants (id, name) values ('11111111-1111-1111-1111-111111111111', 'Lớp IELTS cô Linh');

insert into public.memberships (id, tenant_id, user_id, role_id)
select v.id::uuid, '11111111-1111-1111-1111-111111111111', v.uid::uuid, r.id
  from (values
    ('bbbbbbbb-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'owner'),
    ('bbbbbbbb-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000002', 'assistant'),
    ('bbbbbbbb-0000-4000-8000-000000000011', 'aaaaaaaa-0000-4000-8000-000000000011', 'student'),
    ('bbbbbbbb-0000-4000-8000-000000000012', 'aaaaaaaa-0000-4000-8000-000000000012', 'student'),
    ('bbbbbbbb-0000-4000-8000-000000000021', 'aaaaaaaa-0000-4000-8000-000000000021', 'student')
  ) v(id, uid, role_key)
  join public.roles r on r.key = v.role_key and r.tenant_id is null;

insert into public.classes (id, tenant_id, name, band_min, band_max, term, schedule) values
  ('22222222-2222-2222-2222-222222222201', '11111111-1111-1111-1111-111111111111', 'IELTS 5.5 → 6.5 (T3-T5)', 5.5, 6.5, 'Khóa 12/2026',
   '[{"isoDow":2,"start":"19:00","end":"21:00"},{"isoDow":4,"start":"19:00","end":"21:00"}]'),
  ('22222222-2222-2222-2222-222222222202', '11111111-1111-1111-1111-111111111111', 'IELTS 6.0 → 7.0 (T7)', 6.0, 7.0, 'Khóa 12/2026',
   '[{"isoDow":6,"start":"09:00","end":"11:30"}]');

insert into public.membership_class_scopes values ('bbbbbbbb-0000-4000-8000-000000000002', '22222222-2222-2222-2222-222222222201');

-- profile: how the student behaves each week (drives statuses below); base: their current band.
create temp table seed_students (id uuid, class_id uuid, user_id uuid, full_name text, birth_year int, phone text,
                                 profile text, base numeric);
insert into seed_students values
  ('33333333-3333-3333-3333-333333333301', '22222222-2222-2222-2222-222222222201', 'aaaaaaaa-0000-4000-8000-000000000011', 'Nguyễn Văn Minh', 2009, '0912 345 601', 'diligent', 6.0),
  ('33333333-3333-3333-3333-333333333303', '22222222-2222-2222-2222-222222222201', 'aaaaaaaa-0000-4000-8000-000000000012', 'Lê Quốc Bảo', 2008, null, 'erratic', 5.0),
  ('33333333-3333-3333-3333-333333333304', '22222222-2222-2222-2222-222222222201', null, 'Đỗ Gia Huy', 2010, null, 'struggling', 5.0),
  ('33333333-3333-3333-3333-333333333305', '22222222-2222-2222-2222-222222222201', null, 'Phạm Ngọc Mai', 2009, null, 'mostly', 5.5),
  ('33333333-3333-3333-3333-333333333302', '22222222-2222-2222-2222-222222222202', 'aaaaaaaa-0000-4000-8000-000000000021', 'Trần Thị Hoa', 1996, '0987 654 302', 'diligent', 7.0),
  ('33333333-3333-3333-3333-333333333306', '22222222-2222-2222-2222-222222222202', null, 'Vũ Minh Tuấn', 2007, null, 'improving', 5.5),
  ('33333333-3333-3333-3333-333333333307', '22222222-2222-2222-2222-222222222202', null, 'Hoàng Linh Chi', 2008, null, 'excused', 6.0);

insert into public.students (id, tenant_id, user_id, full_name, birth_year, phone)
select id, '11111111-1111-1111-1111-111111111111', user_id, full_name, birth_year, phone from seed_students;

insert into public.enrollments (tenant_id, class_id, student_id, joined_on)
select '11111111-1111-1111-1111-111111111111', class_id, id,
       app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) - 35 from seed_students;

-- Guardians: consent recorded (Minh, Huy, Tuấn), pending (Bảo), adult who did not opt in (Hoa). Mai has none.
insert into public.guardians (id, tenant_id, full_name, phone, preferred_channel) values
  ('55555555-0000-4000-8000-000000000301', '11111111-1111-1111-1111-111111111111', 'Nguyễn Thị Lan (mẹ Minh)', '0903 111 301', 'zalo'),
  ('55555555-0000-4000-8000-000000000303', '11111111-1111-1111-1111-111111111111', 'Lê Văn Hùng (bố Bảo)', '0903 111 303', 'zalo'),
  ('55555555-0000-4000-8000-000000000304', '11111111-1111-1111-1111-111111111111', 'Đỗ Thu Hà (mẹ Huy)', '0903 111 304', 'zalo'),
  ('55555555-0000-4000-8000-000000000302', '11111111-1111-1111-1111-111111111111', 'Ngô Đức Anh (chồng Hoa)', '0903 111 302', 'zalo'),
  ('55555555-0000-4000-8000-000000000306', '11111111-1111-1111-1111-111111111111', 'Vũ Thị Nga (mẹ Tuấn)', '0903 111 306', 'zalo');
insert into public.guardian_links (id, tenant_id, student_id, guardian_id, relationship, consent_at, consent_record)
select v.id::uuid, '11111111-1111-1111-1111-111111111111', v.student::uuid, v.guardian::uuid, v.rel,
       case when v.consent then now() - interval '30 days' end,
       case when v.consent then jsonb_build_object('via', 'invite_link', 'text_version', 'invite-v1', 'at', now() - interval '30 days') end
  from (values
    ('56565656-0000-4000-8000-000000000301', '33333333-3333-3333-3333-333333333301', '55555555-0000-4000-8000-000000000301', 'Mẹ', true),
    ('56565656-0000-4000-8000-000000000303', '33333333-3333-3333-3333-333333333303', '55555555-0000-4000-8000-000000000303', 'Bố', false),
    ('56565656-0000-4000-8000-000000000304', '33333333-3333-3333-3333-333333333304', '55555555-0000-4000-8000-000000000304', 'Mẹ', true),
    ('56565656-0000-4000-8000-000000000302', '33333333-3333-3333-3333-333333333302', '55555555-0000-4000-8000-000000000302', 'Chồng', true),
    ('56565656-0000-4000-8000-000000000306', '33333333-3333-3333-3333-333333333306', '55555555-0000-4000-8000-000000000306', 'Mẹ', true)
  ) v(id, student, guardian, rel, consent);

-- Guardian link for Minh's mother (token in the URL fragment; only its SHA-256 is stored).
insert into public.guardian_access_tokens (tenant_id, guardian_link_id, token_hash, expires_at)
values ('11111111-1111-1111-1111-111111111111', '56565656-0000-4000-8000-000000000301',
        sha256(convert_to('DemoGuardianLinkMinh0123456789abcdef', 'UTF8')), now() + interval '30 days');

insert into public.teacher_notes (tenant_id, student_id, author_id, body) values
  ('11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333303', 'aaaaaaaa-0000-4000-8000-000000000001',
   'Hay quên bài Speaking giữa tuần. Đã nhắn bố qua Zalo, hẹn trao đổi lại sau 2 tuần.'),
  ('11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333304', 'aaaaaaaa-0000-4000-8000-000000000001',
   'Đang ôn thi học kỳ ở trường, xin giảm tải đến giữa tháng.');

-- Baseline + latest mock (BR-07 progress)
insert into public.assessments (tenant_id, student_id, kind, taken_on, overall, reading, listening, writing, speaking, created_by)
select '11111111-1111-1111-1111-111111111111', s.id, k.kind::public.assessment_kind,
       app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) - k.days_ago,
       s.base - k.minus, s.base - k.minus + 0.5, s.base - k.minus, s.base - k.minus - 0.5, s.base - k.minus,
       'aaaaaaaa-0000-4000-8000-000000000001'
  from seed_students s cross join (values ('baseline', 40, 0.5), ('mock', 5, 0.0)) k(kind, days_ago, minus)
 where s.profile <> 'excused' or k.kind = 'baseline';

insert into public.challenge_templates (tenant_id, name, payload, created_by) values
  ('11111111-1111-1111-1111-111111111111', 'Tuần chuẩn 6 ngày (W-V-S-R-W-ôn)',
   '{"theme":"","vocab":[],"tasks":[
      {"dayOffset":0,"skill":"writing","title":"Writing Task 2","evidenceType":"text_or_photo","estMinutes":40},
      {"dayOffset":1,"skill":"vocabulary","title":"Flashcards","evidenceType":"self_mark","estMinutes":15},
      {"dayOffset":2,"skill":"speaking","title":"Speaking Part 2","evidenceType":"audio","estMinutes":15},
      {"dayOffset":3,"skill":"reading","title":"Reading quiz","evidenceType":"auto_graded","estMinutes":30},
      {"dayOffset":4,"skill":"writing","title":"Writing Task 1","evidenceType":"text_or_photo","estMinutes":30},
      {"dayOffset":5,"skill":"self_study","title":"Ôn lỗi sai","evidenceType":"self_mark","estMinutes":20}]}',
   'aaaaaaaa-0000-4000-8000-000000000001');

-- ---------------------------------------------------------------------------------------------
-- Four weeks of challenges, tasks, quizzes and submissions
-- ---------------------------------------------------------------------------------------------
do $seed$
declare
  c_tenant constant uuid := '11111111-1111-1111-1111-111111111111';
  c_owner  constant uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  c_tz     constant text := 'Asia/Ho_Chi_Minh';
  v_today  date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_w0     date := app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date);
  v_essay  text := 'In many countries people are worried about this issue. Some argue that governments should act first, '
                || 'while others believe that individuals must change their habits. In my opinion both sides are important. '
                || 'Firstly, governments can make laws and invest in public services, which affects millions of people at once. '
                || 'For example, cheap public transport encourages people to leave their cars at home. Secondly, small daily '
                || 'choices such as recycling and saving energy add up over time. If every family made a few changes, the '
                || 'overall impact would be significant. In conclusion, I believe real progress needs both strong policies and '
                || 'responsible citizens working together.';
  v_themes jsonb := '{"22222222-2222-2222-2222-222222222201": ["Education", "Health", "Technology", "Environment", "Work"],
                      "22222222-2222-2222-2222-222222222202": ["Work", "Travel", "Media", "Urbanisation", "Culture"]}';
  v_week date; v_theme text; v_ch uuid; v_task uuid; v_date date; v_due timestamptz; v_ev timestamptz;
  v_out text; v_ans jsonb; v_score int; v_max int; v_status public.submission_status; v_sub uuid;
  w int; d int; cls uuid; t record; s record;
begin
  foreach cls in array array['22222222-2222-2222-2222-222222222201', '22222222-2222-2222-2222-222222222202']::uuid[] loop
    for w in -3..1 loop
      v_week := v_w0 + 7 * w;
      v_theme := v_themes -> cls::text ->> (w + 3);
      insert into public.challenges (tenant_id, class_id, week_start, theme, status, release_mode, published_at, created_by)
      values (c_tenant, cls, v_week, v_theme,
              case when w = 1 then 'draft' else 'running' end::public.challenge_status,
              case when w < 0 then 'all_at_publish' else 'daily' end::public.release_mode,
              case when w < 1 then v_week - 1 + time '20:00' end, c_owner)
      returning id into v_ch;

      if w >= 0 then
        insert into public.challenge_vocab (tenant_id, challenge_id, term, meaning, example, position)
        select c_tenant, v_ch, x.term, x.meaning, x.example, x.pos
          from (values
            ('sustainable', 'bền vững', 'Cities need sustainable transport.', 0),
            ('emission', 'khí thải', 'Car emissions are rising.', 1),
            ('mitigate', 'giảm nhẹ', 'Trees help mitigate flooding.', 2),
            ('incentive', 'động lực, ưu đãi', 'Tax incentives encourage solar panels.', 3),
            ('long-term', 'dài hạn', 'We need long-term solutions.', 4)) x(term, meaning, example, pos);
      end if;

      for d in 0..(case when w = 1 then 1 else 5 end) loop
        v_date := v_week + d;
        v_due := (v_date::timestamp + time '23:59') at time zone c_tz;
        insert into public.tasks (tenant_id, challenge_id, task_date, skill, title, prompt, evidence_type, est_minutes, due_at,
                                  position, released_at, max_attempts, answer_reveal)
        values (c_tenant, v_ch, v_date,
          (array['writing', 'vocabulary', 'speaking', 'reading', 'writing', 'self_study'])[d + 1]::public.skill,
          (array['Writing Task 2: ' || v_theme, 'Từ vựng: ' || v_theme, 'Speaking Part 2: ' || v_theme,
                 'Reading quiz: ' || v_theme, 'Writing Task 1: biểu đồ', 'Ôn lại lỗi sai trong tuần'])[d + 1],
          (array[
            'Some people think that ' || lower(v_theme) || ' problems should be solved by governments, others by individuals. Discuss both views and give your opinion. Write at least 250 words.',
            'Học 15 từ mới của chủ đề trong app flashcard, mỗi từ đặt 1 câu ví dụ.',
            'Describe an experience related to ' || lower(v_theme) || '. You should say: what it was, when it happened, who was involved, and explain how you felt. Record 1–2 minutes.',
            'Read the passage and answer the questions.' || chr(10) || chr(10) ||
              'A. Over the last decade, cities have tried many ways to cut pollution. Some introduced congestion charges; others invested heavily in buses and trains. '
              || 'B. Plastic waste has not fallen as fast as campaigners hoped: it is down by about a fifth since 2010. '
              || 'C. Experts agree that recycling helps, but it cannot replace reducing what we buy in the first place.',
            'The chart shows the percentage of households with internet access in three countries from 2000 to 2020. Summarise the information. Write at least 150 words.',
            'Xem lại các lỗi giáo viên đã chữa trong tuần, ghi lại 3 lỗi hay gặp nhất.'])[d + 1],
          (array['text_or_photo', 'self_mark', 'audio', 'auto_graded', 'text_or_photo', 'self_mark'])[d + 1]::public.evidence_type,
          (array[40, 15, 15, 30, 30, 20])[d + 1], v_due, d,
          case when w < 0 then v_week - 1 + time '20:00'
               when w = 0 and v_date <= v_today then (v_date::timestamp at time zone c_tz) end,
          case when d = 3 then 2 end, 'after_due')
        returning id into v_task;

        if d = 3 then
          insert into public.task_questions (tenant_id, task_id, position, kind, prompt, options, answer, word_limit, explanation, points) values
            (c_tenant, v_task, 0, 'single', 'What is the main idea of paragraph A?',
             '["Cities ignore pollution", "Cities have tried different ways to reduce pollution", "Buses are too expensive", "Congestion charges failed"]', '1', null,
             'Paragraph A lists several approaches cities used.', 1),
            (c_tenant, v_task, 1, 'multi', 'Which TWO measures are mentioned in paragraph A?',
             '["Congestion charges", "Banning cars", "Free bicycles", "Investment in buses and trains", "Working from home"]', '[0, 3]', null, null, 1),
            (c_tenant, v_task, 2, 'tfng', 'Plastic waste has halved since 2010.', null, '"false"', null, 'It is down by about a fifth, not a half.', 1),
            (c_tenant, v_task, 3, 'ynng', 'The writer believes recycling alone is enough.', null, '"no"', null, null, 1),
            (c_tenant, v_task, 4, 'gap', 'Experts say we should reduce what we ______ in the first place.', null, '["buy", "purchase"]', 1, null, 2);
        end if;

        if v_task is not null and (w < 0 or (w = 0 and v_date <= v_today)) then
          perform app.ensure_submissions(v_task);
        end if;
        select * into t from public.tasks where id = v_task;

        -- Outcomes only for work whose day has passed (today's tasks are still open).
        continue when not (w < 0 or (w = 0 and v_date < v_today));
        for s in select * from seed_students where class_id = cls loop
          v_out := case s.profile
            when 'diligent'   then 'ontime'
            when 'mostly'     then case when d = 2 then 'late' else 'ontime' end
            when 'erratic'    then case when d in (2, 3) then 'none' when d = 4 then 'late' else 'ontime' end
            when 'improving'  then case when w <= -2 and d >= 2 then 'none' when w = -1 and d = 1 then 'late' else 'ontime' end
            when 'excused'    then case when w = -2 and d = 0 then 'excused' when d = 5 then 'none' else 'ontime' end
            when 'struggling' then case when w = -3 and d <= 1 then 'ontime' when w = -1 and d = 1 then 'late' else 'none' end
          end;
          select id into v_sub from public.submissions where task_id = v_task and student_id = s.id;
          continue when v_out = 'none' or v_sub is null;

          if v_out = 'excused' then
            update public.submissions set status = 'excused', excused_by = c_owner where id = v_sub;
            continue;
          end if;
          v_ev := case when v_out = 'late' then least(t.due_at + interval '9 hours', now() - interval '1 minute') else t.due_at - interval '5 hours' end;
          if v_out = 'late' and v_ev <= t.due_at then v_out := 'ontime'; v_ev := t.due_at - interval '5 hours'; end if;
          v_ev := least(v_ev, now() - interval '1 minute');

          if t.evidence_type = 'text_or_photo' then
            insert into public.submission_versions (tenant_id, submission_id, body_text, word_count, created_at)
            values (c_tenant, v_sub, v_essay, array_length(regexp_split_to_array(v_essay, '\s+'), 1), v_ev);
          elsif t.evidence_type = 'audio' then
            insert into public.submission_versions (tenant_id, submission_id, audio_seconds, created_at) values (c_tenant, v_sub, 75, v_ev);
          elsif t.evidence_type = 'auto_graded' then
            v_ans := jsonb_build_object();
            v_score := 0; v_max := 0;
            for t in select * from public.task_questions where task_id = v_task order by position loop
              v_max := v_max + t.points;
              -- Diligent students answer everything right; others miss the gap question.
              if s.profile = 'diligent' or t.kind <> 'gap' then
                v_ans := v_ans || jsonb_build_object(t.id::text, case when t.kind = 'gap' then t.answer -> 0 else t.answer end);
                v_score := v_score + t.points;
              else
                v_ans := v_ans || jsonb_build_object(t.id::text, 'cars'::text);
              end if;
            end loop;
            select * into t from public.tasks where id = v_task;
            insert into public.submission_versions (tenant_id, submission_id, answers, score, max_score, created_at)
            values (c_tenant, v_sub, v_ans, v_score, v_max, v_ev);
          end if;

          v_status := case when t.evidence_type = 'self_mark' then 'self_marked' when v_out = 'late' then 'late' else 'submitted' end;
          update public.submissions
             set status = v_status, evidence_at = v_ev,
                 late_reason = case when v_out = 'late' then 'busy_exam' end,
                 self_mark_note = case when t.evidence_type = 'self_mark' then 'Đã làm xong' end
           where id = v_sub;

          -- Grading: all past W/S work; this week only Monday's essay of the two diligent students.
          if t.skill in ('writing', 'speaking') and (w < 0 or (d = 0 and s.profile = 'diligent')) then
            insert into public.grades (tenant_id, submission_id, criteria, overall, comment, graded_by)
            values (c_tenant, v_sub,
                    case when t.skill = 'writing'
                         then jsonb_build_object('TA', s.base, 'CC', s.base + 0.5, 'LR', s.base, 'GRA', s.base - 0.5)
                         else jsonb_build_object('FC', s.base + 0.5, 'LR', s.base, 'GRA', s.base - 0.5, 'P', s.base) end,
                    s.base,
                    case when s.base >= 6.5 then 'Bài tốt: lập luận rõ, từ vựng đa dạng. Chú ý câu phức.'
                         else 'Ý ổn nhưng cần thêm ví dụ cụ thể và từ nối (however, moreover).' end,
                    c_owner);
          end if;
        end loop;
      end loop;
    end loop;
  end loop;

  -- Close the three past weeks: unsubmitted work becomes 'missed', snapshots are frozen (BR-05, BR-10).
  for w in -3..-1 loop
    perform app.freeze_week(c_tenant, v_w0 + 7 * w);
  end loop;
end $seed$;

-- ---------------------------------------------------------------------------------------------
-- Weekly reports (FR-H): week −2 all sent; week −1 mixed so the review screen has work to do.
-- ---------------------------------------------------------------------------------------------
insert into public.weekly_reports (tenant_id, student_id, week_start, data, body_text, teacher_note, status, reviewed_by, sent_at)
select '11111111-1111-1111-1111-111111111111', s.id, ws.week_start, x.data,
       format('Báo cáo tuần %s của %s.', ws.week_start, s.full_name) || chr(10) ||
       format('Hoàn thành %s/%s nhiệm vụ (%s), đúng hạn %s.', ws.completed, ws.assigned - ws.excused,
              coalesce(ws.completion_pct || '%', '—'), coalesce(ws.on_time_pct || '%', '—')) ||
       case when cardinality(x.missed) > 0 then chr(10) || 'Chưa làm: ' || array_to_string(x.missed, ', ') || '.' else '' end,
       case when s.profile = 'mostly' and ws.week_start = app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) - 7
            then 'Mai tiến bộ rõ ở Writing, cố gắng nộp bài nói đúng hạn nhé!' end,
       st.status::public.report_status,
       case when st.status <> 'draft' then 'aaaaaaaa-0000-4000-8000-000000000001'::uuid end,
       case when st.status = 'sent' then (ws.week_start + 6 + time '19:00') at time zone 'Asia/Ho_Chi_Minh' end
  from seed_students s
  join public.weekly_snapshots ws on ws.student_id = s.id
  cross join lateral (
    select case
      when ws.week_start < app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) - 7 then 'sent'
      when s.profile = 'diligent' and s.birth_year > 2000 then 'sent'
      when s.profile = 'erratic' then 'held'
      when s.profile = 'diligent' then 'approved'
      else 'draft' end as status) st
  cross join lateral (
    select array(select t.title from public.tasks t where t.id = any(ws.missed_task_ids) order by t.task_date) as missed,
           jsonb_build_object(
             'studentName', s.full_name, 'weekStart', ws.week_start,
             'completionPct', ws.completion_pct, 'onTimePct', ws.on_time_pct,
             'completed', ws.completed, 'assignable', ws.assigned - ws.excused, 'bySkill', ws.by_skill,
             'trend', (select jsonb_agg(jsonb_build_object('weekStart', p.week_start, 'completionPct', p.completion_pct) order by p.week_start)
                         from public.weekly_snapshots p
                        where p.student_id = s.id and p.week_start between ws.week_start - 21 and ws.week_start),
             'gradedThisWeek', coalesce((select jsonb_agg(jsonb_build_object('title', t.title, 'overall', g.overall) order by t.task_date)
                                          from public.grades g join public.submissions sb on sb.id = g.submission_id
                                          join public.tasks t on t.id = sb.task_id join public.challenges c on c.id = t.challenge_id
                                         where sb.student_id = s.id and c.week_start = ws.week_start), '[]'),
             'gradedSinceLastReport', '[]'::jsonb,
             'missedTitles', to_jsonb(array(select t.title from public.tasks t where t.id = any(ws.missed_task_ids) order by t.task_date))
           ) as data) x
 where ws.week_start >= app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) - 14;

-- ---------------------------------------------------------------------------------------------
-- BR-11 alerts for this week (what detect_alerts would have produced), shown on the dashboard.
-- ---------------------------------------------------------------------------------------------
insert into public.teacher_alerts (tenant_id, student_id, class_id, kind, week_start, detail)
select '11111111-1111-1111-1111-111111111111', x.student_id, x.class_id, 'consecutive_missed', x.week_start,
       jsonb_build_object('days', to_jsonb(x.days[1:2]))
  from (select sb.student_id, c.class_id, c.week_start,
               array_agg(t.task_date order by t.task_date desc) as days
          from public.submissions sb join public.tasks t on t.id = sb.task_id join public.challenges c on c.id = t.challenge_id
         where c.tenant_id = '11111111-1111-1111-1111-111111111111'
           and c.week_start = app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date)
           and t.task_date < (now() at time zone 'Asia/Ho_Chi_Minh')::date
           and sb.status in ('not_started', 'in_progress')
         group by sb.student_id, c.class_id, c.week_start) x
 where cardinality(x.days) >= 2 and x.days[1] - x.days[2] = 1;

insert into public.teacher_alerts (tenant_id, student_id, class_id, kind, week_start, detail)
select '11111111-1111-1111-1111-111111111111', x.student_id, x.class_id, 'low_completion', x.week_start,
       jsonb_build_object('completed', x.completed, 'assignable', x.assignable)
  from (select sb.student_id, c.class_id, c.week_start,
               count(*) filter (where sb.status in ('submitted', 'late', 'self_marked', 'graded'))::int as completed,
               count(*) filter (where sb.status <> 'excused')::int as assignable
          from public.submissions sb join public.tasks t on t.id = sb.task_id join public.challenges c on c.id = t.challenge_id
         where c.tenant_id = '11111111-1111-1111-1111-111111111111'
           and c.week_start = app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date)
           and t.task_date <= app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) + 3
         group by sb.student_id, c.class_id, c.week_start) x
 where (now() at time zone 'Asia/Ho_Chi_Minh')::date > app.week_start_of((now() at time zone 'Asia/Ho_Chi_Minh')::date) + 3
   and x.assignable > 0 and x.completed * 2 < x.assignable;

drop table seed_students;

-- Dev helper: make the calling user (e.g. your own Google account) an owner of the demo tenant.
create or replace function public.dev_claim_demo_tenant() returns void
language sql security definer set search_path = public as $$
  insert into public.memberships (tenant_id, user_id, role_id)
  select '11111111-1111-1111-1111-111111111111', auth.uid(), id from public.roles where key = 'owner' and tenant_id is null
  on conflict do nothing;
$$;
-- Default privileges no longer grant EXECUTE to PUBLIC (20261205000800_least_privilege_grants.sql).
grant execute on function public.dev_claim_demo_tenant() to authenticated;
