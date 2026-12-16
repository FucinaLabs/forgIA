import { z } from "zod";

const name = z.string().trim().min(1, "Inserisci un nome.").max(120);
const email = z.email("Inserisci un’email valida.").trim().max(254);
const password = z.string().min(12, "Usa almeno 12 caratteri.").max(128);
const confirmation = z.string().min(1, "Conferma la password.");

export const signInSchema = z.object({
  email,
  password: z.string().min(1, "Inserisci la password.").max(128),
});
export const passwordSchema = z.object({
  password: z.string().min(1, "Conferma la password.").max(128),
});
export const totpSchema = z.object({
  code: z.string().regex(/^[0-9]{6}$/, "Inserisci il codice a 6 cifre."),
});
export const recoverySchema = z.object({
  code: z.string().trim().min(1, "Inserisci un codice di recupero.").max(30),
});
export const setupSchema = z
  .object({
    instanceName: name,
    name,
    email,
    password,
    confirmation,
    bootstrapToken: z
      .string()
      .min(1, "Inserisci il codice di installazione.")
      .max(256),
  })
  .refine((input) => input.password === input.confirmation, {
    message: "Le password non coincidono.",
    path: ["confirmation"],
  });
export const acceptInvitationSchema = z
  .object({ name, password, confirmation })
  .refine((input) => input.password === input.confirmation, {
    message: "Le password non coincidono.",
    path: ["confirmation"],
  });
export const createInvitationSchema = z.object({
  email,
  delivery: z.enum(["link", "email"]),
});
export const settingsSchema = z.object({
  name,
  description: z.string().trim().max(4000, "Massimo 4000 caratteri."),
  invitationTtlHours: z.number().int().min(1).max(720),
});
export const recoveryRequestSchema = z.object({ email });
export const recoveryResetSchema = z
  .object({ password, confirmation })
  .refine((input) => input.password === input.confirmation, {
    message: "Le password non coincidono.",
    path: ["confirmation"],
  });
