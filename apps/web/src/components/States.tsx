import { useTranslation } from 'react-i18next';

export function Loading() {
  const { t } = useTranslation();
  return <p className="muted" role="status">{t('app.loading')}</p>;
}

export function ErrorBox({ onRetry }: { onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="card card--error" role="alert">
      <p>{t('app.error')}</p>
      {onRetry && <button className="btn" onClick={onRetry}>{t('app.retry')}</button>}
    </div>
  );
}

export function Pct({ value }: { value: number | null }) {
  return <>{value === null ? '—' : `${value}%`}</>;
}
