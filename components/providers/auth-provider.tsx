"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Session, User } from "@supabase/supabase-js";

import { createClient } from "@/lib/supabase/client";

export type AuthContextValue = {
  user: User | null;
  session: Session | null;
  isLoading: boolean;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/** Min gap between focus/visibility session re-checks (avoids Auth spam). */
const SESSION_RECHECK_THROTTLE_MS = 15_000;

/**
 * Events that should install a non-null session into React state.
 * INITIAL_SESSION is intentionally omitted here — bootstrap uses getSession(),
 * and a transient INITIAL_SESSION null (rate-limit / aborted recover) must not
 * wipe a session we already confirmed.
 */
const SESSION_UPDATE_EVENTS = new Set([
  "SIGNED_IN",
  "TOKEN_REFRESHED",
  "USER_UPDATED",
  "PASSWORD_RECOVERY",
  "MFA_CHALLENGE_VERIFIED",
]);

/**
 * Provides the current Supabase auth session to the client tree.
 *
 * Bootstraps from cookie storage via getSession(), then follows
 * onAuthStateChange — but only clears the user on an explicit SIGNED_OUT.
 * Also re-reads cookies on focus/visibility (throttled) so a session
 * established in another tab or after a hard login navigation is picked up.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const supabase = createClient();
    let isMounted = true;
    let lastRecheckAt = 0;

    function applySession(activeSession: Session | null) {
      setSession(activeSession);
      setUser(activeSession?.user ?? null);
      setIsLoading(false);
    }

    function recheckSessionFromCookies() {
      const now = Date.now();
      if (now - lastRecheckAt < SESSION_RECHECK_THROTTLE_MS) return;
      lastRecheckAt = now;

      void supabase.auth.getSession().then(({ data: { session: activeSession } }) => {
        if (!isMounted) return;
        applySession(activeSession);
      });
    }

    void supabase.auth.getSession().then(({ data: { session: activeSession } }) => {
      if (!isMounted) return;
      lastRecheckAt = Date.now();
      applySession(activeSession);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) return;

      if (event === "SIGNED_OUT") {
        applySession(null);
        return;
      }

      if (nextSession && SESSION_UPDATE_EVENTS.has(event)) {
        applySession(nextSession);
      }
    });

    function onFocus() {
      recheckSessionFromCookies();
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        recheckSessionFromCookies();
      }
    }

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      isMounted = false;
      subscription.unsubscribe();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      isLoading,
    }),
    [user, session, isLoading]
  );

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

/**
 * Access the current auth session from client components.
 * Must be used under <AuthProvider>.
 */
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);

  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }

  return context;
}
