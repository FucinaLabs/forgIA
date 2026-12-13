import { z } from "zod";

export const favoriteResourceTypeSchema = z.enum(["client", "project"]);

export const favoriteMutationSchema = z
  .object({
    type: favoriteResourceTypeSchema,
    id: z.string().uuid(),
    favorite: z.boolean(),
  })
  .strict();
