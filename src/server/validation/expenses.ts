import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeDecimalString } from "@/server/finance/decimal";
import { apiError } from "@/server/http/response";

export const EXPENSE_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "partially_paid",
  "paid",
  "rejected",
  "cancelled",
] as const;

const optionalNullableText = (maxLength: number, label: string) =>
  z
    .union([
      z.string().trim().max(maxLength, `${label} maksimal ${maxLength} karakter.`),
      z.null(),
    ])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null || val.length === 0) return null;
      return val;
    });

const positiveMoneySchema = (label: string) =>
  z
    .string({ error: `${label} harus berupa string desimal.` })
    .refine(
      (val) => normalizeDecimalString(val, { allowZero: false, maxWholeDigits: 18 }) !== null,
      {
        message: `${label} harus lebih besar dari nol dengan maksimal 2 angka di belakang koma.`,
      }
    )
    .transform(
      (val) => normalizeDecimalString(val, { allowZero: false, maxWholeDigits: 18 })!
    );

export const listExpenseRequestsQuerySchema = z.object({
  page: z.coerce
    .number({ error: "Parameter page harus berupa bilangan bulat." })
    .int("Parameter page harus berupa bilangan bulat.")
    .min(1, "Parameter page minimal 1.")
    .optional(),
  limit: z.coerce
    .number({ error: "Parameter limit harus berupa bilangan bulat." })
    .int("Parameter limit harus berupa bilangan bulat.")
    .min(1, "Parameter limit minimal 1.")
    .max(100, "Parameter limit maksimal 100.")
    .optional()
    .default(20),
  offset: z.coerce
    .number({ error: "Parameter offset harus berupa bilangan bulat." })
    .int("Parameter offset harus berupa bilangan bulat.")
    .min(0, "Parameter offset tidak boleh negatif.")
    .optional(),
  status: z
    .enum(EXPENSE_REQUEST_STATUSES, {
      error: "Filter status pengeluaran tidak valid.",
    })
    .optional(),
});

export const createExpenseRequestSchema = z.object({
  title: z
    .string({ error: "Judul keperluan pengeluaran wajib diisi." })
    .trim()
    .min(3, "Judul keperluan pengeluaran minimal 3 karakter.")
    .max(160, "Judul keperluan pengeluaran maksimal 160 karakter."),
  description: optionalNullableText(2000, "Catatan pengajuan"),
  requestedAmount: positiveMoneySchema("Nominal diajukan"),
  budgetItemId: z
    .union([z.string().uuid("Format ID pos anggaran tidak valid."), z.null(), z.literal("")])
    .optional()
    .transform((val) => (val === undefined || val === "" ? null : val)),
  budgetVersionId: z
    .string()
    .uuid("Format ID versi anggaran tidak valid.")
    .optional(),
});

export const approveExpenseRequestSchema = z.object({
  approvedAmount: positiveMoneySchema("Nominal disetujui").optional(),
});

export const rejectExpenseRequestSchema = z.object({
  reason: z
    .string({ error: "Alasan penolakan wajib diisi." })
    .trim()
    .min(5, "Alasan penolakan minimal 5 karakter.")
    .max(1000, "Alasan penolakan maksimal 1000 karakter."),
});

export const postPaymentSchema = z.object({
  idempotencyKey: z
    .string({ error: "Kunci idempotensi wajib diisi." })
    .trim()
    .min(1, "Kunci idempotensi wajib diisi.")
    .max(128, "Kunci idempotensi maksimal 128 karakter."),
  amount: positiveMoneySchema("Nominal pembayaran"),
  notes: optionalNullableText(1000, "Catatan pembayaran"),
});

export const reversePaymentSchema = z.object({
  amount: positiveMoneySchema("Nominal pembatalan").optional(),
  reason: z
    .string({ error: "Alasan pembatalan wajib diisi." })
    .trim()
    .min(5, "Alasan pembatalan minimal 5 karakter.")
    .max(1000, "Alasan pembatalan maksimal 1000 karakter."),
});

// Returns 422 INVALID_AMOUNT early when an amount field is zero, negative, or malformed.
export function rejectInvalidAmountField(
  body: unknown,
  field: string,
  requestId: string
): NextResponse | null {
  if (typeof body !== "object" || body === null || !(field in body)) {
    return null;
  }

  const raw = (body as Record<string, unknown>)[field];
  if (raw === undefined) {
    return null;
  }

  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) {
      return apiError(
        "INVALID_AMOUNT",
        "Nominal harus berupa angka positif lebih dari nol.",
        422,
        { [field]: ["Nominal harus lebih besar dari nol."] },
        requestId
      );
    }
    return null;
  }

  if (typeof raw === "string") {
    const normalized = normalizeDecimalString(raw, {
      allowZero: false,
      maxWholeDigits: 18,
    });
    if (normalized === null) {
      return apiError(
        "INVALID_AMOUNT",
        "Nominal harus berupa string desimal positif lebih dari nol.",
        422,
        { [field]: ["Nominal harus lebih besar dari nol dan tidak boleh negatif."] },
        requestId
      );
    }
  }

  return null;
}

export type CreateExpenseRequestInput = z.infer<typeof createExpenseRequestSchema>;
export type ApproveExpenseRequestInput = z.infer<typeof approveExpenseRequestSchema>;
export type RejectExpenseRequestInput = z.infer<typeof rejectExpenseRequestSchema>;
export type PostPaymentInput = z.infer<typeof postPaymentSchema>;
export type ReversePaymentInput = z.infer<typeof reversePaymentSchema>;
