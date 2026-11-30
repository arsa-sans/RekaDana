import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http/response";

const uuidSchema = z.string().uuid();

export async function parseJsonBody(
  req: NextRequest,
  requestId: string
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    const data: unknown = await req.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: apiError(
        "BAD_REQUEST",
        "Format data permintaan tidak valid.",
        400,
        {},
        requestId
      ),
    };
  }
}

export async function parseOptionalJsonBody(
  req: NextRequest,
  requestId: string
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    const text = await req.text();
    if (text.trim().length === 0) {
      return { ok: true, data: {} };
    }
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {
        ok: false,
        response: apiError(
          "BAD_REQUEST",
          "Format data permintaan tidak valid.",
          400,
          {},
          requestId
        ),
      };
    }
    return { ok: true, data: parsed };
  } catch {
    return {
      ok: false,
      response: apiError(
        "BAD_REQUEST",
        "Format data permintaan tidak valid.",
        400,
        {},
        requestId
      ),
    };
  }
}

export function validateUuidParam(
  value: string,
  label: string,
  requestId: string
): { ok: true; value: string } | { ok: false; response: NextResponse } {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(
        "BAD_REQUEST",
        `Format ID ${label} tidak valid.`,
        400,
        {},
        requestId
      ),
    };
  }

  return { ok: true, value: parsed.data };
}

export function internalServerError(requestId: string): NextResponse {
  return apiError(
    "INTERNAL_SERVER_ERROR",
    "Terjadi kesalahan internal pada server.",
    500,
    {},
    requestId
  );
}

export function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  if ("code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code;
  }

  if ("cause" in error) {
    return getPgErrorCode((error as { cause?: unknown }).cause);
  }

  return undefined;
}
