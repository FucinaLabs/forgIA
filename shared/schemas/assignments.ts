import { z } from "zod";
const ids = z
  .array(z.uuid())
  .max(200)
  .refine(
    (values) => new Set(values).size === values.length,
    "Assegnazione duplicata.",
  );
export const roleAssignmentsSchema = z
  .object({
    version: z.string().regex(/^[a-f0-9]{64}$/),
    installationAdmin: z.boolean(),
    companyAdmin: z.boolean(),
    clientIds: ids,
    projectAdminIds: ids,
    projectParticipantIds: ids,
  })
  .strict()
  .refine(
    (value) =>
      !value.projectAdminIds.some((id) =>
        value.projectParticipantIds.includes(id),
      ),
    "Scegli un solo ruolo per ciascun progetto.",
  );
