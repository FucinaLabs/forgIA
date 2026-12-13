import { z } from "zod";
export const pageSizes = [10, 20, 50, 100];
export const pageSizeSchema = z.coerce
  .number()
  .int()
  .refine((value) => pageSizes.includes(value))
  .optional();
