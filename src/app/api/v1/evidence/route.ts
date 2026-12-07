import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { requireAuth } from "@/server/auth/session";
import { apiSuccess, apiError } from "@/server/http/response";
import { internalServerError, validateUuidParam } from "@/server/http/request";
import { checkRateLimit, getClientIp } from "@/server/http/ratelimit";
import {
  uploadEvidence,
  getExpenseRequestOrganizationId,
} from "@/server/modules/evidence.service";
import { requireMembership } from "@/server/authorization";
import { MAX_FILE_SIZE_BYTES } from "@/server/storage/magic-bytes";

export const maxDuration = 30;

function sanitizeOriginalFileName(rawName: string): string {
  const baseName = rawName.split(/[\\/]/).pop() ?? "file";
  const cleaned = baseName
    .replace(/[\x00-\x1F\x7F<>:"/\\|?*]/g, "_")
    .trim();
  if (!cleaned) return "bukti_transaksi";
  return cleaned.slice(0, 120);
}

export async function POST(req: NextRequest) {
  const requestId = randomUUID();

  const authResult = await requireAuth(req, requestId);
  if (!authResult.ok) return authResult.response;
  const { user } = authResult;

  const ip = getClientIp(req.headers);
  if (!checkRateLimit("evidence:upload", `${user.id}:${ip}`, 20, 60_000)) {
    return apiError(
      "RATE_LIMIT_EXCEEDED",
      "Terlalu banyak unggahan bukti dalam waktu singkat. Tunggu sebentar lalu coba lagi.",
      429,
      {},
      requestId
    );
  }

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

  const paramCheck = validateUuidParam(
    expenseRequestId,
    "permintaan pengeluaran",
    requestId
  );
  if (!paramCheck.ok) return paramCheck.response;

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

  if (fileEntry.size > MAX_FILE_SIZE_BYTES) {
    return apiError(
      "FILE_TOO_LARGE",
      `Ukuran file melebihi batas maksimal 5 MiB (${MAX_FILE_SIZE_BYTES} byte).`,
      413,
      {},
      requestId
    );
  }

  const originalFileName = sanitizeOriginalFileName(
    fileEntry instanceof File ? fileEntry.name : "bukti_transaksi"
  );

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

    const arrayBuffer = await fileEntry.arrayBuffer();
    const fileBuffer = new Uint8Array(arrayBuffer);

    const result = await uploadEvidence({
      expenseRequestId: paramCheck.value,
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
  } catch {
    return internalServerError(requestId);
  }
}
