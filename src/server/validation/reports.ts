import { z } from "zod";

export const listAuditLogsQuerySchema = z.object({
  page: z.coerce
    .number({ error: "Parameter page harus berupa bilangan bulat." })
    .int("Parameter page harus berupa bilangan bulat.")
    .min(1, "Parameter page minimal 1.")
    .optional()
    .default(1),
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
  objectType: z
    .string()
    .trim()
    .min(1, "Parameter objectType tidak boleh kosong.")
    .optional(),
  action: z
    .string()
    .trim()
    .min(1, "Parameter action tidak boleh kosong.")
    .optional(),
});

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
