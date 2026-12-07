import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAuth } from "@/server/auth/session";
import { apiSuccess, apiError } from "@/server/http/response";
import { internalServerError, validateUuidParam } from "@/server/http/request";
import {
  listEvidenceByExpenseRequest,
  getExpenseRequestOrganizationId,
} from "@/server/modules/evidence.service";
import { requireMembership } from "@/server/authorization";

type Params = { params: Promise<{ requestId: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const requestId = randomUUID();

  const authResult = await requireAuth(req, requestId);
  if (!authResult.ok) return authResult.response;
  const { user } = authResult;

  const { requestId: expenseRequestId } = await params;
  const paramCheck = validateUuidParam(
    expenseRequestId,
    "permintaan pengeluaran",
    requestId
  );
  if (!paramCheck.ok) return paramCheck.response;

  try {
    const organizationId = await getExpenseRequestOrganizationId(paramCheck.value);
    if (!organizationId) {
      return apiError(
        "EXPENSE_REQUEST_NOT_FOUND",
        "Permintaan pengeluaran tidak ditemukan.",
        404,
        {},
        requestId
      );
    }

    const membershipResult = await requireMembership(
      user.id,
      organizationId,
      requestId
    );
    if (!membershipResult.ok) return membershipResult.response;

    const evidenceList = await listEvidenceByExpenseRequest(paramCheck.value);

    return apiSuccess(
      evidenceList.map((e) => ({
        id: e.id,
        expenseRequestId: e.expenseRequestId,
        originalFileName: e.originalFileName,
        detectedFileType: e.detectedFileType,
        fileSizeBytes: e.fileSizeBytes,
        uploadedBy: e.uploadedBy,
        createdAt: e.createdAt,
      })),
      200,
      requestId
    );
  } catch {
    return internalServerError(requestId);
  }
}
