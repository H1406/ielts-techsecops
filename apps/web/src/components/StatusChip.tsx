import { SUBMISSION_STATUSES, type SubmissionStatus } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';

// NFR-U04 / FR-I01: status is never colour-only — every chip has a distinct icon and a text label
// (visible, or as the accessible name when compact).
export const STATUS_ICON: Record<SubmissionStatus, string> = {
  not_started: '○', in_progress: '◐', submitted: '✓', late: '⏱', self_marked: '☑', graded: '★', excused: '–', missed: '✕',
};

export function StatusChip({ status, compact = false, label }: { status: SubmissionStatus; compact?: boolean; label?: string }) {
  const { t } = useTranslation();
  const text = t(`status.${status}`);
  const name = label ? `${label}: ${text}` : text;
  return (
    <span className={`chip chip--${status}${compact ? ' chip--compact' : ''}`} title={name} role={compact ? 'img' : undefined} aria-label={compact ? name : undefined}>
      <span aria-hidden="true">{STATUS_ICON[status]}</span>
      {!compact && <span>{text}</span>}
    </span>
  );
}

/** Legend for compact chips: icon + colour + label for all 8 BR-02 states. */
export function StatusLegend() {
  const { t } = useTranslation();
  return (
    <details className="legend">
      <summary>{t('calendar.legend')}</summary>
      <ul className="legend__list">
        {SUBMISSION_STATUSES.map((s) => <li key={s}><StatusChip status={s} /></li>)}
      </ul>
    </details>
  );
}
