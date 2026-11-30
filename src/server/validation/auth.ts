import { z } from "zod";

export const registerSchema = z.object({
  name: z.string().trim().min(2, "Nama minimal 2 karakter."),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Format alamat email tidak valid."),
  password: z.string().min(8, "Kata sandi minimal 8 karakter."),
});

export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Format alamat email tidak valid."),
  password: z.string().min(1, "Kata sandi wajib diisi."),
});
