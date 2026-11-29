import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { requireEventAccess, requireRole } from "@/server/authorization";
import { internalServerError, validateUuidParam } from "@/server/http/request";
import { apiError, apiPaginated, formatZodErrors } from "@/server/http/response";
import { listEventAuditLogs } from "@/server/modules/reports.service";
import { listAuditLogsQuerySchema } from "@/server/validation/reports";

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

  const roleResult = requireRole(
    access.membership,
    ["bendahara", "ketua_kegiatan"],
    correlationId
  );
  if (!roleResult.ok) return roleResult.response;

  const sp = req.nextUrl.searchParams;
  const parsedQuery = listAuditLogsQuerySchema.safeParse({
    page: sp.get("page") ?? undefined,
    limit: sp.get("limit") ?? undefined,
    offset: sp.get("offset") ?? undefined,
    objectType: sp.get("objectType") ?? undefined,
    action: sp.get("action") ?? undefined,
  });

  if (!parsedQuery.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Parameter kueri log audit tidak valid.",
      422,
      formatZodErrors(parsedQuery.error),
      correlationId
    );
  }

  try {
    const result = await listEventAuditLogs({
      organizationId: access.event.organizationId,
      eventId: access.event.id,
      page: parsedQuery.data.page,
      limit: parsedQuery.data.limit,
      offset: parsedQuery.data.offset,
      objectType: parsedQuery.data.objectType,
      action: parsedQuery.data.action,
    });

    return apiPaginated(result.items, result.pagination, 200, correlationId);
  } catch {
    return internalServerError(correlationId);
  }
}
