import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAuth } from "@/server/auth/session";
import { apiSuccess, apiError } from "@/server/http/response";
import {
  getEvidenceById,
  getPresignedDownloadUrl,
} from "@/server/modules/evidence.service";
import { requireMembership } from "@/server/authorization";

type Params = { params: Promise<{ evidenceId: string }> };

// Presigned URLs expire in 5 minutes (300 seconds).
// The caller gets a short-lived, authenticated URL — the binary never passes through Next.js.
const PRESIGNED_EXPIRES_SECONDS = 300;

export async function GET(req: NextRequest, { params }: Params) {
  const requestId = randomUUID();

  const authResult = await requireAuth(req, requestId);
  if (!authResult.ok) return authResult.response;
  const { user } = authResult;

  const { evidenceId } = await params;

  const evidence = await getEvidenceById(evidenceId);
  if (!evidence) {
    return apiError("EVIDENCE_NOT_FOUND", "Bukti tidak ditemukan.", 404, {}, requestId);
  }

  // Tenant isolation before giving out any download URL.
  if (!evidence.organizationId) {
    return apiError("FORBIDDEN", "Akses ditolak.", 403, {}, requestId);
  }

  const membershipResult = await requireMembership(
    user.id,
    evidence.organizationId,
    requestId
  );
  if (!membershipResult.ok) return membershipResult.response;

  let downloadUrl: string;
  try {
    downloadUrl = await getPresignedDownloadUrl(
      evidence.objectKey,
      PRESIGNED_EXPIRES_SECONDS
    );
  } catch {
    return apiError(
      "DOWNLOAD_FAILED",
      "Gagal membuat tautan unduhan. Silakan coba lagi.",
      500,
      {},
      requestId
    );
  }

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
}
