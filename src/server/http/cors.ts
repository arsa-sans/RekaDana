import { NextResponse } from "next/server";

const DEFAULT_ALLOWED_ORIGINS = ["https://reka-dana.vercel.app"];

export const CORS_ALLOWED_METHODS = "GET, POST, PATCH, DELETE, OPTIONS";
export const CORS_ALLOWED_HEADERS = "Authorization, Content-Type";

function parseOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "*" || trimmed === "null") return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin === trimmed ? parsed.origin : null;
  } catch {
    return null;
  }
}

function addOriginFromUrl(target: Set<string>, raw: string | undefined): void {
  if (!raw) return;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      target.add(parsed.origin);
    }
  } catch {
    // Ignore malformed environment URLs instead of crashing proxy startup.
  }
}

export function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);

  addOriginFromUrl(allowed, process.env.BETTER_AUTH_URL);

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    addOriginFromUrl(allowed, `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
  }
  if (process.env.VERCEL_URL) {
    addOriginFromUrl(allowed, `https://${process.env.VERCEL_URL}`);
  }

  if (process.env.CORS_ALLOWED_ORIGINS) {
    for (const entry of process.env.CORS_ALLOWED_ORIGINS.split(",")) {
      const origin = parseOrigin(entry);
      if (origin) {
        allowed.add(origin);
      }
    }
  }

  return allowed;
}

export function resolveAllowedOrigin(rawOrigin: string | null): {
  origin: string | null;
  isAllowed: boolean;
} {
  const origin = parseOrigin(rawOrigin);
  if (!origin) {
    return { origin: null, isAllowed: false };
  }

  if (getAllowedOrigins().has(origin)) {
    return { origin, isAllowed: true };
  }

  // Allow local dev servers (including Flutter Web random ports) outside production.
  if (process.env.NODE_ENV !== "production") {
    const parsed = new URL(origin);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return { origin, isAllowed: true };
    }
  }

  return { origin, isAllowed: false };
}

export function applyCorsHeaders(
  response: NextResponse,
  rawOrigin: string | null
): NextResponse {
  const { origin, isAllowed } = resolveAllowedOrigin(rawOrigin);

  response.headers.set("Vary", "Origin");
  response.headers.set("Access-Control-Allow-Methods", CORS_ALLOWED_METHODS);
  response.headers.set("Access-Control-Allow-Headers", CORS_ALLOWED_HEADERS);

  if (isAllowed && origin) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Credentials", "true");
  }

  return response;
}
