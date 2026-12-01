"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  apiDemoLogin,
  apiGetSession,
  apiLogin,
  apiLogout,
  apiSignup,
  type AuthUser,
} from "@/lib/api/api.service";

interface AppContextValue {
  user: AuthUser | null;
  isLoadingAuth: boolean;
  refreshSession: () => Promise<void>;
  login: (email: string, password: string) => Promise<AuthUser>;
  signup: (input: {
    fullName: string;
    email: string;
    password: string;
    confirmPassword: string;
  }) => Promise<AuthUser>;
  loginDemo: () => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoadingAuth, setIsLoadingAuth] = useState(true);

  const refreshSession = useCallback(async () => {
    try {
      const session = await apiGetSession();
      setUser(session?.user ?? null);
    } finally {
      setIsLoadingAuth(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiLogin({ email, password });
    setUser(res.user);
    return res.user;
  }, []);

  const signup = useCallback(
    async (input: { fullName: string; email: string; password: string; confirmPassword: string }) => {
      const res = await apiSignup(input);
      setUser(res.user);
      return res.user;
    },
    []
  );

  const loginDemo = useCallback(async () => {
    const res = await apiDemoLogin();
    setUser(res.user);
    return res.user;
  }, []);

  const logout = useCallback(async () => {
    await apiLogout();
    setUser(null);
  }, []);

  return (
    <AppContext.Provider
      value={{
        user,
        isLoadingAuth,
        refreshSession,
        login,
        signup,
        loginDemo,
        logout,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useAppContext must be used inside AppProvider");
  }
  return ctx;
}
