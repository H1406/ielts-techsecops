import { shiftWeek } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';
import { currentWeek, formatWeekRange } from '../lib/dates.ts';

/** Previous / this / next week. The week is kept in the URL (?week=YYYY-MM-DD) so it survives reloads and links. */
export function WeekNav({ weekStart, onChange }: { weekStart: string; onChange: (weekStart: string) => void }) {
  const { t } = useTranslation();
  const thisWeek = currentWeek().weekStart;
  return (
    <nav className="weeknav" aria-label={t('calendar.weekNav')}>
      <button type="button" className="btn btn--ghost" onClick={() => onChange(shiftWeek(weekStart, -1))} aria-label={t('calendar.prevWeek')}>‹</button>
      <div className="weeknav__label">
        <strong>{formatWeekRange(weekStart)}</strong>
        {weekStart === thisWeek ? <span className="badge">{t('calendar.thisWeek')}</span>
          : <button type="button" className="btn btn--ghost btn--sm" onClick={() => onChange(thisWeek)}>{t('calendar.backToThisWeek')}</button>}
      </div>
      <button type="button" className="btn btn--ghost" onClick={() => onChange(shiftWeek(weekStart, 1))} aria-label={t('calendar.nextWeek')}>›</button>
    </nav>
  );
}
