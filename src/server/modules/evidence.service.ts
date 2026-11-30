import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db";
import { evidenceFiles, expenseRequests, events, organizations } from "@/server/db/schema";
import { uploadObject, createPresignedDownloadUrl } from "@/server/storage/s3";
import {
  detectFileType,
  mimeTypeForFileType,
  MAX_FILE_SIZE_BYTES,
  type AllowedFileType,
} from "@/server/storage/magic-bytes";

export type EvidenceUploadInput = {
  expenseRequestId: string;
  uploadedBy: string;
  organizationId: string;
  originalFileName: string;
  fileBuffer: Uint8Array;
};

export type EvidenceFileRecord = {
  id: string;
  objectKey: string;
  originalFileName: string;
  detectedFileType: AllowedFileType;
  fileSizeBytes: number;
  contentHash: string | null;
  uploadedBy: string;
  organizationId: string | null;
  expenseRequestId: string | null;
  paymentId: string | null;
  createdAt: Date;
};

export type UploadEvidenceResult =
  | { ok: true; evidence: EvidenceFileRecord }
  | { ok: false; code: "FILE_TOO_LARGE" | "UNSUPPORTED_FILE_TYPE" | "UPLOAD_FAILED"; message: string };

export async function uploadEvidence(
  input: EvidenceUploadInput
): Promise<UploadEvidenceResult> {
  const { expenseRequestId, uploadedBy, organizationId, originalFileName, fileBuffer } = input;

  // 1. Size guard — must be checked before any S3 interaction.
  if (fileBuffer.byteLength > MAX_FILE_SIZE_BYTES) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      message: `Ukuran file melebihi batas maksimal 5 MiB (${MAX_FILE_SIZE_BYTES} byte).`,
    };
  }

  // 2. Magic bytes detection — file type is what the bytes say, not the extension.
  const detectedFileType = detectFileType(fileBuffer);
  if (!detectedFileType) {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE_TYPE",
      message: "Tipe file tidak didukung. Hanya PDF, JPEG, dan PNG yang diizinkan.",
    };
  }

  const contentType = mimeTypeForFileType(detectedFileType);
  const contentHash = createHash("sha256").update(fileBuffer).digest("hex");

  // 3. Build a stable, unique object key: org/expense/uuid.ext
  const ext = detectedFileType === "jpeg" ? "jpg" : detectedFileType;
  const objectKey = `evidence/${organizationId}/${expenseRequestId}/${randomUUID()}.${ext}`;

  // 4. Upload to Neon Object Storage.
  try {
    await uploadObject(objectKey, fileBuffer, contentType);
  } catch {
    return {
      ok: false,
      code: "UPLOAD_FAILED",
      message: "Gagal mengunggah file ke penyimpanan. Silakan coba lagi.",
    };
  }

  // 5. Persist metadata to database.
  const [record] = await db
    .insert(evidenceFiles)
    .values({
      objectKey,
      originalFileName,
      detectedFileType,
      fileSizeBytes: fileBuffer.byteLength,
      contentHash,
      uploadedBy,
      organizationId,
      expenseRequestId,
    })
    .returning();

  if (!record) {
    return {
      ok: false,
      code: "UPLOAD_FAILED",
      message: "Gagal menyimpan metadata file. Silakan coba lagi.",
    };
  }

  return { ok: true, evidence: record as EvidenceFileRecord };
}

export async function getEvidenceById(
  evidenceId: string
): Promise<EvidenceFileRecord | null> {
  const [record] = await db
    .select()
    .from(evidenceFiles)
    .where(eq(evidenceFiles.id, evidenceId))
    .limit(1);

  return (record as EvidenceFileRecord | undefined) ?? null;
}

export async function listEvidenceByExpenseRequest(
  expenseRequestId: string
): Promise<EvidenceFileRecord[]> {
  const records = await db
    .select()
    .from(evidenceFiles)
    .where(eq(evidenceFiles.expenseRequestId, expenseRequestId))
    .orderBy(evidenceFiles.createdAt);

  return records as EvidenceFileRecord[];
}

export async function getEvidenceOrganizationId(
  evidenceId: string
): Promise<string | null> {
  const [row] = await db
    .select({ organizationId: evidenceFiles.organizationId })
    .from(evidenceFiles)
    .where(eq(evidenceFiles.id, evidenceId))
    .limit(1);

  return row?.organizationId ?? null;
}

export async function getPresignedDownloadUrl(
  objectKey: string,
  expiresInSeconds = 300
): Promise<string> {
  return createPresignedDownloadUrl(objectKey, expiresInSeconds);
}

// Resolve the organization owning an expense request (for tenant checks).
export async function getExpenseRequestOrganizationId(
  expenseRequestId: string
): Promise<string | null> {
  const [row] = await db
    .select({ organizationId: events.organizationId })
    .from(expenseRequests)
    .innerJoin(events, eq(expenseRequests.eventId, events.id))
    .innerJoin(organizations, eq(events.organizationId, organizations.id))
    .where(
      and(
        eq(expenseRequests.id, expenseRequestId),
        eq(events.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  return row?.organizationId ?? null;
}
