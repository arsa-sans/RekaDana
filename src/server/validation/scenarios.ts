import { z } from "zod";
import { normalizeDecimalString } from "@/server/finance/decimal";

export const SCENARIO_PRIORITIES = ["required", "normal", "optional"] as const;
export type ScenarioPriority = (typeof SCENARIO_PRIORITIES)[number];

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

const participantCountSchema = z
  .number({ error: "Jumlah peserta harus berupa bilangan bulat." })
  .int("Jumlah peserta harus berupa bilangan bulat.")
  .min(0, "Jumlah peserta tidak boleh negatif.")
  .max(1_000_000, "Jumlah peserta melebihi batas maksimum.");

// Schema column numeric(10, 2) allows up to 8 integer digits.
export const positiveQuantitySchema = z
  .string({ error: "Kuantitas harus berupa string desimal." })
  .refine((val) => normalizeDecimalString(val, { allowZero: false, maxWholeDigits: 8 }) !== null, {
    message:
      "Kuantitas harus berupa string desimal lebih dari nol dengan maksimal 2 angka di belakang koma.",
  })
  .transform((val) => normalizeDecimalString(val, { allowZero: false, maxWholeDigits: 8 })!);

// Schema column numeric(20, 2) allows up to 18 integer digits.
export const nonNegativeUnitCostSchema = z
  .string({ error: "Estimasi biaya satuan harus berupa string desimal." })
  .refine((val) => normalizeDecimalString(val, { allowZero: true, maxWholeDigits: 18 }) !== null, {
    message:
      "Estimasi biaya satuan harus berupa string desimal tidak negatif dengan maksimal 2 angka di belakang koma.",
  })
  .transform((val) => normalizeDecimalString(val, { allowZero: true, maxWholeDigits: 18 })!);

export const createScenarioSchema = z.object({
  name: z
    .string({ error: "Nama skenario wajib diisi." })
    .trim()
    .min(2, "Nama skenario minimal 2 karakter.")
    .max(160, "Nama skenario maksimal 160 karakter."),
  description: optionalNullableText(2000, "Deskripsi skenario"),
  participantCount: participantCountSchema.nullable().optional(),
});

export const updateScenarioSchema = z
  .object({
    name: z
      .string({ error: "Nama skenario harus berupa teks." })
      .trim()
      .min(2, "Nama skenario minimal 2 karakter.")
      .max(160, "Nama skenario maksimal 160 karakter.")
      .optional(),
    description: optionalNullableText(2000, "Deskripsi skenario"),
    participantCount: participantCountSchema.optional(),
    isArchived: z.boolean({ error: "Status arsip harus berupa boolean." }).optional(),
  })
  .superRefine((data, ctx) => {
    const hasChanges =
      data.name !== undefined ||
      data.description !== undefined ||
      data.participantCount !== undefined ||
      data.isArchived !== undefined;

    if (!hasChanges) {
      ctx.addIssue({
        code: "custom",
        path: ["general"],
        message: "Minimal satu data skenario harus diubah.",
      });
    }
  });

export const createScenarioItemSchema = z.object({
  name: z
    .string({ error: "Nama kebutuhan wajib diisi." })
    .trim()
    .min(2, "Nama kebutuhan minimal 2 karakter.")
    .max(160, "Nama kebutuhan maksimal 160 karakter."),
  category: optionalNullableText(80, "Kategori"),
  priority: z
    .enum(SCENARIO_PRIORITIES, {
      error: "Prioritas harus bernilai required, normal, atau optional.",
    })
    .optional()
    .default("normal"),
  quantity: positiveQuantitySchema,
  estimatedUnitCost: nonNegativeUnitCostSchema,
  isIncluded: z.boolean({ error: "Status sertakan item harus berupa boolean." }).optional().default(true),
  notes: optionalNullableText(1000, "Catatan item"),
});

export const updateScenarioItemSchema = z
  .object({
    name: z
      .string({ error: "Nama kebutuhan harus berupa teks." })
      .trim()
      .min(2, "Nama kebutuhan minimal 2 karakter.")
      .max(160, "Nama kebutuhan maksimal 160 karakter.")
      .optional(),
    category: optionalNullableText(80, "Kategori"),
    priority: z
      .enum(SCENARIO_PRIORITIES, {
        error: "Prioritas harus bernilai required, normal, atau optional.",
      })
      .optional(),
    quantity: positiveQuantitySchema.optional(),
    estimatedUnitCost: nonNegativeUnitCostSchema.optional(),
    isIncluded: z.boolean({ error: "Status sertakan item harus berupa boolean." }).optional(),
    notes: optionalNullableText(1000, "Catatan item"),
  })
  .superRefine((data, ctx) => {
    const hasChanges =
      data.name !== undefined ||
      data.category !== undefined ||
      data.priority !== undefined ||
      data.quantity !== undefined ||
      data.estimatedUnitCost !== undefined ||
      data.isIncluded !== undefined ||
      data.notes !== undefined;

    if (!hasChanges) {
      ctx.addIssue({
        code: "custom",
        path: ["general"],
        message: "Minimal satu data item harus diubah.",
      });
    }
  });

export const submitScenarioSchema = z.object({
  eventId: z.string().uuid("Format ID kegiatan tidak valid.").optional(),
});

export type CreateScenarioInput = z.infer<typeof createScenarioSchema>;
export type UpdateScenarioInput = z.infer<typeof updateScenarioSchema>;
export type CreateScenarioItemInput = z.infer<typeof createScenarioItemSchema>;
export type UpdateScenarioItemInput = z.infer<typeof updateScenarioItemSchema>;
