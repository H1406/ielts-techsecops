import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export default function NotFound() {
  const { t } = useTranslation();
  return <main className="auth-page" id="main"><div className="card auth-card"><p>{t('app.notFound')}</p><Link to="/">{t('app.name')}</Link></div></main>;
}
