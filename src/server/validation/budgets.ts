import { z } from "zod";

export const rejectBudgetVersionSchema = z.object({
  reason: z
    .string({ error: "Alasan penolakan wajib diisi." })
    .trim()
    .min(10, "Alasan penolakan minimal 10 karakter.")
    .max(1000, "Alasan penolakan maksimal 1000 karakter."),
});

export type RejectBudgetVersionInput = z.infer<typeof rejectBudgetVersionSchema>;
