import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { handleMemberError } from "@/server/http/member-error";
import { checkRateLimit, getClientIp } from "@/server/http/ratelimit";
import { parseJsonBody } from "@/server/http/request";
import { apiError, apiSuccess, formatZodErrors } from "@/server/http/response";
import { joinOrganizationByInviteCode } from "@/server/modules/members.service";
import { joinOrganizationByCodeSchema } from "@/server/validation/organizations";

export async function POST(req: NextRequest) {
  const requestId = randomUUID();

  const auth = await requireAuth(req, requestId);
  if (!auth.ok) return auth.response;

  const ip = getClientIp(req.headers);
  if (
    !checkRateLimit("org:join:user", `${auth.user.id}:${ip}`, 10, 60_000) ||
    !checkRateLimit("org:join:ip", ip, 25, 60_000)
  ) {
    return apiError(
      "RATE_LIMIT_EXCEEDED",
      "Terlalu banyak percobaan kode undangan. Coba lagi dalam satu menit.",
      429,
      {},
      requestId
    );
  }

  const bodyResult = await parseJsonBody(req, requestId);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = joinOrganizationByCodeSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Kode undangan tidak valid.",
      422,
      formatZodErrors(parsed.error),
      requestId
    );
  }

  try {
    const result = await joinOrganizationByInviteCode({
      userId: auth.user.id,
      code: parsed.data.code,
      requestId,
    });
    return apiSuccess(result, result.alreadyMember ? 200 : 201, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}
