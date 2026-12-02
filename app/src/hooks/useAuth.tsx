import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { type AuthCapabilities, type UserInfo, api } from '~/lib/api';
import {
  getServerUrl,
  getStoredAuthHint,
  hydrateClientConfig,
  setAuthToken,
  setServerUrl,
  setStoredAuthHint,
} from '~/lib/server-config';

interface AuthHintPayload {
  user: UserInfo;
  capabilities: AuthCapabilities;
}

interface AuthContextValue {
  user: UserInfo | null;
  capabilities: AuthCapabilities;
  isLoading: boolean;
  isAuthenticated: boolean;
  serverUrl: string;
  updateServerUrl: (nextUrl: string) => Promise<string>;
  completeAuth: (user: UserInfo, token?: string | null) => Promise<void>;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const DEFAULT_CAPABILITIES: AuthCapabilities = {
  hasCloudflareAiBinding: false,
  hasSystemOpenAi: false,
  supportsVision: false,
  systemSupportsVision: false,
  followUpSuggestionsEnabled: true,
  systemFollowUpSuggestionsEnabled: true,
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserInfo | null>(null);
  const [capabilities, setCapabilities] = useState<AuthCapabilities>(DEFAULT_CAPABILITIES);
  const [isLoading, setIsLoading] = useState(true);
  const [serverUrlState, setServerUrlState] = useState<string>(getServerUrl());

  const refresh = useCallback(async () => {
    try {
      const res = await api.me();
      setUser((prev) => (JSON.stringify(prev) === JSON.stringify(res.user) ? prev : res.user));
      setCapabilities((prev) =>
        JSON.stringify(prev) === JSON.stringify(res.capabilities) ? prev : res.capabilities
      );
      await setStoredAuthHint<AuthHintPayload>({ user: res.user, capabilities: res.capabilities });
    } catch {
      await Promise.all([setAuthToken(null), setStoredAuthHint(null)]);
      setUser(null);
      setCapabilities(DEFAULT_CAPABILITIES);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      await hydrateClientConfig();
      if (!active) return;
      setServerUrlState(getServerUrl());
      const hint = await getStoredAuthHint<AuthHintPayload>();
      if (hint && active) {
        setUser(hint.user);
        setCapabilities({ ...DEFAULT_CAPABILITIES, ...hint.capabilities });
        setIsLoading(false);
      }
      await refresh();
    })();
    return () => {
      active = false;
    };
  }, [refresh]);

  const completeAuth = useCallback(
    async (nextUser: UserInfo, token?: string | null) => {
      if (token) {
        await setAuthToken(token);
      }
      setUser(nextUser);
      await refresh();
    },
    [refresh]
  );

  const updateServerUrl = useCallback(async (nextUrl: string) => {
    const normalized = await setServerUrl(nextUrl);
    setServerUrlState(normalized);
    return normalized;
  }, []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // Ignore network errors when signing out locally
    }
    await Promise.all([setAuthToken(null), setStoredAuthHint(null)]);
    setUser(null);
    setCapabilities(DEFAULT_CAPABILITIES);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        capabilities,
        isLoading,
        isAuthenticated: Boolean(user),
        serverUrl: serverUrlState,
        updateServerUrl,
        completeAuth,
        refresh,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
