import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAuth } from "@/server/auth/session";
import { apiSuccess, apiError } from "@/server/http/response";
import {
  uploadEvidence,
  getExpenseRequestOrganizationId,
} from "@/server/modules/evidence.service";
import { requireMembership } from "@/server/authorization";
import { MAX_FILE_SIZE_BYTES } from "@/server/storage/magic-bytes";

// Multipart body size limit: 5 MiB for the file + a small overhead for form fields.
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const requestId = randomUUID();

  const authResult = await requireAuth(req, requestId);
  if (!authResult.ok) return authResult.response;
  const { user } = authResult;

  // Parse multipart form — Next.js App Router handles this natively.
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return apiError(
      "INVALID_REQUEST",
      "Permintaan harus menggunakan format multipart/form-data.",
      400,
      {},
      requestId
    );
  }

  const expenseRequestId = formData.get("expenseRequestId");
  if (!expenseRequestId || typeof expenseRequestId !== "string") {
    return apiError(
      "VALIDATION_ERROR",
      "Field expenseRequestId wajib diisi.",
      422,
      { expenseRequestId: ["Field expenseRequestId wajib diisi."] },
      requestId
    );
  }

  const fileEntry = formData.get("file");
  if (!fileEntry || !(fileEntry instanceof Blob)) {
    return apiError(
      "VALIDATION_ERROR",
      "Field file wajib diisi dan harus berupa file.",
      422,
      { file: ["Field file wajib diisi dan harus berupa file."] },
      requestId
    );
  }

  // Guard against oversized uploads before reading all bytes into memory.
  if (fileEntry.size > MAX_FILE_SIZE_BYTES) {
    return apiError(
      "FILE_TOO_LARGE",
      `Ukuran file melebihi batas maksimal 5 MiB (${MAX_FILE_SIZE_BYTES} byte).`,
      413,
      {},
      requestId
    );
  }

  const originalFileName =
    fileEntry instanceof File ? fileEntry.name : "unknown";

  // Resolve the organization — needed for tenant isolation check.
  const organizationId = await getExpenseRequestOrganizationId(expenseRequestId);
  if (!organizationId) {
    return apiError(
      "EXPENSE_REQUEST_NOT_FOUND",
      "Permintaan pengeluaran tidak ditemukan.",
      404,
      {},
      requestId
    );
  }

  // Confirm the caller is an active member of that organization.
  const membershipResult = await requireMembership(user.id, organizationId, requestId);
  if (!membershipResult.ok) return membershipResult.response;

  // Read into Uint8Array — only after size pre-check to avoid unnecessary allocation.
  const arrayBuffer = await fileEntry.arrayBuffer();
  const fileBuffer = new Uint8Array(arrayBuffer);

  const result = await uploadEvidence({
    expenseRequestId,
    uploadedBy: user.id,
    organizationId,
    originalFileName,
    fileBuffer,
  });

  if (!result.ok) {
    const statusMap: Record<string, number> = {
      FILE_TOO_LARGE: 413,
      UNSUPPORTED_FILE_TYPE: 415,
      UPLOAD_FAILED: 500,
    };
    return apiError(
      result.code,
      result.message,
      statusMap[result.code] ?? 500,
      {},
      requestId
    );
  }

  const { evidence } = result;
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
    201,
    requestId
  );
}
