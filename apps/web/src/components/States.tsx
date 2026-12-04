import { useTranslation } from 'react-i18next';

export function Loading() {
  const { t } = useTranslation();
  return <p className="muted" role="status">{t('app.loading')}</p>;
}

export function ErrorBox({ onRetry, message }: { onRetry?: () => void; message?: string }) {
  const { t } = useTranslation();
  return (
    <div className="card card--error" role="alert">
      <p>{message ?? t('app.error')}</p>
      {onRetry && <button className="btn" onClick={onRetry}>{t('app.retry')}</button>}
    </div>
  );
}

export function Pct({ value }: { value: number | null }) {
  return <>{value === null ? '—' : `${value}%`}</>;
}

/** Polite live region for action results ("Đã lưu", errors). */
export function Notice({ kind, text }: { kind: 'ok' | 'error'; text: string }) {
  return <p className={kind === 'ok' ? 'notice notice--ok' : 'notice notice--error'} role={kind === 'error' ? 'alert' : 'status'}>{text}</p>;
}
