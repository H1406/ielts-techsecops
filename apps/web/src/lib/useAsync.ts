import { useCallback, useEffect, useState } from 'react';

/**
 * Runs `fn` on mount and whenever `deps` change; `reload()` re-runs it in the background.
 * `loading` is true until a result for the *current* deps arrives, so a page never shows data that belongs to
 * other deps (e.g. last week), while `reload()` keeps the current data and any notices on screen.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const key = JSON.stringify(deps);
  const [state, setState] = useState<{ key: string | null; data?: T; error?: Error }>({ key: null });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let active = true;
    fn().then(
      (data) => { if (active) setState({ key, data }); },
      (error: Error) => { if (active) setState({ key, error }); },
    );
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce, key]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const current = state.key === key;
  return { loading: !current, data: current ? state.data : undefined, error: current ? state.error : undefined, reload };
}
