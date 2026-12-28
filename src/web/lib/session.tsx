import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Me } from '../../shared/api.ts';
import { api, ApiFailure, onSignedOut } from './api.ts';

interface State {
  /** Undefined while loading, null when nobody is signed in. */
  me: Me | null | undefined;
  needsSetup: boolean;
  failure: unknown;
}
interface Session extends State {
  refresh: () => Promise<void>;
  enter: (me: Me) => void;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ me: undefined, needsSetup: false, failure: null });
  const enter = useCallback((me: Me | null) => setState({ me, needsSetup: false, failure: null }), []);

  const refresh = useCallback(async () => {
    try {
      const { needed } = await api.get<{ needed: boolean }>('/setup');
      if (needed) return setState({ me: null, needsSetup: true, failure: null });
      enter(await api.get<Me>('/me'));
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 401) enter(null);
      else setState((old) => ({ ...old, failure }));
    }
  }, [enter]);

  useEffect(() => {
    onSignedOut(() => enter(null));
    void refresh();
  }, [refresh, enter]);

  const signOut = useCallback(async () => {
    await api.post('/logout');
    enter(null);
  }, [enter]);

  return <SessionContext value={{ ...state, refresh, enter, signOut }}>{children}</SessionContext>;
}

export const useSession = (): Session => useContext(SessionContext)!;
