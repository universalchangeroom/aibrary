import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

function fetchNoStore(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  return fetch(input, { ...init, cache: "no-store" });
}

function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some(
      (cookie) =>
        cookie.name.startsWith("sb-") && cookie.name.includes("-auth-token")
    );
}

function isPrefetchRequest(request: NextRequest): boolean {
  return (
    request.headers.get("next-router-prefetch") === "1" ||
    request.headers.get("purpose") === "prefetch" ||
    request.headers.get("x-middleware-prefetch") === "1"
  );
}

type CookieToSet = {
  name: string;
  value: string;
  options?: Record<string, unknown>;
};

/**
 * Rate limits / network blips must not wipe sb-*-auth-token via setAll.
 * Only treat definitive auth failures as grounds to apply cookie clears.
 */
function isTransientAuthError(error: {
  message?: string;
  status?: number;
  code?: string;
  name?: string;
} | null): boolean {
  if (!error) return false;

  const status = error.status;
  const code = (error.code ?? "").toLowerCase();
  const message = (error.message ?? "").toLowerCase();
  const name = (error.name ?? "").toLowerCase();

  if (status === 429 || code === "over_request_rate_limit") return true;
  if (name.includes("retryable") || name.includes("fetcherror")) return true;
  if (message.includes("network") || message.includes("fetch failed")) {
    return true;
  }
  if (message.includes("failed to fetch") || message.includes("timeout")) {
    return true;
  }

  return false;
}

/**
 * Refreshes the Supabase Auth session from cookies and returns a response
 * that carries any updated auth cookies. Also redirects unauthenticated
 * visitors away from protected routes.
 *
 * Cookie writes from getUser() are buffered and discarded when Auth returns a
 * transient error (e.g. over_request_rate_limit), so we never Set-Cookie
 * maxAge=0 wipe a still-valid session on /feed after login.
 */
export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Password recovery must stay public — session is established client-side
  // from ?code=… or #access_token=… after the email link lands.
  const isResetPasswordRoute =
    pathname === "/reset-password" || pathname.startsWith("/reset-password/");
  if (isResetPasswordRoute) {
    return NextResponse.next({ request });
  }

  const isShareRoute =
    pathname === "/share" || pathname.startsWith("/share/");

  // No auth cookie → skip Auth entirely (was a major source of /user spam).
  if (!hasSupabaseAuthCookie(request)) {
    if (isShareRoute) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }
    return NextResponse.next({ request });
  }

  // Prefetch / non-GET traffic still carries cookies but does not need a
  // refresh round-trip. Skipping avoids parallel refresh_token races.
  const isDocumentNavigation =
    request.method === "GET" &&
    (request.headers.get("sec-fetch-dest") === "document" ||
      (request.headers.get("accept")?.includes("text/html") ?? false));

  if (
    !isShareRoute &&
    (isPrefetchRequest(request) || !isDocumentNavigation)
  ) {
    return NextResponse.next({ request });
  }

  const authCookiesSnapshot = request.cookies
    .getAll()
    .filter(
      (cookie) =>
        cookie.name.startsWith("sb-") && cookie.name.includes("-auth-token")
    );

  let supabaseResponse = NextResponse.next({
    request,
  });

  const bufferedCookies: CookieToSet[] = [];
  const bufferedHeaders: Record<string, string> = {};

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        fetch: fetchNoStore,
      },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          // Buffer only — apply to the outgoing response after we know getUser
          // did not fail transiently. Still mirror onto the request object so
          // in-flight refresh reads see new values when the call succeeds.
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          bufferedCookies.push(...cookiesToSet);
          Object.assign(bufferedHeaders, headers);
        },
      },
    }
  );

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (isTransientAuthError(error)) {
    // Restore request cookie view and return without Set-Cookie clears.
    authCookiesSnapshot.forEach((cookie) => {
      request.cookies.set(cookie.name, cookie.value);
    });
    console.warn(
      "[middleware] transient auth error; preserving session cookies:",
      error?.message ?? error
    );
    return NextResponse.next({ request });
  }

  if (bufferedCookies.length > 0) {
    supabaseResponse = NextResponse.next({
      request,
    });
    bufferedCookies.forEach(({ name, value, options }) =>
      supabaseResponse.cookies.set(name, value, options)
    );
    Object.entries(bufferedHeaders).forEach(([key, value]) =>
      supabaseResponse.headers.set(key, value)
    );
  }

  if (!user && isShareRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
