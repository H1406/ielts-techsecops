import { useCallback, useEffect, useState } from 'react';

/** Runs `fn` on mount and whenever `deps` change; `reload()` re-runs it. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [state, setState] = useState<{ loading: boolean; data?: T; error?: Error }>({ loading: true });
  const [nonce, setNonce] = useState(0);
  const key = JSON.stringify(deps);

  useEffect(() => {
    let active = true;
    fn().then(
      (data) => { if (active) setState({ loading: false, data }); },
      (error: Error) => { if (active) setState({ loading: false, error }); },
    );
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce, key]);

  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    setNonce((n) => n + 1);
  }, []);

  return { ...state, reload };
}
