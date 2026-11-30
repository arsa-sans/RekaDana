import { z } from "zod";

const DECIMAL_MONEY_PATTERN = /^\d+(?:\.\d{1,2})?$/;

function parseNonNegativeDecimal(raw: string): string | null {
  const trimmed = raw.trim();
  if (!DECIMAL_MONEY_PATTERN.test(trimmed)) {
    return null;
  }

  const [wholeRaw, fracRaw = ""] = trimmed.split(".");
  const whole = (wholeRaw ?? "0").replace(/^0+/, "") || "0";
  if (whole.length > 18) {
    return null;
  }

  return `${whole}.${fracRaw.padEnd(2, "0")}`;
}

export const nonNegativeDecimalStringSchema = z
  .string({ error: "Nominal dana tersedia harus berupa string desimal." })
  .refine((val) => parseNonNegativeDecimal(val) !== null, {
    message:
      "Nominal dana tersedia harus berupa string desimal tidak negatif dengan maksimal 2 angka di belakang koma.",
  })
  .transform((val) => parseNonNegativeDecimal(val)!);

export const createOrganizationSchema = z.object({
  name: z
    .string({ error: "Nama organisasi wajib diisi." })
    .trim()
    .min(3, "Nama organisasi minimal 3 karakter.")
    .max(120, "Nama organisasi maksimal 120 karakter."),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Slug organisasi minimal 2 karakter.")
    .max(80, "Slug organisasi maksimal 80 karakter.")
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Slug hanya boleh berisi huruf kecil, angka, dan tanda hubung (-)."
    )
    .optional(),
});

const eventDescriptionSchema = z
  .union([
    z.string().trim().max(2000, "Deskripsi kegiatan maksimal 2000 karakter."),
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

export const createEventSchema = z
  .object({
    name: z
      .string({ error: "Nama kegiatan wajib diisi." })
      .trim()
      .min(3, "Nama kegiatan minimal 3 karakter.")
      .max(160, "Nama kegiatan maksimal 160 karakter."),
    description: eventDescriptionSchema,
    participantCount: participantCountSchema.optional().default(0),
    availableFunds: nonNegativeDecimalStringSchema.optional(),
    fundsAvailable: nonNegativeDecimalStringSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.availableFunds !== undefined &&
      data.fundsAvailable !== undefined &&
      data.availableFunds !== data.fundsAvailable
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["availableFunds"],
        message: "Gunakan salah satu field availableFunds atau fundsAvailable.",
      });
    }
  })
  .transform((data) => ({
    name: data.name,
    description: data.description ?? null,
    participantCount: data.participantCount,
    availableFunds: data.availableFunds ?? data.fundsAvailable ?? "0.00",
  }));

export const updateEventSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(3, "Nama kegiatan minimal 3 karakter.")
      .max(160, "Nama kegiatan maksimal 160 karakter.")
      .optional(),
    description: eventDescriptionSchema,
    participantCount: participantCountSchema.optional(),
    availableFunds: nonNegativeDecimalStringSchema.optional(),
    fundsAvailable: nonNegativeDecimalStringSchema.optional(),
    isActive: z.boolean({ error: "Status aktif harus berupa boolean." }).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.availableFunds !== undefined &&
      data.fundsAvailable !== undefined &&
      data.availableFunds !== data.fundsAvailable
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["availableFunds"],
        message: "Gunakan salah satu field availableFunds atau fundsAvailable.",
      });
    }

    const hasUpdates =
      data.name !== undefined ||
      data.description !== undefined ||
      data.participantCount !== undefined ||
      data.availableFunds !== undefined ||
      data.fundsAvailable !== undefined ||
      data.isActive !== undefined;

    if (!hasUpdates) {
      ctx.addIssue({
        code: "custom",
        path: ["general"],
        message: "Minimal satu data kegiatan harus diubah.",
      });
    }
  })
  .transform((data) => ({
    name: data.name,
    description: data.description,
    participantCount: data.participantCount,
    availableFunds: data.availableFunds ?? data.fundsAvailable,
    isActive: data.isActive,
  }));

export type CreateOrganizationInput = z.infer<typeof createOrganizationSchema>;
export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;
