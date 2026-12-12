import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { appEnv } from '../lib/env';
import { ApiError, requestJson, setAccessTokenProvider } from '../lib/http';
import { qk, USER_SCOPE } from '../lib/queryKeys';
import { getAuthClient } from '../lib/supabase';
import type { AuthMeDto } from '../types/arena';

export type AuthIntent = 'signin';

export interface AuthUser {
  id: string;
  email: string | null;
}

export interface AuthContextValue {
  /** false until the persisted session has been read. Avoid flashing signed-out UI before that. */
  ready: boolean;
  /** false = no Supabase variables (development only): sign-in is unavailable. */
  authConfigured: boolean;
  /** The Supabase session user, or null. */
  user: AuthUser | null;
  /** Scope of user-level query keys (see lib/queryKeys.ts). Stable across token refreshes. */
  userId: string | null;
  /** The server accepts this client as an authenticated user. */
  isAuthenticated: boolean;
  /** Server-side role from GET /api/auth/me. Only hides controls; the server enforces authorization. */
  isAdmin: boolean;
  me: AuthMeDto | undefined;
  verifyingRole: boolean;
  roleUnavailable: boolean;
  refreshRole: () => void;
  /** A session exists but the server answered "not authenticated" for it. */
  serverRejectedSession: boolean;
  authModal: { open: boolean; mode: AuthIntent };
  openAuth: (mode?: AuthIntent) => void;
  closeAuth: () => void;
  /** Returns true when signed in; otherwise opens the sign-in dialog and returns false. */
  requireAuth: () => boolean;
  signOut: () => Promise<void>;
  /** true after the user arrived through a password-recovery e-mail link: show the "set new password" form. */
  passwordRecovery: boolean;
  finishPasswordRecovery: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Read once at load, before Supabase removes the tokens from the URL. */
const arrivedByRecoveryLink =
  typeof window !== 'undefined' && /type=recovery/.test(`${window.location.hash}${window.location.search}`);

/** Refresh the token through Supabase when it expires within this window. */
const TOKEN_REFRESH_MARGIN_MS = 30_000;

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const sessionRef = useRef<Session | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState<boolean>(!appEnv.authConfigured);
  const [authModal, setAuthModal] = useState<{ open: boolean; mode: AuthIntent }>({ open: false, mode: 'signin' });
  const [passwordRecovery, setPasswordRecovery] = useState(false);

  useEffect(() => {
    const client = getAuthClient();

    // The token lives in a ref and is read at request time. It is not React state and not part of any
    // query key, so the hourly refresh neither re-renders views nor invalidates caches.
    setAccessTokenProvider(async (forceRefresh) => {
      const session = sessionRef.current;
      if (!session) return null;
      const expiresAtMs = (session.expires_at ?? 0) * 1000;
      if ((!forceRefresh && expiresAtMs - Date.now() > TOKEN_REFRESH_MARGIN_MS) || !client) return session.access_token;
      try {
        const { data } = forceRefresh ? await client.auth.refreshSession() : await client.auth.getSession();
        if (sessionRef.current?.user.id !== session.user.id || data.session?.user.id !== session.user.id) return null;
        return data.session?.access_token ?? null;
      } catch {
        return null;
      }
    });

    if (!client) return undefined;
    let alive = true;

    const apply = (session: Session | null) => {
      if (sessionRef.current && sessionRef.current.user.id !== session?.user.id) {
        window.dispatchEvent(new Event('tx:session-ended'));
        queryClient.removeQueries({ queryKey: [USER_SCOPE] });
      }
      sessionRef.current = session;
      const next: AuthUser | null = session?.user
        ? { id: session.user.id, email: session.user.email ?? null }
        : null;
      // Keep the same object on token refresh so that nothing downstream re-renders or refetches.
      setUser((prev) => (prev?.id === next?.id && prev?.email === next?.email ? prev : next));
    };

    client.auth
      .getSession()
      .then(({ data }) => {
        if (!alive) return;
        apply(data.session ?? null);
        if (data.session && arrivedByRecoveryLink) setPasswordRecovery(true);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setReady(true);
      });

    // Note: no Supabase call may be awaited inside this callback (it would dead-lock the auth client).
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (!alive) return;
      apply(session ?? null);
      setReady(true);
      if (event === 'PASSWORD_RECOVERY') setPasswordRecovery(true);
      if (event === 'SIGNED_IN') setAuthModal((m) => (m.open ? { ...m, open: false } : m));
      if (event === 'SIGNED_OUT') {
        // Also fires when the user signs out in another tab: drop everything that belonged to the user.
        queryClient.removeQueries({ queryKey: [USER_SCOPE] });
        setPasswordRecovery(false);
      }
    });

    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, [queryClient]);

  const sessionUserId = user?.id ?? null;

  const meQuery = useQuery({
    queryKey: qk.me(sessionUserId),
    queryFn: ({ signal }) => requestJson<AuthMeDto>('/api/auth/me', { signal }),
    enabled: ready,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: (failureCount, error) =>
      !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 2,
  });
  const me = meQuery.data;

  // While /api/auth/me is loading or unavailable, the Supabase session decides. Once the server has
  // answered, the server decides (it is the one that accepts or rejects every request).
  // In local Development anonymous mode, the server sets hasAccount=true so paper trading works without external auth.
  const isAuthenticated = me ? (me.authenticated === true || me.hasAccount === true) : Boolean(user);
  const serverRejectedSession = Boolean(user) && me?.authenticated === false && me?.hasAccount !== true;
  const isAdmin = isAuthenticated && me?.isAdmin === true;
  const userId = isAuthenticated ? (sessionUserId ?? me?.userId ?? null) : null;

  const openAuth = useCallback((mode: AuthIntent = 'signin') => {
    setAuthModal({ open: true, mode });
  }, []);

  const closeAuth = useCallback(() => {
    setAuthModal((m) => ({ ...m, open: false }));
  }, []);

  const requireAuth = useCallback((): boolean => {
    if (isAuthenticated) return true;
    setAuthModal({ open: true, mode: 'signin' });
    return false;
  }, [isAuthenticated]);

  const signOut = useCallback(async () => {
    const client = getAuthClient();
    window.dispatchEvent(new Event('tx:session-ended'));
    try {
      // 'local': end this browser's session only, not the user's sessions on other devices.
      await client?.auth.signOut({ scope: 'local' });
    } catch {
      // Even if the network call fails, the local state below is cleared.
    } finally {
      sessionRef.current = null;
      setUser(null);
      setPasswordRecovery(false);
      // Nothing of the previous user may survive in memory for the next person on this device.
      queryClient.removeQueries({ queryKey: [USER_SCOPE] });
      queryClient.removeQueries({ queryKey: ['auth-me'] });
    }
  }, [queryClient]);

  const finishPasswordRecovery = useCallback(() => setPasswordRecovery(false), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ready,
      authConfigured: appEnv.authConfigured,
      user,
      userId,
      isAuthenticated,
      isAdmin,
      me,
      verifyingRole: meQuery.isPending,
      roleUnavailable: meQuery.isError,
      refreshRole: () => void meQuery.refetch(),
      serverRejectedSession,
      authModal,
      openAuth,
      closeAuth,
      requireAuth,
      signOut,
      passwordRecovery,
      finishPasswordRecovery,
    }),
    [
      ready,
      user,
      userId,
      isAuthenticated,
      isAdmin,
      me,
      meQuery.isPending,
      meQuery.isError,
      meQuery.refetch,
      serverRejectedSession,
      authModal,
      openAuth,
      closeAuth,
      requireAuth,
      signOut,
      passwordRecovery,
      finishPasswordRecovery,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
