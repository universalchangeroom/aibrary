import { NextResponse, type NextRequest } from "next/server";

/**
 * Zero-auth mode: session refresh and login redirects are disabled.
 * Kept as a no-op so older imports of `updateSession` still compile.
 */
export async function updateSession(request: NextRequest) {
  return NextResponse.next({ request });
}
