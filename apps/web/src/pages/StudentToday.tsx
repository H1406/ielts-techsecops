import { canSelfMark, completionStats, isCompleted } from '@domain/mod.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PushToggle } from '../components/PushToggle.tsx';
import { ErrorBox, Loading } from '../components/States.tsx';
import { StatusChip } from '../components/StatusChip.tsx';
import { getStudentWeek, selfMarkTask } from '../lib/api.ts';
import { formatTime } from '../lib/dates.ts';
import { useAsync } from '../lib/useAsync.ts';
import type { TaskItem } from '../lib/types.ts';

/** FR-D01: "Today" is the first screen — today's tasks, overdue tasks this week, time to due. Own data only (BR-06). */
export default function StudentToday() {
  const { t } = useTranslation();
  const { data, loading, error, reload } = useAsync(getStudentWeek);
  const [overrides, setOverrides] = useState<Record<string, TaskItem['status']>>({});
  if (loading) return <Loading />;
  if (error || !data) return <ErrorBox onRetry={reload} />;

  const tasks = data.tasks.map((x) => ({ ...x, status: overrides[x.id] ?? x.status }));
  const todays = tasks.filter((x) => x.taskDate === data.today);
  const overdue = tasks.filter((x) => x.taskDate < data.today && !isCompleted(x.status) && x.status !== 'excused');
  const upcoming = tasks.filter((x) => x.taskDate > data.today);
  const released = tasks.filter((x) => x.taskDate <= data.today);
  const stats = completionStats(released.map((x) => ({ status: x.status, dueAt: new Date(x.dueAt) })));

  const onSelfMark = async (id: string) => {
    const status = await selfMarkTask(id);
    setOverrides((o) => ({ ...o, [id]: status }));
  };

  return (
    <div className="stack-lg">
      <header>
        <h1>{t('today.greeting', { name: data.studentName })}</h1>
        <p className="muted">{t('today.weekProgress', { done: stats.completed, total: stats.assigned - stats.excused })}</p>
        <progress max={100} value={stats.completionPct ?? 0} aria-label={t('report.completion')} />
      </header>

      <TaskSection title={t('today.todayTasks')} tasks={todays} empty={t('today.noneToday')} onSelfMark={onSelfMark} />
      {overdue.length > 0 && <TaskSection title={t('today.overdue')} tasks={overdue} onSelfMark={onSelfMark} />}
      {upcoming.length > 0 && <TaskSection title={t('today.upcoming')} tasks={upcoming} muted />}
      <PushToggle />
    </div>
  );
}

function TaskSection({ title, tasks, empty, onSelfMark, muted }: {
  title: string; tasks: TaskItem[]; empty?: string; onSelfMark?: (id: string) => Promise<void>; muted?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <section className="stack">
      <h2>{title}</h2>
      {tasks.length === 0 && empty && <p className="card muted">{empty}</p>}
      {tasks.map((task) => {
        const open = !isCompleted(task.status) && task.status !== 'excused' && task.status !== 'missed';
        return (
          <article key={task.id} className={`card task${muted ? ' task--muted' : ''}`}>
            <div className="task__head">
              <span className="badge">{t(`skill.${task.skill}`)}</span>
              <StatusChip status={task.status} />
            </div>
            <h3><Link to={`/task/${task.id}`} className="plain-link">{task.title}</Link></h3>
            <p className="muted small">
              {t('today.minutes', { count: task.estMinutes })} · {t('today.dueIn', { time: formatTime(task.dueAt) })}
            </p>
            <p className="small">{t(`today.evidenceHint.${task.evidenceType}`)}</p>
            {open && onSelfMark && (
              // BR-04: the tick only exists on self-mark tasks; W/S/R/L need real evidence.
              canSelfMark(task.evidenceType)
                ? <button className="btn btn--primary" onClick={() => void onSelfMark(task.id)}>{t('today.markDone')}</button>
                : <Link className="btn" to={`/task/${task.id}`}>{t('today.doTask')}</Link>
            )}
          </article>
        );
      })}
    </section>
  );
}
