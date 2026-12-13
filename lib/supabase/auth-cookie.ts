/**
 * Browser helpers for verifying that @supabase/ssr wrote the session cookie.
 */

const AUTH_COOKIE_RE = /(?:^|;\s*)sb-[^=]+-auth-token(?:\.\d+)?=/;

export function hasSupabaseAuthCookieInDocument(): boolean {
  if (typeof document === "undefined") return false;
  return AUTH_COOKIE_RE.test(document.cookie);
}

/** Poll briefly so chunked Set-Cookie writes settle before a hard navigation. */
export async function waitForSupabaseAuthCookie(
  timeoutMs = 500
): Promise<boolean> {
  if (hasSupabaseAuthCookieInDocument()) return true;

  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (hasSupabaseAuthCookieInDocument()) return true;
  }

  return hasSupabaseAuthCookieInDocument();
}
