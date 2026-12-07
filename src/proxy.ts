import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { applyCorsHeaders, resolveAllowedOrigin } from "@/server/http/cors";
import { apiError } from "@/server/http/response";

export function proxy(request: NextRequest) {
  const rawOrigin = request.headers.get("origin");
  const { origin, isAllowed } = resolveAllowedOrigin(rawOrigin);

  if (request.method === "OPTIONS") {
    if (rawOrigin !== null && (!origin || !isAllowed)) {
      const forbidden = apiError(
        "CORS_ORIGIN_FORBIDDEN",
        "Origin tidak diizinkan.",
        403,
        {},
        randomUUID()
      );
      forbidden.headers.set("Vary", "Origin");
      return forbidden;
    }

    const preflight = new NextResponse(null, { status: 204 });
    applyCorsHeaders(preflight, rawOrigin);
    preflight.headers.set("Access-Control-Max-Age", "86400");
    return preflight;
  }

  const response = NextResponse.next();
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  response.headers.set("Pragma", "no-cache");
  return applyCorsHeaders(response, rawOrigin);
}

export const config = {
  matcher: "/api/v1/:path*",
};
