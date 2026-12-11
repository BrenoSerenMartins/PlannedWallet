import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { authClient, authStartup } from '../../shared/api/auth-client';
import { demoMode } from '../../shared/api/demo-mode';
const AuthContext = createContext<{ session: Session | null; loading: boolean }>({
  session: null,
  loading: true,
});
export function AuthProvider({ children }: { children: ReactNode }) {
  if (demoMode) {
    const session: Session = {
      access_token: '',
      refresh_token: '',
      expires_in: 0,
      token_type: 'bearer',
      user: {
        id: 'demo-user',
        user_metadata: { full_name: 'Visitante' },
        app_metadata: {},
        aud: '',
        created_at: '',
      },
    };
    return (
      <AuthContext.Provider value={{ session, loading: false }}>{children}</AuthContext.Provider>
    );
  }
  return <LiveAuthProvider>{children}</LiveAuthProvider>;
}
function LiveAuthProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    let ready = false;
    let owner: string | undefined;
    const update = (next: Session | null) => {
      if (!active) return;
      if (owner !== next?.user.id) {
        client.clear();
        owner = next?.user.id;
      }
      setSession(next);
      setLoading(false);
    };
    void authStartup.then(async () => {
      const { data } = await authClient.auth.getSession();
      ready = true;
      update(data.session);
    });
    const { data } = authClient.auth.onAuthStateChange((_event, next) => {
      if (ready) update(next);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [client]);
  return <AuthContext.Provider value={{ session, loading }}>{children}</AuthContext.Provider>;
}
export const useAuth = () => useContext(AuthContext);
