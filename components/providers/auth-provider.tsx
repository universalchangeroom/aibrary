"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Session, User } from "@supabase/supabase-js";

export type AuthContextValue = {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
};

const AuthContext = createContext<AuthContextValue>({
  user: null,
  session: null,
  isLoading: false,
});

/**
 * Zero-auth stub: always signed out. Kept so legacy `useAuth()` call sites
 * compile while gates are removed.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const value = useMemo<AuthContextValue>(
    () => ({ user: null, session: null, isLoading: false }),
    []
  );

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
