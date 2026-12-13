"use client";

import { useEffect, useRef } from "react";

import { createClient } from "@/lib/supabase/client";

function verificationErrorSlug(message: string | undefined): string {
  const text = (message ?? "").toLowerCase();
  if (
    text.includes("pkce") ||
    text.includes("code verifier") ||
    text.includes("both auth code and code verifier")
  ) {
    return "pkce_mismatch";
  }
  return "verification_failed";
}

/**
 * Handles auth links that land on the app with PKCE `?code=` or recovery
 * tokens in the URL hash (common when Supabase falls back to Site URL).
 *
 * - type=recovery → /reset-password (form exchanges / sets session)
 * - other ?code= (email confirm, magic link) → exchangeCodeForSession → /feed
 */
export function AuthUrlHandler() {
  const ran = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined" || ran.current) return;
    ran.current = true;

    const { pathname, search, hash } = window.location;
    const onResetPassword =
      pathname === "/reset-password" || pathname.startsWith("/reset-password/");

    // Implicit recovery: #access_token=…&type=recovery
    if (hash && hash.length > 1 && !onResetPassword) {
      const hashParams = new URLSearchParams(hash.replace(/^#/, ""));
      if (hashParams.get("type") === "recovery") {
        window.location.replace(`/reset-password${search}${hash}`);
        return;
      }
    }

    const params = new URLSearchParams(search);
    const code = params.get("code");
    if (!code) return;

    // Reset-password page owns PKCE recovery exchange.
    if (onResetPassword) return;

    if (params.get("type") === "recovery") {
      window.location.replace(`/reset-password${search}${hash}`);
      return;
    }

    void (async () => {
      const supabase = createClient();
      const { error } = await supabase.auth.exchangeCodeForSession(code);

      const clean = new URL(window.location.href);
      clean.searchParams.delete("code");
      clean.searchParams.delete("type");
      window.history.replaceState(
        {},
        "",
        `${clean.pathname}${clean.search}${clean.hash}`
      );

      if (error) {
        console.error("[auth] exchangeCodeForSession failed:", error.message);
        const login = new URL("/login", window.location.origin);
        login.searchParams.set("verified", "0");
        login.searchParams.set("error", verificationErrorSlug(error.message));
        window.location.replace(login.pathname + login.search);
        return;
      }

      window.location.assign("/feed");
    })();
  }, []);

  return null;
}
