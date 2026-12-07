import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAuth } from "@/server/auth/session";
import { apiSuccess, apiError } from "@/server/http/response";
import { internalServerError, validateUuidParam } from "@/server/http/request";
import { getEvidenceById } from "@/server/modules/evidence.service";
import { requireMembership } from "@/server/authorization";

type Params = { params: Promise<{ evidenceId: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const requestId = randomUUID();

  const authResult = await requireAuth(req, requestId);
  if (!authResult.ok) return authResult.response;
  const { user } = authResult;

  const { evidenceId } = await params;
  const paramCheck = validateUuidParam(evidenceId, "bukti", requestId);
  if (!paramCheck.ok) return paramCheck.response;

  try {
    const evidence = await getEvidenceById(paramCheck.value);
    if (!evidence) {
      return apiError(
        "EVIDENCE_NOT_FOUND",
        "Bukti tidak ditemukan.",
        404,
        {},
        requestId
      );
    }

    if (!evidence.organizationId) {
      return apiError("FORBIDDEN", "Akses ditolak.", 403, {}, requestId);
    }

    const membershipResult = await requireMembership(
      user.id,
      evidence.organizationId,
      requestId
    );
    if (!membershipResult.ok) return membershipResult.response;

    return apiSuccess(
      {
        id: evidence.id,
        expenseRequestId: evidence.expenseRequestId,
        originalFileName: evidence.originalFileName,
        detectedFileType: evidence.detectedFileType,
        fileSizeBytes: evidence.fileSizeBytes,
        uploadedBy: evidence.uploadedBy,
        createdAt: evidence.createdAt,
      },
      200,
      requestId
    );
  } catch {
    return internalServerError(requestId);
  }
}
