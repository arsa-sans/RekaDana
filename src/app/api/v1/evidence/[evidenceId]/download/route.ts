import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAuth } from "@/server/auth/session";
import { apiSuccess, apiError } from "@/server/http/response";
import { internalServerError, validateUuidParam } from "@/server/http/request";
import { checkRateLimit, getClientIp } from "@/server/http/ratelimit";
import {
  getEvidenceById,
  getPresignedDownloadUrl,
} from "@/server/modules/evidence.service";
import { requireMembership } from "@/server/authorization";

type Params = { params: Promise<{ evidenceId: string }> };

// Presigned URLs expire in 5 minutes (300 seconds).
const PRESIGNED_EXPIRES_SECONDS = 300;

export async function GET(req: NextRequest, { params }: Params) {
  const requestId = randomUUID();

  const authResult = await requireAuth(req, requestId);
  if (!authResult.ok) return authResult.response;
  const { user } = authResult;

  const ip = getClientIp(req.headers);
  if (!checkRateLimit("evidence:download", `${user.id}:${ip}`, 60, 60_000)) {
    return apiError(
      "RATE_LIMIT_EXCEEDED",
      "Terlalu banyak permintaan unduhan. Tunggu sebentar lalu coba lagi.",
      429,
      {},
      requestId
    );
  }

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

    const downloadUrl = await getPresignedDownloadUrl(
      evidence.objectKey,
      PRESIGNED_EXPIRES_SECONDS
    );

    return apiSuccess(
      {
        downloadUrl,
        expiresInSeconds: PRESIGNED_EXPIRES_SECONDS,
        originalFileName: evidence.originalFileName,
        detectedFileType: evidence.detectedFileType,
        fileSizeBytes: evidence.fileSizeBytes,
      },
      200,
      requestId
    );
  } catch {
    return internalServerError(requestId);
  }
}
