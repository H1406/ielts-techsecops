import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** Bottom sheet on mobile, side card on wide screens. Focus moves in on open and Escape closes. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="sheet" role="dialog" aria-modal="false" aria-labelledby="sheet-title" tabIndex={-1} ref={ref}>
      <div className="sheet__head">
        <h2 id="sheet-title">{title}</h2>
        <button type="button" className="btn btn--ghost" onClick={onClose} aria-label={t('app.close')}>{'✕'}</button>
      </div>
      {children}
    </div>
  );
}
