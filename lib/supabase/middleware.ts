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

/**
 * Refreshes the Supabase Auth session from cookies and returns a response
 * that carries any updated auth cookies. Also redirects unauthenticated
 * visitors away from protected routes.
 *
 * Uses getClaims() (local JWT verify / JWKS) instead of getUser() so middleware
 * does not hit Auth /user on every RSC flight and server action — that pattern
 * was tripping over_request_rate_limit and clearing sessions.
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

  let supabaseResponse = NextResponse.next({
    request,
  });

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
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
          Object.entries(headers).forEach(([key, value]) =>
            supabaseResponse.headers.set(key, value)
          );
        },
      },
    }
  );

  // Prefer getClaims over getUser: verifies JWT locally when the project uses
  // asymmetric signing keys, instead of calling Auth /user on every request.
  const { data: claimsData } = await supabase.auth.getClaims();
  const hasUser = Boolean(claimsData?.claims?.sub);

  if (!hasUser && isShareRoute) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}
