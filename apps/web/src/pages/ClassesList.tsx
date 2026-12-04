import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ErrorBox, Loading, Pct } from '../components/States.tsx';
import { listClasses } from '../lib/api.ts';
import { useAsync } from '../lib/useAsync.ts';

export default function ClassesList() {
  const { t } = useTranslation();
  const { data, loading, error, reload } = useAsync(listClasses);
  if (loading) return <Loading />;
  if (error || !data) return <ErrorBox onRetry={reload} />;
  return (
    <div className="stack-lg">
      <h1>{t('classes.title')}</h1>
      {data.length === 0 && <p className="muted">{t('classes.empty')}</p>}
      <ul className="cards">
        {data.map((c) => (
          <li key={c.id}>
            <Link to={`/teacher/classes/${c.id}`} className="card card--link">
              <h2>{c.name}</h2>
              <p className="muted">
                {c.bandMin !== null && c.bandMax !== null && <>{t('classes.band', { min: c.bandMin, max: c.bandMax })} · </>}
                {t('classes.students', { count: c.studentCount })}
              </p>
              <p><span className="muted">{t('teacher.completion')}: </span><strong><Pct value={c.completionPct} /></strong></p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
