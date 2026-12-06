import { createContext, useContext, useEffect, useState } from 'react';
import { appClient } from '@/api/appClient';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        if (await appClient.auth.isAuthenticated()) {
          const current = await appClient.auth.me();
          if (mounted) setUser(current);
        }
      } catch {
        if (mounted) setUser(null);
      } finally {
        if (mounted) setIsLoadingAuth(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, []);

  return (
    <AuthContext.Provider value={{
      user, isAuthenticated: Boolean(user), isLoadingAuth,
      logout: appClient.auth.logout, navigateToLogin: appClient.auth.redirectToLogin,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth must be used within an AuthProvider.');
  return auth;
}
