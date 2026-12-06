-- teacher_alerts.class_id had no foreign key, so PostgREST could not embed `class:classes(name)` and the
-- teacher dashboard query failed with PGRST200 (FR-G04, FR-I01). Same tenant-scoped pattern as student_id.
alter table public.teacher_alerts
  add constraint teacher_alerts_class_fk
  foreign key (tenant_id, class_id) references public.classes (tenant_id, id) on delete cascade;

create index teacher_alerts_class_idx on public.teacher_alerts (class_id);
