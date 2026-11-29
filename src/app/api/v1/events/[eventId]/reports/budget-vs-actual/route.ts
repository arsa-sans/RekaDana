import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { requireEventAccess } from "@/server/authorization";
import { internalServerError, validateUuidParam } from "@/server/http/request";
import { apiSuccess } from "@/server/http/response";
import { getBudgetVsActualReport } from "@/server/modules/reports.service";

type RouteContextParams = {
  params: Promise<{ eventId: string }>;
};

export async function GET(
  req: NextRequest,
  context: RouteContextParams
): Promise<Response> {
  const correlationId = randomUUID();

  const auth = await requireAuth(req, correlationId);
  if (!auth.ok) return auth.response;

  const { eventId } = await context.params;
  const paramValidation = validateUuidParam(eventId, "kegiatan", correlationId);
  if (!paramValidation.ok) return paramValidation.response;

  const access = await requireEventAccess(
    auth.user.id,
    paramValidation.value,
    correlationId
  );
  if (!access.ok) return access.response;

  try {
    const report = await getBudgetVsActualReport(access.event);
    return apiSuccess(report, 200, correlationId);
  } catch {
    return internalServerError(correlationId);
  }
}
