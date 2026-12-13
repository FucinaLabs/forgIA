import { z } from "zod";
export const smtpSchema = z
  .strictObject({
    revision: z.number().int().min(0),
    enabled: z.boolean(),
    host: z.string().trim().max(253),
    port: z.number().int().min(1).max(65535),
    secure: z.boolean(),
    username: z.string().trim().max(254),
    sender: z.string().trim().max(254),
    password: z.string().max(2048),
    clearPassword: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && (!value.host || !/^[a-zA-Z0-9.-]+$/.test(value.host)))
      ctx.addIssue({
        code: "custom",
        path: ["host"],
        message: "Controlla i dati inseriti e i limiti indicati nei campi.",
      });
    if (value.enabled && !z.email().safeParse(value.sender).success)
      ctx.addIssue({
        code: "custom",
        path: ["sender"],
        message: "Indirizzo email non valido.",
      });
  });
export type SmtpInput = z.infer<typeof smtpSchema>;
export type SmtpSettings = Omit<SmtpInput, "password" | "clearPassword"> & {
  hasPassword: boolean;
  serverConfigured: boolean;
};
