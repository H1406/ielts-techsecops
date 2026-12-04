import type { SubmissionStatus } from '@domain/mod.ts';
import { useTranslation } from 'react-i18next';

// NFR-U04 / FR-I01: status is never colour-only — every chip has an icon and a text label.
const ICON: Record<SubmissionStatus, string> = {
  not_started: '○', in_progress: '◐', submitted: '✓', late: '⏱', self_marked: '☑', graded: '★', excused: '–', missed: '✕',
};

export function StatusChip({ status, compact = false }: { status: SubmissionStatus; compact?: boolean }) {
  const { t } = useTranslation();
  const label = t(`status.${status}`);
  return (
    <span className={`chip chip--${status}`} title={label} aria-label={compact ? label : undefined}>
      <span aria-hidden="true">{ICON[status]}</span>
      {!compact && <span>{label}</span>}
    </span>
  );
}
